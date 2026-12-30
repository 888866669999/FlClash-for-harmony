#include "control_bridge.h"
#include "service_stream.h"
#if FLCLASH_SERVICE_LAB
#include "dns_address.h"
#include "service_probe.h"
#endif
#include "packet_probe.h"
#include "profile_bridge.h"
#include "proxy_probe.h"
#include "socket_guard.h"
#include "tunnel_probe.h"

#include <napi/native_api.h>

#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <utility>

extern "C" {
int32_t concord_start();
uint64_t concord_adopt_fd(int32_t fd);
uint64_t concord_open_callback(bool (*deliver)(void*, const uint8_t*, size_t), void* context,
                               void (*release)(void*));
int32_t concord_send(uint64_t session, const uint8_t* message, size_t length);
void concord_close(uint64_t session);
}

namespace {
constexpr napi_type_tag kSessionTag{0x964b155135d343a4, 0x8e03c4ac4c2f2f12};
constexpr size_t kLimit = 64 * 1024;

struct Inbox {
    std::mutex mutex;
    std::condition_variable ready;
    bool waiting = false;
    bool closed = false;
    std::string reply;

    void Cancel() {
        std::lock_guard lock(mutex);
        closed = true;
        ready.notify_one();
    }
};

using Receiver = std::shared_ptr<Inbox>;

bool Deliver(void* context, const uint8_t* bytes, size_t size) noexcept {
    Inbox& inbox = **static_cast<Receiver*>(context);
    std::lock_guard lock(inbox.mutex);
    if (inbox.closed) return false;
    if (inbox.waiting && bytes && size && size <= kLimit) {
        try {
            inbox.reply.assign(reinterpret_cast<const char*>(bytes), size);
            inbox.waiting = false;
            inbox.ready.notify_one();
            return true;
        } catch (...) {
        }
    }
    inbox.closed = true;
    inbox.ready.notify_one();
    return false;
}

void Release(void* context) {
    std::unique_ptr<Receiver> receiver(static_cast<Receiver*>(context));
    (*receiver)->Cancel();
}

struct Session {
    Receiver inbox = std::make_shared<Inbox>();
    PacketProbe probe;
    TunnelProbe tunnel;
    ProxyProbe proxy;
    SocketGuard guard;
#if FLCLASH_SERVICE_LAB
    ProxyProbe alternate;
    ServiceProbe service;
#endif
    uint64_t id = 0;
    bool busy = false;

    ~Session() {
        if (id) concord_close(id);
    }

