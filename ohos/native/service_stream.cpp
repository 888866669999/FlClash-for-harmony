#include "service_stream.h"

#include <napi/native_api.h>

#include "observation_bytes.h"
#include "observation_frames.h"
#include "utf8.h"
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <utility>

extern "C" {
uint64_t concord_open_callback(bool (*deliver)(void*, const uint8_t*, size_t), void* context,
                               void (*release)(void*));
int32_t concord_send(uint64_t session, const uint8_t* message, size_t length);
void concord_close(uint64_t session);
}

namespace {
constexpr size_t kMaxFrameBytes = 64 * 1024;
constexpr size_t kMaxQueuedBytes = 1024 * 1024;
constexpr napi_type_tag kTag{0x7a5c3e1f9b2d4c68ULL, 0xd4e6f8a1b3c57e92ULL};

struct Stream {
    explicit Stream(bool observation) : binary(observation) {}

    const bool binary;
    std::mutex mutex;
    napi_threadsafe_function callback = nullptr;
    uint64_t session = 0;
    size_t frames = 0;
    size_t bytes = 0;
    bool failed = false;

    bool Post(std::string* payload) {
        if (!callback) return false;
        const auto status = napi_call_threadsafe_function(callback, payload, napi_tsfn_nonblocking);
        if (status == napi_closing) callback = nullptr;
        return status == napi_ok;
    }

    void FailLocked() {
        if (failed || !callback) return;
        failed = true;
        // The extra queue slot is reserved for one terminal notification.
        Post(nullptr);
    }

