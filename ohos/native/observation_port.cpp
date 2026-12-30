#include "observation_port.h"
#include "observation_bytes.h"
#include "observation_frames.h"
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
using namespace observation;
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
    bool Start(int events, uv_poll_cb ready) {
        if (!events) return uv_poll_stop(&handle) == 0;
        return uv_poll_start(&handle, events, ready) == 0 && uv_async_send(&wake) == 0;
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
    const bool client;
    Reader reader;
    Outbox outbox;

    Port(napi_env env, int fd, ObservationSide side)
        : env(env), fd(fd), client(side == ObservationSide::Client),
          reader(client ? kResponseBytes : kRequestBytes), outbox(client ? kRequestBytes : kResponseBytes) {}

    ~Port() { Detach(); }

    static void Cleanup(napi_async_cleanup_hook_handle, void* data) {
        auto* port = static_cast<Poll*>(data)->owner;
        if (port) port->Abandon();
    }

    void Detach() {
        if (poll) std::exchange(poll, nullptr)->Close();
        if (fd >= 0) close(std::exchange(fd, -1));
        reader.Take();
        outbox.Clear();
    }

    void Abandon() {
        Detach();
        pending = nullptr;
        if (receiver) napi_delete_reference(env, std::exchange(receiver, nullptr));
    }

    void Resolve(const uint8_t* data, size_t size) {
        const auto target = std::exchange(pending, nullptr);
        const auto hold = std::exchange(receiver, nullptr);
        napi_value value;
        const bool created = client ? ObservationBytes(env, data, size, &value) :
            napi_create_string_utf8(env, data ? reinterpret_cast<const char*>(data) : "", size, &value) == napi_ok;
        if (created) {
            if (napi_resolve_deferred(env, target, value) != napi_ok) Detach();
        } else {
            Detach();
            if (napi_get_undefined(env, &value) == napi_ok) napi_reject_deferred(env, target, value);
        }
        if (hold) napi_delete_reference(env, hold);
    }

    void Close() {
        Detach();
        if (pending) Resolve(nullptr, 0);
    }

    bool Arm() {
        return poll && poll->Start((pending ? UV_READABLE : 0) | (outbox.Empty() ? 0 : UV_WRITABLE), Ready);
    }

    bool Flush() {
        for (unsigned i = 0; i < 4 && !outbox.Empty(); ++i) {
            const ssize_t n = send(fd, outbox.Next(), outbox.Remaining(), MSG_DONTWAIT | MSG_NOSIGNAL);
            if (n < 0) return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR;
            if (!outbox.Advance(static_cast<size_t>(n))) return false;
        }
        return true;
    }

    bool Read() {
        for (unsigned i = 0; i < 4 && !reader.Complete(); ++i) {
            iovec body{reader.Next(), reader.Capacity()};
            msghdr message{};
            message.msg_iov = &body;
            message.msg_iovlen = 1;
            const ssize_t n = recvmsg(fd, &message, MSG_DONTWAIT);
            if (n < 0) return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR;
            if ((message.msg_flags & (MSG_TRUNC | MSG_CTRUNC)) || !reader.Advance(static_cast<size_t>(n))) return false;
        }
        return true;
    }

    void Pump(int status, int events) {
        if (status < 0 || ((events & UV_WRITABLE) && !Flush()) ||
            ((events & UV_READABLE) && pending && !Read())) {
            Close();
            return;
        }
        if (pending && reader.Complete()) {
            const size_t size = reader.Size();
            auto data = reader.Take();
            if (!ValidUtf8(data.get(), size) || !poll->Start(outbox.Empty() ? 0 : UV_WRITABLE, Ready)) {
                Close();
                return;
            }
            Resolve(data.get(), size);
            return;
        }
        if (poll && !Arm()) Close();
    }

    bool Queue(napi_value value) {
        if (!poll) return false;
        size_t size = 0;
        if (client) {
            size_t copied = 0;
            char data[kRequestBytes + 1];
            if (napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || !size || size > kRequestBytes ||
                napi_get_value_string_utf8(env, value, data, sizeof(data), &copied) != napi_ok || copied != size ||
                !outbox.Push(reinterpret_cast<const uint8_t*>(data), size)) return false;
        } else {
            napi_typedarray_type type;
            napi_value buffer;
            size_t offset = 0;
            void* data = nullptr;
            if (napi_get_typedarray_info(env, value, &type, &size, &data, &buffer, &offset) != napi_ok ||
                type != napi_uint8_array || !outbox.Push(static_cast<const uint8_t*>(data), size)) return false;
        }
        return Flush() && Arm();
    }

    static void Ready(uv_poll_t* poll, int status, int events) {
        auto* port = static_cast<Poll*>(poll->data)->owner;
        if (!port) return;
        const auto env = port->env;
        napi_handle_scope scope;
        if (napi_open_handle_scope(env, &scope) != napi_ok) {
            port->Abandon();
            return;
        }
        port->Pump(status, events);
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
    if (!port->Arm()) port->Close();
    return promise;
}

napi_value Send(napi_env env, napi_callback_info info) {
    napi_value self, value, result;
    auto* port = Unwrap(env, info, self, &value);
    if (!port) return Fail(env);
    const bool sent = port->Queue(value);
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

napi_value ObservationPort(napi_env env, int fd, ObservationSide side) noexcept {
    if (fd < 0) return nullptr;
    std::unique_ptr<Port> port(new (std::nothrow) Port(env, fd, side));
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
    if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &length) != 0 || length != sizeof(type) || type != SOCK_STREAM ||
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