    bool Exchange(const std::string& message, std::string& response) {
        if (!id) {
            if (concord_start() != 0) return false;
            // Concord releases its reference even on open failure, possibly after our last worker exits.
            id = concord_open_callback(Deliver, new Receiver(inbox), Release);
            if (!id) return false;
        }
        {
            std::lock_guard lock(inbox->mutex);
            if (inbox->closed) return false;
            inbox->waiting = true;
        }
        if (concord_send(id, reinterpret_cast<const uint8_t*>(message.data()), message.size()) != 1) return false;
        std::unique_lock lock(inbox->mutex);
        if (!inbox->ready.wait_for(lock, std::chrono::seconds(5), [this] {
                return inbox->closed || !inbox->waiting;
            }) || inbox->closed) return false;
        response.swap(inbox->reply);
        return true;
    }
};

using Handle = std::shared_ptr<Session>;

enum class Action {
    Request, Loopback, Proxy,
#if FLCLASH_SERVICE_LAB
    SocketBatch, ServiceProxy, ServiceDelay,
#endif
};

struct Work {
    Handle session;
    napi_async_work task = nullptr;
    napi_deferred deferred = nullptr;
    std::string message;
    std::string response;
    Action action = Action::Request;
#if FLCLASH_SERVICE_LAB
    uint16_t sourcePort = 0;
    bool alternate = false;
#endif
    const char* failure = nullptr;
    bool success = false;
};

void Execute(napi_env, void* data) noexcept {
    auto& work = *static_cast<Work*>(data);
    try {
        auto& session = *work.session;
        switch (work.action) {
            case Action::Request:
                work.success = session.Exchange(work.message, work.response);
                break;
            case Action::Loopback:
                work.success = session.probe.Check();
                break;
            case Action::Proxy:
                work.failure = session.guard.Check(session.proxy, session.tunnel.Interface());
                work.success = !work.failure;
                break;
#if FLCLASH_SERVICE_LAB
            case Action::SocketBatch:
                work.success = session.service.CheckBatch(session.tunnel);
                break;
            case Action::ServiceDelay:
                work.success = session.service.CheckDelay(work.alternate ? session.alternate : session.proxy);
                break;
            case Action::ServiceProxy:
                work.failure = session.service.CheckProxy(work.alternate ? session.alternate : session.proxy,
                                                          session.tunnel.Interface(), work.sourcePort);
                work.success = !work.failure;
                break;
#endif
        }
    } catch (...) {
        work.success = false;
    }
}

napi_status Result(napi_env env, const Work& work, napi_value* value) {
    if (work.action == Action::Request) {
        return napi_create_string_utf8(env, work.response.data(), work.response.size(), value);
    }
#if FLCLASH_SERVICE_LAB
    if (work.action == Action::ServiceProxy) return napi_create_uint32(env, work.sourcePort, value);
#endif
    return napi_get_undefined(env, value);
}

void Complete(napi_env env, napi_status status, void* data) {
    std::unique_ptr<Work> work(static_cast<Work*>(data));
    if (work->task) napi_delete_async_work(env, work->task);
    work->session->busy = false;
#if FLCLASH_SERVICE_LAB
    if (work->action == Action::ServiceDelay) work->session->service.Disarm();
#endif
    if (work->action == Action::Proxy) work->session->guard.Cancel();
    const bool request = work->action == Action::Request;
    auto& inbox = *work->session->inbox;
    {
        std::lock_guard lock(inbox.mutex);
        if (inbox.closed) work->success = false;
    }
    napi_value value;
    if (status == napi_ok && work->success && Result(env, *work, &value) == napi_ok) {
        napi_resolve_deferred(env, work->deferred, value);
        return;
    }
    if (request) inbox.Cancel();
    napi_value message;
    const char* reason = request ? "Concord exchange failed or timed out" : "Packet check failed or timed out";
    if (work->failure) reason = work->failure;
    if (napi_create_string_utf8(env, reason, NAPI_AUTO_LENGTH, &message) == napi_ok &&
        napi_create_error(env, nullptr, message, &value) == napi_ok) {
        napi_reject_deferred(env, work->deferred, value);
    } else {
        napi_throw_error(env, nullptr, reason);
    }
}

napi_value Fail(napi_env env, const char* reason) {
    napi_throw_error(env, nullptr, reason);
    return nullptr;
}

Handle* Unwrap(napi_env env, napi_callback_info info, napi_value* argument = nullptr) {
    napi_value self;
    size_t count = argument ? 1 : 0;
    bool valid = false;
    void* data = nullptr;
    if (napi_get_cb_info(env, info, &count, argument, &self, nullptr) != napi_ok ||
        (argument && count != 1) || napi_check_object_type_tag(env, self, &kSessionTag, &valid) != napi_ok ||
        !valid || napi_unwrap(env, self, &data) != napi_ok) return nullptr;
    return static_cast<Handle*>(data);
}

Session* Connected(napi_env env, napi_callback_info info, napi_value* argument = nullptr) {
    Handle* handle = Unwrap(env, info, argument);
    if (!handle || !*handle || (*handle)->busy || !(*handle)->id) return nullptr;
    return handle->get();
}

napi_value Token(napi_env env, uint64_t token) {
    napi_value result;
    if (!token || token > 9007199254740991ULL || napi_create_double(env, static_cast<double>(token), &result) != napi_ok) {
        return Fail(env, "Could not prepare inherited TUN");
    }
    return result;
}

napi_value PrepareLoopback(napi_env env, napi_callback_info info) {
    auto* session = Connected(env, info);
    if (!session) return Fail(env, "Expected a connected session");
    const int fd = session->probe.OpenEndpoint();
    return Token(env, fd < 0 ? 0 : concord_adopt_fd(fd));
}

napi_value AdoptTunnel(napi_env env, napi_callback_info info) {
    napi_value argument;
    auto* session = Connected(env, info, &argument);
    double fd;
    if (!session || napi_get_value_double(env, argument, &fd) != napi_ok ||
        !(fd >= 3 && fd <= INT32_MAX) || static_cast<int32_t>(fd) != fd) {
        return Fail(env, "Expected a system TUN descriptor");
    }
    const int copy = session->tunnel.Duplicate(static_cast<int>(fd));
    return Token(env, copy < 0 ? 0 : concord_adopt_fd(copy));
}

napi_value Route(napi_env env, napi_callback_info info) {
    auto* session = Connected(env, info);
    napi_value result;
    if (!session || napi_create_string_utf8(env, session->tunnel.Route(), NAPI_AUTO_LENGTH, &result) != napi_ok) {
        return Fail(env, "Could not check route");
    }
    return result;
}

napi_value OpenSocket(napi_env env, napi_callback_info info) {
    auto* session = Connected(env, info);
    const int fd = session ? session->tunnel.OpenSocket() : -1;
    napi_value result;
    if (fd <= 0 || napi_create_int32(env, fd, &result) != napi_ok) return Fail(env, "Could not open probe socket");
    return result;
}

napi_value CheckProtection(napi_env env, napi_callback_info info) {
    auto* session = Connected(env, info);
    napi_value result;
    if (!session || napi_get_boolean(env, session->tunnel.CheckProtection(), &result) != napi_ok) {
        return Fail(env, "Could not check socket protection");
    }
    return result;
}

napi_value Queue(napi_env env, std::unique_ptr<Work> work) {
    napi_value name;
    napi_value promise;
    const char* label = work->action == Action::Request ? "Concord.request" : "Concord.checkPacket";
    if (napi_create_string_utf8(env, label, NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_promise(env, &work->deferred, &promise) != napi_ok) {
        if (work->action == Action::Proxy) work->session->guard.Cancel();
        return Fail(env, "Could not create Concord request");
    }
    work->session->busy = true;
    if (napi_create_async_work(env, nullptr, name, Execute, Complete, work.get(), &work->task) != napi_ok ||
#if FLCLASH_SERVICE_LAB
        (work->action == Action::ServiceDelay && !work->session->service.ArmDelay()) ||
#endif
        napi_queue_async_work(env, work->task) != napi_ok) {
#if FLCLASH_SERVICE_LAB
        if (work->action == Action::ServiceDelay) {
            work->session->service.Disarm();
            work->session->busy = false;
            if (work->task) napi_delete_async_work(env, work->task);
            napi_value unused;
            if (napi_get_undefined(env, &unused) == napi_ok) napi_resolve_deferred(env, work->deferred, unused);
            return Fail(env, "Could not start delay responder");
        }
#endif
        Complete(env, napi_generic_failure, work.release());
    } else {
        work.release();
    }
    return promise;
}

napi_value Request(napi_env env, napi_callback_info info) try {
    napi_value argument;
    Handle* handle = Unwrap(env, info, &argument);
    if (!handle || !*handle || (*handle)->busy) return Fail(env, "Expected an idle Concord session");
    size_t length = 0;
    if (napi_get_value_string_utf8(env, argument, nullptr, 0, &length) != napi_ok || !length || length > kLimit) {
        return Fail(env, "Invalid Concord request");
    }
    auto work = std::make_unique<Work>();
    work->session = *handle;
    work->message.resize(length);
    size_t copied = 0;
    if (napi_get_value_string_utf8(env, argument, work->message.data(), length + 1, &copied) != napi_ok ||
        copied != length) return Fail(env, "Could not read Concord request");
    return Queue(env, std::move(work));
} catch (...) {
    return Fail(env, "Could not allocate Concord request");
}

napi_value CheckPacket(napi_env env, napi_callback_info info, Action action) try {
#if FLCLASH_SERVICE_LAB
    napi_value selection = nullptr;
    const bool selects = action == Action::ServiceProxy || action == Action::ServiceDelay;
    Handle* handle = Unwrap(env, info, selects ? &selection : nullptr);
#else
    Handle* handle = Unwrap(env, info);
#endif
    if (!handle || !*handle || (*handle)->busy || !(*handle)->id) return Fail(env, "Expected a connected session");
    auto work = std::make_unique<Work>();
    work->session = *handle;
    work->action = action;
#if FLCLASH_SERVICE_LAB
    if (selects && napi_get_value_bool(env, selection, &work->alternate) != napi_ok) {
        return Fail(env, "Expected a boolean proxy selection");
    }
#endif
    return Queue(env, std::move(work));
} catch (...) {
    return Fail(env, "Could not allocate packet probe");
}

napi_value CheckLoopback(napi_env env, napi_callback_info info) {
    return CheckPacket(env, info, Action::Loopback);
}

#if FLCLASH_SERVICE_LAB
napi_value OpenSocketGuard(napi_env env, napi_callback_info info) try {
    napi_value callback, result;
    auto* session = Connected(env, info, &callback);
    if (!session || napi_get_undefined(env, &result) != napi_ok || !session->service.Open(env, callback)) {
        return Fail(env, "Cannot open service socket guard");
    }
    return result;
} catch (...) {
    return Fail(env, "Cannot allocate service socket guard");
}

napi_value CheckSocketBatch(napi_env env, napi_callback_info info) {
    return CheckPacket(env, info, Action::SocketBatch);
}

napi_value CheckServiceProxy(napi_env env, napi_callback_info info) {
    return CheckPacket(env, info, Action::ServiceProxy);
}

napi_value CheckServiceDelay(napi_env env, napi_callback_info info) {
    return CheckPacket(env, info, Action::ServiceDelay);
}

napi_value CloseSocketGuard(napi_env env, napi_callback_info info) {
    auto* handle = Unwrap(env, info);
    if (!handle || !*handle) return Fail(env, "Expected an open session");
    (*handle)->service.Close();
    napi_value result;
    napi_get_undefined(env, &result);
    return result;
}

napi_value SocketGuardDrained(napi_env env, napi_callback_info info) {
    auto* handle = Unwrap(env, info);
    napi_value result;
    if (!handle || !*handle || napi_get_boolean(env, (*handle)->service.Drained(), &result) != napi_ok) {
        return Fail(env, "Cannot verify service socket guard");
    }
    return result;
}
#endif

napi_value ProxyPort(napi_env env, int port) {
    napi_value value;
    if (port < 1024 || napi_create_int32(env, port, &value) != napi_ok) return Fail(env, "Cannot bind local proxy");
    return value;
}

napi_value PrepareProxy(napi_env env, napi_callback_info info) {
    auto* session = Connected(env, info);
    return ProxyPort(env, session ? session->proxy.Prepare() : -1);
}

#if FLCLASH_SERVICE_LAB
napi_value PrepareAlternateProxy(napi_env env, napi_callback_info info) {
    auto* session = Connected(env, info);
    return ProxyPort(env, session ? session->alternate.Prepare() : -1);
}
#endif

napi_value CheckProxy(napi_env env, napi_callback_info info) try {
    napi_value callback;
    Handle* handle = Unwrap(env, info, &callback);
    if (!handle || !*handle || (*handle)->busy || !(*handle)->id) return Fail(env, "Expected a connected session");
    auto work = std::make_unique<Work>();
    work->session = *handle;
    work->action = Action::Proxy;
    if (!work->session->guard.Prepare(env, callback)) return Fail(env, "Expected a new protection callback");
    return Queue(env, std::move(work));
} catch (...) {
    return Fail(env, "Could not allocate proxy check");
}

napi_value Close(napi_env env, napi_callback_info info) {
    Handle* handle = Unwrap(env, info);
    if (!handle) return Fail(env, "Invalid Concord session");
    if (*handle) {
#if FLCLASH_SERVICE_LAB
        (*handle)->service.Close();
#endif
        (*handle)->guard.Cancel();
        (*handle)->inbox->Cancel();
        handle->reset();
    }
    napi_value result = nullptr;
    napi_get_undefined(env, &result);
    return result;
}

void Finalize(napi_env, void* data, void*) {
    delete static_cast<Handle*>(data);
}

napi_value Open(napi_env env, napi_callback_info) try {
    napi_value object;
    const napi_property_descriptor methods[] = {
        {"request", nullptr, Request, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"prepareLoopback", nullptr, PrepareLoopback, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"checkLoopback", nullptr, CheckLoopback, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"prepareProxy", nullptr, PrepareProxy, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"checkProxy", nullptr, CheckProxy, nullptr, nullptr, nullptr, napi_default, nullptr},
#if FLCLASH_SERVICE_LAB
        {"prepareAlternateProxy", nullptr, PrepareAlternateProxy, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"openSocketGuard", nullptr, OpenSocketGuard, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"checkSocketBatch", nullptr, CheckSocketBatch, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"checkServiceProxy", nullptr, CheckServiceProxy, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"checkServiceDelay", nullptr, CheckServiceDelay, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"closeSocketGuard", nullptr, CloseSocketGuard, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"socketGuardDrained", nullptr, SocketGuardDrained, nullptr, nullptr, nullptr, napi_default, nullptr},
#endif
        {"adoptTunnel", nullptr, AdoptTunnel, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"route", nullptr, Route, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"openSocket", nullptr, OpenSocket, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"checkProtection", nullptr, CheckProtection, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    auto handle = std::make_unique<Handle>(std::make_shared<Session>());
    if (napi_create_object(env, &object) != napi_ok || napi_type_tag_object(env, object, &kSessionTag) != napi_ok ||
        napi_define_properties(env, object, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok ||
        napi_wrap(env, object, handle.get(), Finalize, nullptr, nullptr) != napi_ok) {
        return Fail(env, "Could not create Concord session");
    }
    handle.release();
    return object;
} catch (...) {
    return Fail(env, "Could not allocate Concord session");
}

napi_value Init(napi_env env, napi_value exports) {
    const napi_property_descriptor methods[] = {
        {"profile", nullptr, Profile, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"exportProfile", nullptr, ExportProfile, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"open", nullptr, Open, nullptr, nullptr, nullptr, napi_default, nullptr},
#if FLCLASH_SERVICE_LAB
        {"dnsAddress", nullptr, DnsAddress, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"profileTrial", nullptr, ProfileTrial, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"openServiceStream", nullptr, OpenServiceStream, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"openObservationStream", nullptr, OpenObservationStream, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"listenControl", nullptr, ListenControl, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"readControlResult", nullptr, ReadControlResult, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"exchangeControl", nullptr, ExchangeControl, nullptr, nullptr, nullptr, napi_default, nullptr},
#endif
    };
#if defined(__x86_64__)
    constexpr bool emulatorBuild = true;
#else
    constexpr bool emulatorBuild = false;
#endif
    napi_value version, lab, emulator;
    if (napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok ||
        napi_get_boolean(env, emulatorBuild, &emulator) != napi_ok ||
        napi_set_named_property(env, exports, "emulatorBuild", emulator) != napi_ok ||
        napi_get_boolean(env, FLCLASH_SERVICE_LAB != 0, &lab) != napi_ok ||
        napi_set_named_property(env, exports, "serviceLab", lab) != napi_ok ||
        napi_create_string_utf8(env, FLCLASH_VERSION, NAPI_AUTO_LENGTH, &version) != napi_ok ||
        napi_set_named_property(env, exports, "version", version) != napi_ok) {
        return Fail(env, "Could not register Concord bridge");
    }
    return exports;
}
}  // namespace

NAPI_MODULE(flclash_bridge, Init)
