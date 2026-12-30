#include "control_bridge.h"
#include "control_socket.h"
#include "observation_port.h"

#include <sys/socket.h>
#include <unistd.h>
#include <utility>

#include <cerrno>
#include <memory>
#include <string>
#include <sys/stat.h>

namespace {
constexpr napi_type_tag kControlTag{0x1e5872dad1aa4944, 0x9b8261b941753726};

napi_value Fail(napi_env env) {
    napi_throw_error(env, nullptr, "Local control unavailable");
    return nullptr;
}

bool String(napi_env env, napi_value value, std::string& output) {
    size_t size = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || !size || size > 1024) return false;
    output.resize(size);
    size_t copied = 0;
    return napi_get_value_string_utf8(env, value, output.data(), size + 1, &copied) == napi_ok && copied == size &&
           output.find('\0') == std::string::npos;
}

bool Prepare(std::string& directory) {
    if (directory.empty() || directory.front() != '/' || directory.find("/../") != std::string::npos ||
        directory.size() < 6 || directory.compare(directory.size() - 6, 6, "/files") != 0) return false;
    directory += "/r1";
    return mkdir(directory.c_str(), 0700) == 0 || errno == EEXIST;
}

ControlSocket* Receiver(napi_env env, napi_callback_info info, napi_value* argument = nullptr) {
    size_t count = argument ? 1 : 0;
    napi_value self;
    bool matches = false;
    void* data = nullptr;
    if (napi_get_cb_info(env, info, &count, argument, &self, nullptr) != napi_ok || (argument && !count) ||
        napi_check_object_type_tag(env, self, &kControlTag, &matches) != napi_ok || !matches ||
        napi_unwrap(env, self, &data) != napi_ok) return nullptr;
    return static_cast<ControlSocket*>(data);
}

napi_value Read(napi_env env, napi_callback_info info) try {
    auto* socket = Receiver(env, info);
    if (!socket) return Fail(env);
    auto payload = socket->Read();
    napi_value value;
    return napi_create_string_utf8(env, payload.data(), payload.size(), &value) == napi_ok ? value : Fail(env);
} catch (...) {
    return Fail(env);
}

template<bool (ControlSocket::*Action)(const std::string&)>
napi_value Submit(napi_env env, napi_callback_info info) try {
    napi_value argument, value;
    auto* socket = Receiver(env, info, &argument);
    std::string payload;
    if (!socket || !String(env, argument, payload)) return Fail(env);
    return napi_get_boolean(env, (socket->*Action)(payload), &value) == napi_ok ? value : Fail(env);
} catch (...) {
    return Fail(env);
}

napi_value ReplyObservation(napi_env env, napi_callback_info info) try {
    napi_value argument;
    auto* socket = Receiver(env, info, &argument);
    std::string id;
    int pair[2];
    if (!socket || !String(env, argument, id) ||
        socketpair(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0, pair) != 0) return Fail(env);
    const bool sent = socket->ReplyDescriptor(id, pair[1]);
    close(pair[1]);
    if (!sent) {
        close(pair[0]);
        return Fail(env);
    }
    auto port = ObservationPort(env, pair[0], ObservationSide::Owner);
    return port ? port : Fail(env);
} catch (...) {
    return Fail(env);
}

napi_value MarkPending(napi_env env, napi_callback_info info) {
    auto* socket = Receiver(env, info);
    napi_value value;
    if (!socket || napi_get_boolean(env, socket->MarkPending(), &value) != napi_ok) return Fail(env);
    return value;
}

napi_value Close(napi_env env, napi_callback_info info) {
    auto* socket = Receiver(env, info);
    if (!socket) return Fail(env);
    socket->Close();
    napi_value value;
    napi_get_undefined(env, &value);
    return value;
}

void Finalize(napi_env, void* data, void*) {
    delete static_cast<ControlSocket*>(data);
}

struct Exchange {
    std::string directory, request, response, expected;
    int fd = -1;
    ~Exchange() { if (fd >= 0) close(fd); }
    napi_async_work task = nullptr;
    napi_deferred deferred = nullptr;
};

void Execute(napi_env, void* data) noexcept try {
    auto& work = *static_cast<Exchange*>(data);
    if (!Prepare(work.directory)) return;
    if (!work.expected.empty()) {
        work.fd = ControlSocket::RequestDescriptor(work.directory, work.request, work.expected);
    } else if (work.request.empty()) {
        work.response = ControlSocket::ReadResult(work.directory);
    } else {
        work.response = ControlSocket::Absent(work.directory) ? "absent" :
            ControlSocket::Exchange(work.directory, work.request);
    }
} catch (...) {
    static_cast<Exchange*>(data)->response.clear();
}

void Complete(napi_env env, napi_status status, void* data) {
    std::unique_ptr<Exchange> work(static_cast<Exchange*>(data));
    if (!env) return;
    if (work->task) napi_delete_async_work(env, work->task);
    napi_value result;
    if (status != napi_ok) work->response.clear();
    if (!work->expected.empty()) {
        result = status == napi_ok && work->fd >= 0 ?
            ObservationPort(env, std::exchange(work->fd, -1), ObservationSide::Client) : nullptr;
    } else if (napi_create_string_utf8(env, work->response.data(), work->response.size(), &result) != napi_ok) {
        result = nullptr;
    }
    if (result) {
        napi_resolve_deferred(env, work->deferred, result);
    } else {
        napi_get_undefined(env, &result);
        napi_reject_deferred(env, work->deferred, result);
    }
}
}  // namespace

napi_value ListenControl(napi_env env, napi_callback_info info) try {
    size_t count = 1;
    napi_value argument, object;
    std::string path;
    const napi_property_descriptor methods[] = {
        {"read", nullptr, Read, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"reply", nullptr, Submit<&ControlSocket::Reply>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"replyObservation", nullptr, ReplyObservation, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"markPending", nullptr, MarkPending, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"confirmCleanup", nullptr, Submit<&ControlSocket::ConfirmCleanup>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    auto socket = std::make_unique<ControlSocket>();
    if (napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr) != napi_ok || count != 1 ||
        !String(env, argument, path) || !Prepare(path) || !socket->Listen(path) ||
        napi_create_object(env, &object) != napi_ok || napi_type_tag_object(env, object, &kControlTag) != napi_ok ||
        napi_define_properties(env, object, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok ||
        napi_wrap(env, object, socket.get(), Finalize, nullptr, nullptr) != napi_ok) return Fail(env);
    socket.release();
    return object;
} catch (...) {
    return Fail(env);
}

namespace {
napi_value Schedule(napi_env env, napi_callback_info info, size_t expected) try {
    size_t count = 3;
    napi_value args[3], name, promise;
    auto work = std::make_unique<Exchange>();
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != expected ||
        !String(env, args[0], work->directory) || (count >= 2 && !String(env, args[1], work->request)) ||
        (count == 3 && !String(env, args[2], work->expected)) ||
        napi_create_string_utf8(env, "FlClash.control", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_promise(env, &work->deferred, &promise) != napi_ok) return Fail(env);
    if (napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->task) != napi_ok ||
        napi_queue_async_work(env, work->task) != napi_ok) {
        Complete(env, napi_generic_failure, work.release());
    } else {
        work.release();
    }
    return promise;
} catch (...) {
    return Fail(env);
}
}  // namespace

napi_value ExchangeControl(napi_env env, napi_callback_info info) {
    return Schedule(env, info, 2);
}

napi_value RequestObservation(napi_env env, napi_callback_info info) {
    return Schedule(env, info, 3);
}

napi_value ReadControlResult(napi_env env, napi_callback_info info) {
    return Schedule(env, info, 1);
}
