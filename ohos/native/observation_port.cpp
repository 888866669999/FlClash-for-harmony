#include "observation_port.h"
#include "utf8.h"

#include <fcntl.h>
#include <sys/socket.h>
#include <unistd.h>
#include <uv.h>

#include <cerrno>
#include <memory>
#include <new>
#include <utility>

namespace {
constexpr size_t kLimit = 64 * 1024;
constexpr napi_type_tag kTag{0x39bc073421b04219, 0xbb07eb2c59c31f20};

napi_value Fail(napi_env env) {
    napi_throw_error(env, nullptr, "Observation channel unavailable");
    return nullptr;
}

struct Port;

struct Poll {
    uv_poll_t handle{};
    uv_async_t wake{};
    Port* owner = nullptr;
    napi_async_cleanup_hook_handle cleanup = nullptr;
    unsigned handles = 0;

    static void Closed(uv_handle_t* handle) {
        auto* poll = static_cast<Poll*>(handle->data);
        if (--poll->handles) return;
        napi_remove_async_cleanup_hook(poll->cleanup);
        delete poll;
    }

    static void Wake(uv_async_t* wake) {
        auto* poll = static_cast<Poll*>(wake->data);
        if (!poll->owner) uv_close(reinterpret_cast<uv_handle_t*>(wake), Closed);
    }

    // HarmonyOS drives uv_run by fd: each arm and the close queue need a wakeup.
    bool Start(uv_poll_cb ready) {
        return uv_poll_start(&handle, UV_READABLE, ready) == 0 && uv_async_send(&wake) == 0;
    }

    void Close() {
        owner = nullptr;
        if (handles == 2) {
            uv_poll_stop(&handle);
            uv_close(reinterpret_cast<uv_handle_t*>(&handle), Closed);
        }
        auto* async = reinterpret_cast<uv_handle_t*>(&wake);
        uv_ref(async);
        if (uv_async_send(&wake) != 0) uv_close(async, Closed);
    }
};

struct Port {
    napi_env env;
    int fd;
    Poll* poll = nullptr;
    napi_deferred pending = nullptr;
    napi_ref receiver = nullptr;

    Port(napi_env env, int fd) : env(env), fd(fd) {}

    ~Port() { Detach(); }

    static void Cleanup(napi_async_cleanup_hook_handle, void* data) {
        auto* port = static_cast<Poll*>(data)->owner;
        if (port) port->Abandon();
    }

    void Detach() {
        if (poll) std::exchange(poll, nullptr)->Close();
        if (fd >= 0) close(std::exchange(fd, -1));
    }

    void Abandon() {
        Detach();
        pending = nullptr;
        if (receiver) napi_delete_reference(env, std::exchange(receiver, nullptr));
    }

    void Resolve(const char* data, size_t size) {
        const auto target = std::exchange(pending, nullptr);
        const auto hold = std::exchange(receiver, nullptr);
        napi_value value;
        if (napi_create_string_utf8(env, data, size, &value) == napi_ok) {
            if (napi_resolve_deferred(env, target, value) != napi_ok) Detach();
        } else {
            Detach();
            if (napi_get_undefined(env, &value) == napi_ok) napi_reject_deferred(env, target, value);
        }
        if (hold) napi_delete_reference(env, hold);
    }

    void Close() {
        Detach();
        if (pending) Resolve("", 0);
    }

    void Read(bool ready) {
        if (!pending || !poll) return;
        if (ready) {
            std::unique_ptr<char[]> data(new (std::nothrow) char[kLimit]);
            if (data) {
                iovec body{data.get(), kLimit};
                msghdr message{};
                message.msg_iov = &body;
                message.msg_iovlen = 1;
                const ssize_t size = recvmsg(fd, &message, MSG_DONTWAIT);
                if (size < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) return;
                if (size > 0 && static_cast<size_t>(size) <= kLimit && !(message.msg_flags & (MSG_TRUNC | MSG_CTRUNC)) &&
                    ValidUtf8(reinterpret_cast<const uint8_t*>(data.get()), size) && uv_poll_stop(&poll->handle) == 0) {
                    Resolve(data.get(), size);
                    return;
                }
            }
        }
        Close();
    }

