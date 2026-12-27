#include "profile_bridge.h"

#include <cmath>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

extern "C" size_t flclash_profile(const char* root, const char* operation, uint32_t expected,
                                  const uint8_t* input, size_t length, uint8_t* output, size_t capacity);

#if FLCLASH_SERVICE_LAB
extern "C" decltype(flclash_profile) flclash_profile_trial;
#endif

namespace {
struct Task {
    decltype(&flclash_profile) run = flclash_profile;
    char directory[1025]{};
    char operation[16]{};
    uint32_t expected = 0;
    std::vector<uint8_t> bytes;
    uint8_t response[64]{};
    size_t length = 0;
    napi_async_work work = nullptr;
    napi_deferred deferred = nullptr;

    ~Task() {
        volatile uint8_t* data = bytes.data();
        for (size_t i = 0; i < bytes.size(); ++i) data[i] = 0;
    }
};

napi_value Fail(napi_env env) {
    napi_throw_error(env, nullptr, "Profile storage unavailable");
    return nullptr;
}

template<size_t N>
bool String(napi_env env, napi_value value, char (&out)[N]) {
    size_t size = 0, copied = 0;
    return napi_get_value_string_utf8(env, value, nullptr, 0, &size) == napi_ok && size > 0 && size < N &&
           napi_get_value_string_utf8(env, value, out, N, &copied) == napi_ok && copied == size &&
           std::char_traits<char>::length(out) == size;
}

void Execute(napi_env, void* data) noexcept {
    auto& task = *static_cast<Task*>(data);
    task.length = task.run(task.directory, task.operation, task.expected, task.bytes.data(),
                           task.bytes.size(), task.response, sizeof(task.response));
}

void Complete(napi_env env, napi_status status, void* data) {
    std::unique_ptr<Task> task(static_cast<Task*>(data));
    if (!env) return;
    if (task->work) napi_delete_async_work(env, task->work);
    napi_value result;
    if (status == napi_ok && task->length && task->length <= sizeof(task->response) &&
        napi_create_string_utf8(env, reinterpret_cast<const char*>(task->response), task->length, &result) == napi_ok) {
        napi_resolve_deferred(env, task->deferred, result);
    } else {
        napi_get_undefined(env, &result);
        napi_reject_deferred(env, task->deferred, result);
    }
}

napi_value Schedule(napi_env env, napi_callback_info info, decltype(&flclash_profile) run) try {
    size_t count = 4, length = 0;
    napi_value args[4], name, promise;
    auto task = std::make_unique<Task>();
    double revision = 0;
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 4 ||
        !String(env, args[0], task->directory) || !String(env, args[1], task->operation) ||
        napi_get_value_double(env, args[2], &revision) != napi_ok || !std::isfinite(revision) ||
        revision < 0 || revision > UINT32_MAX || std::trunc(revision) != revision) return Fail(env);
    task->expected = static_cast<uint32_t>(revision);
    task->run = run;
    if (run == flclash_profile) {
        void* input = nullptr;
        if (napi_get_arraybuffer_info(env, args[3], &input, &length) != napi_ok || length > 2 * 1024 * 1024 ||
            (length && !input)) return Fail(env);
        if (length) {
            const auto* bytes = static_cast<const uint8_t*>(input);
            task->bytes.assign(bytes, bytes + length);
        }
#if FLCLASH_SERVICE_LAB
    } else {
        char ticket[102]{};
        if (!String(env, args[3], ticket)) return Fail(env);
        task->bytes.assign(ticket, ticket + std::char_traits<char>::length(ticket));
#endif
    }
    if (napi_create_string_utf8(env, "FlClash.profile", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_promise(env, &task->deferred, &promise) != napi_ok) return Fail(env);
    if (napi_create_async_work(env, nullptr, name, Execute, Complete, task.get(), &task->work) != napi_ok ||
        napi_queue_async_work(env, task->work) != napi_ok) {
        Complete(env, napi_generic_failure, task.release());
    } else {
        task.release();
    }
    return promise;
} catch (...) {
    return Fail(env);
}
}  // namespace

napi_value Profile(napi_env env, napi_callback_info info) {
    return Schedule(env, info, flclash_profile);
}

#if FLCLASH_SERVICE_LAB
napi_value ProfileTrial(napi_env env, napi_callback_info info) {
    return Schedule(env, info, flclash_profile_trial);
}
#endif