    void Close(bool teardown = false) {
        napi_threadsafe_function target;
        uint64_t id;
        {
            std::lock_guard lock(mutex);
            target = std::exchange(callback, nullptr);
            id = std::exchange(session, 0);
        }
        if (id) concord_close(id);
        if (target && !teardown) napi_release_threadsafe_function(target, napi_tsfn_release);
    }
};
using Handle = std::shared_ptr<Stream>;

bool Deliver(void* context, const uint8_t* data, size_t size) noexcept {
    auto& stream = **static_cast<Handle*>(context);
    std::lock_guard lock(stream.mutex);
    if (!stream.callback || stream.failed) return false;
    const size_t limit = stream.binary ? observation::kResponseBytes : kMaxFrameBytes;
    const size_t budget = stream.binary ? observation::kQueueBytes : kMaxQueuedBytes;
    if (data && size && size <= limit && stream.frames < observation::kQueueFrames &&
        size <= budget - stream.bytes && ValidUtf8(data, size)) {
        try {
            auto frame = std::make_unique<std::string>(reinterpret_cast<const char*>(data), size);
            if (stream.Post(frame.get())) {
                frame.release();
                ++stream.frames;
                stream.bytes += size;
                return true;
            }
        } catch (...) {
            stream.FailLocked();
            return false;
        }
    }
    stream.FailLocked();
    return false;
}

void Release(void* data) {
    std::unique_ptr<Handle> context(static_cast<Handle*>(data));
    auto& stream = **context;
    std::lock_guard lock(stream.mutex);
    stream.session = 0;
    stream.FailLocked();
}

void OnJs(napi_env env, napi_value callback, void* context, void* data) {
    std::unique_ptr<std::string> frame(static_cast<std::string*>(data));
    if (!env || !callback) return;
    auto stream = *static_cast<Handle*>(context);
    {
        std::lock_guard lock(stream->mutex);
        if (!stream->callback) return;
        if (frame) {
            --stream->frames;
            stream->bytes -= frame->size();
            if (stream->failed) return;
        }
    }
    napi_value receiver, value;
    const auto* bytes = frame ? frame->data() : "";
    const auto size = frame ? frame->size() : 0;
    const bool created = stream->binary ? ObservationBytes(env, bytes, size, &value) :
        napi_create_string_utf8(env, bytes, size, &value) == napi_ok;
    if (!created) {
        napi_value error;
        napi_get_and_clear_last_exception(env, &error);
        frame.reset();
        if (napi_get_undefined(env, &value) != napi_ok) {
            stream->Close();
            return;
        }
    }
    if (napi_get_undefined(env, &receiver) != napi_ok ||
        napi_call_function(env, receiver, callback, 1, &value, nullptr) != napi_ok) {
        napi_value error;
        napi_get_and_clear_last_exception(env, &error);
        stream->Close();
    }
    if (!frame) stream->Close();
}

void FinalizeCallback(napi_env, void* data, void*) {
    std::unique_ptr<Handle> holder(static_cast<Handle*>(data));
    (*holder)->Close(true);
}

void FinalizeStream(napi_env, void* data, void*) {
    std::unique_ptr<Handle> holder(static_cast<Handle*>(data));
    (*holder)->Close();
}

napi_value Error(napi_env env) {
    napi_throw_error(env, nullptr, "Invalid or unavailable service stream");
    return nullptr;
}

Handle Unwrap(napi_env env, napi_callback_info info, napi_value* argument = nullptr) {
    size_t count = argument ? 1 : 0;
    napi_value self;
    bool valid = false;
    void* data = nullptr;
    if (napi_get_cb_info(env, info, &count, argument, &self, nullptr) != napi_ok || (argument && !count) ||
        napi_check_object_type_tag(env, self, &kTag, &valid) != napi_ok || !valid ||
        napi_unwrap(env, self, &data) != napi_ok) return {};
    return *static_cast<Handle*>(data);
}

napi_value Send(napi_env env, napi_callback_info info) try {
    napi_value argument, result;
    auto stream = Unwrap(env, info, &argument);
    if (!stream) return Error(env);
    uint64_t id;
    {
        std::lock_guard lock(stream->mutex);
        id = stream->failed ? 0 : stream->session;
    }
    bool sent = false;
    size_t size = 0, copied = 0;
    const size_t limit = stream->binary ? observation::kRequestBytes : kMaxFrameBytes;
    if (id && napi_get_value_string_utf8(env, argument, nullptr, 0, &size) == napi_ok && size && size <= limit) {
        std::string frame(size, '\0');
        sent = napi_get_value_string_utf8(env, argument, frame.data(), size + 1, &copied) == napi_ok && copied == size &&
               concord_send(id, reinterpret_cast<const uint8_t*>(frame.data()), size) == 1;
    }
    if (!sent) stream->Close();
    return napi_get_boolean(env, sent, &result) == napi_ok ? result : Error(env);
} catch (...) {
    return Error(env);
}

napi_value Close(napi_env env, napi_callback_info info) {
    auto stream = Unwrap(env, info);
    if (!stream) return Error(env);
    stream->Close();
    napi_value result;
    napi_get_undefined(env, &result);
    return result;
}

napi_value Open(napi_env env, napi_callback_info info, bool binary) try {
    napi_value callback, label, object;
    size_t count = 1;
    napi_valuetype type;
    const napi_property_descriptor methods[] = {
        {"send", nullptr, Send, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    auto stream = std::make_shared<Stream>(binary);
    auto handle = std::make_unique<Handle>(stream);
    auto tsfn = std::make_unique<Handle>(stream);
    auto context = std::make_unique<Handle>(stream);
    if (napi_get_cb_info(env, info, &count, &callback, nullptr, nullptr) != napi_ok || count != 1 ||
        napi_typeof(env, callback, &type) != napi_ok || type != napi_function ||
        napi_create_object(env, &object) != napi_ok || napi_type_tag_object(env, object, &kTag) != napi_ok ||
        napi_define_properties(env, object, 2, methods) != napi_ok ||
        napi_create_string_utf8(env, "Concord.monitor", NAPI_AUTO_LENGTH, &label) != napi_ok ||
        napi_create_threadsafe_function(env, callback, nullptr, label, observation::kQueueFrames + 1, 1, tsfn.get(),
            FinalizeCallback, tsfn.get(), OnJs, &stream->callback) != napi_ok) return Error(env);
    tsfn.release();
    const auto id = concord_open_callback(Deliver, context.release(), Release);
    {
        std::lock_guard lock(stream->mutex);
        if (!stream->failed) stream->session = id;
    }
    if (!id || napi_wrap(env, object, handle.get(), FinalizeStream, nullptr, nullptr) != napi_ok) {
        stream->Close();
        return Error(env);
    }
    handle.release();
    return object;
} catch (...) {
    return Error(env);
}
}  // namespace

napi_value OpenServiceStream(napi_env env, napi_callback_info info) {
    return Open(env, info, false);
}

napi_value OpenObservationStream(napi_env env, napi_callback_info info) {
    return Open(env, info, true);
}