    static void Ready(uv_poll_t* poll, int status, int events) {
        auto* port = static_cast<Poll*>(poll->data)->owner;
        if (!port || !port->pending) return;
        const auto env = port->env;
        napi_handle_scope scope;
        if (napi_open_handle_scope(env, &scope) != napi_ok) {
            port->Abandon();
            return;
        }
        port->Read(status == 0 && (events & UV_READABLE));
        napi_close_handle_scope(env, scope);
    }
};

Port* Unwrap(napi_env env, napi_callback_info info, napi_value& self, napi_value* argument = nullptr) {
    size_t count = argument ? 1 : 0;
    bool valid = false;
    void* data = nullptr;
    if (napi_get_cb_info(env, info, &count, argument, &self, nullptr) != napi_ok || (argument && !count) ||
        napi_check_object_type_tag(env, self, &kTag, &valid) != napi_ok || !valid ||
        napi_unwrap(env, self, &data) != napi_ok) return nullptr;
    return static_cast<Port*>(data);
}

napi_value Receive(napi_env env, napi_callback_info info) {
    napi_value self, promise;
    auto* port = Unwrap(env, info, self);
    if (!port || !port->poll || port->pending || port->receiver ||
        napi_create_reference(env, self, 1, &port->receiver) != napi_ok) return Fail(env);
    napi_deferred target;
    if (napi_create_promise(env, &target, &promise) != napi_ok) {
        napi_delete_reference(env, std::exchange(port->receiver, nullptr));
        return Fail(env);
    }
    port->pending = target;
    if (!port->poll || !port->poll->Start(Port::Ready)) port->Close();
    return promise;
}

napi_value Send(napi_env env, napi_callback_info info) {
    napi_value self, value, result;
    auto* port = Unwrap(env, info, self, &value);
    if (!port) return Fail(env);
    size_t size = 0, copied = 0;
    bool sent = false;
    if (port->fd >= 0 && napi_get_value_string_utf8(env, value, nullptr, 0, &size) == napi_ok && size && size <= kLimit) {
        std::unique_ptr<char[]> data(new (std::nothrow) char[size + 1]);
        sent = data && napi_get_value_string_utf8(env, value, data.get(), size + 1, &copied) == napi_ok && copied == size &&
               ValidUtf8(reinterpret_cast<const uint8_t*>(data.get()), size) &&
               send(port->fd, data.get(), size, MSG_NOSIGNAL | MSG_DONTWAIT) == static_cast<ssize_t>(size);
    }
    if (!sent) port->Close();
    return napi_get_boolean(env, sent, &result) == napi_ok ? result : Fail(env);
}

napi_value Close(napi_env env, napi_callback_info info) {
    napi_value self, result;
    auto* port = Unwrap(env, info, self);
    if (!port) return Fail(env);
    port->Close();
    return napi_get_undefined(env, &result) == napi_ok ? result : Fail(env);
}
}  // namespace

napi_value ObservationPort(napi_env env, int fd) noexcept {
    if (fd < 0) return nullptr;
    std::unique_ptr<Port> port(new (std::nothrow) Port(env, fd));
    if (!port) {
        close(fd);
        return nullptr;
    }
    const napi_property_descriptor methods[] = {
        {"receive", nullptr, Receive, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"send", nullptr, Send, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_value object;
    uv_loop_t* loop = nullptr;
    sockaddr_storage peer{};
    socklen_t length = sizeof(peer);
    const int flags = fcntl(fd, F_GETFL);
    if (fd < 3 || flags < 0 || !(flags & O_NONBLOCK) || fcntl(fd, F_GETFD) != FD_CLOEXEC ||
        getpeername(fd, reinterpret_cast<sockaddr*>(&peer), &length) != 0 || peer.ss_family != AF_UNIX) return nullptr;
    int type = 0;
    length = sizeof(type);
    if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &length) != 0 || length != sizeof(type) || type != SOCK_SEQPACKET ||
        napi_get_uv_event_loop(env, &loop) != napi_ok || !loop || napi_create_object(env, &object) != napi_ok ||
        napi_type_tag_object(env, object, &kTag) != napi_ok || napi_define_properties(env, object, 3, methods) != napi_ok)
        return nullptr;
    // The hook follows the poll through uv_close, independently of the wrapper's finalizer.
    std::unique_ptr<Poll> poll(new (std::nothrow) Poll{});
    if (!poll || napi_add_async_cleanup_hook(env, Port::Cleanup, poll.get(), &poll->cleanup) != napi_ok) return nullptr;
    if (uv_async_init(loop, &poll->wake, Poll::Wake) != 0) {
        napi_remove_async_cleanup_hook(poll->cleanup);
        return nullptr;
    }
    uv_unref(reinterpret_cast<uv_handle_t*>(&poll->wake));
    poll->wake.data = poll.get();
    poll->handles = 1;
    port->poll = poll.release();
    if (uv_poll_init(loop, &port->poll->handle, fd) != 0) return nullptr;
    port->poll->handle.data = port->poll;
    port->poll->handles = 2;
    port->poll->owner = port.get();
    if (napi_wrap(env, object, port.get(), [](napi_env, void* data, void*) { delete static_cast<Port*>(data); },
                  nullptr, nullptr) != napi_ok) return nullptr;
    port.release();
    return object;
}
