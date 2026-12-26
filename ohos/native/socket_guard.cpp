#include "socket_guard.h"
#include "proxy_probe.h"

#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <utility>

extern "C" {
struct ConcordOhosHost {
    void* context;
    bool (*protect)(void*, int32_t);
    void (*release)(void*);
};
int32_t concord_set_platform_host(const ConcordOhosHost* host);
}

struct GuardState {
    using Clock = std::chrono::steady_clock;
    Clock::time_point deadline;
    std::mutex mutex;
    std::condition_variable ready;
    napi_threadsafe_function callback = nullptr;
    bool used = false;
    bool answered = false;
    bool granted = false;
    bool closed = false;
    bool running = false;

    void Answer(bool result) {
        std::lock_guard lock(mutex);
        if (closed || answered) return;
        answered = true;
        granted = result && Clock::now() < deadline;
        ready.notify_one();
    }
};

namespace {
using State = std::shared_ptr<GuardState>;
std::mutex hostOwner;

struct Pending {
    State state;
    int fd = -1;

    void Finish(bool ok) {
        if (fd < 0) return;
        ProxyProbe::ReleaseSocket(std::exchange(fd, -1));
        state->Answer(ok);
    }

    ~Pending() { Finish(false); }
};

void Finalize(napi_env, void* data, void*) {
    delete static_cast<Pending*>(data);
}

napi_value Answer(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value value;
    void* data = nullptr;
    if (napi_get_cb_info(env, info, &count, &value, nullptr, &data) == napi_ok && data) {
        bool ok = false;
        static_cast<Pending*>(data)->Finish(count == 1 && napi_get_value_bool(env, value, &ok) == napi_ok && ok);
    }
    napi_value result = nullptr;
    napi_get_undefined(env, &result);
    return result;
}

void Dispatch(napi_env env, napi_value callback, void*, void* data) {
    std::unique_ptr<Pending> pending(static_cast<Pending*>(data));
    if (!pending || !env || !callback) return;
    {
        std::lock_guard lock(pending->state->mutex);
        if (pending->state->closed || pending->state->answered ||
            GuardState::Clock::now() >= pending->state->deadline) return;
    }
    napi_value receiver, args[2];
    if (napi_get_undefined(env, &receiver) != napi_ok || napi_create_int32(env, pending->fd, &args[0]) != napi_ok ||
        napi_create_function(env, "answer", NAPI_AUTO_LENGTH, Answer, pending.get(), &args[1]) != napi_ok ||
        napi_add_finalizer(env, args[1], pending.get(), Finalize, nullptr, nullptr) != napi_ok) return;
    // Keep the duplicated socket alive until the OS call settles, even if the core already timed out.
    auto* job = pending.release();
    if (napi_call_function(env, receiver, callback, 2, args, nullptr) != napi_ok) {
        napi_value error;
        napi_get_and_clear_last_exception(env, &error);
        job->state->Answer(false);
    }
}

bool Protect(void* context, int32_t fd) noexcept try {
    if (!context) return false;
    auto state = *static_cast<State*>(context);
    auto pending = std::make_unique<Pending>();
    pending->state = state;
    std::unique_lock lock(state->mutex);
    if (state->closed || state->used || !state->callback) return false;
    state->used = true;
    state->deadline = GuardState::Clock::now() + std::chrono::seconds(1);
    pending->fd = ProxyProbe::CopySocket(fd);
    if (pending->fd < 0) return false;
    const auto status = napi_call_threadsafe_function(state->callback, pending.get(), napi_tsfn_nonblocking);
    if (status != napi_ok) {
        if (status == napi_closing) state->callback = nullptr;
        return false;
    }
    pending.release();
    if (!state->ready.wait_until(lock, state->deadline, [&] { return state->closed || state->answered; })) {
        state->closed = true;
    }
    return !state->closed && state->granted;
} catch (...) {
    return false;
}

void Release(void* context) {
    delete static_cast<State*>(context);
}
}  // namespace

SocketGuard::~SocketGuard() {
    Cancel();
}

bool SocketGuard::Prepare(napi_env env, napi_value protect) {
    napi_valuetype type;
    napi_value label;
    if (napi_typeof(env, protect, &type) != napi_ok || type != napi_function ||
        napi_create_string_utf8(env, "Concord.protect", NAPI_AUTO_LENGTH, &label) != napi_ok) return false;

    std::unique_lock lock(mutex_);
    if (state_) {
        std::lock_guard stateLock(state_->mutex);
        if (!state_->closed || state_->running) return false;
    }
    auto state = std::make_shared<GuardState>();
    if (napi_create_threadsafe_function(env, protect, nullptr, label, 1, 1, nullptr, nullptr, nullptr, Dispatch,
                                        &state->callback) != napi_ok) return false;
    napi_threadsafe_function previous = nullptr;
    if (state_) {
        std::lock_guard stateLock(state_->mutex);
        previous = std::exchange(state_->callback, nullptr);
    }
    state_ = std::move(state);
    lock.unlock();
    if (previous) napi_release_threadsafe_function(previous, napi_tsfn_release);
    return true;
}

const char* SocketGuard::Check(ProxyProbe& probe, const char* interfaceName) {
    std::unique_lock owner(hostOwner, std::try_to_lock);
    if (!owner) return "host";
    State state;
    {
        std::lock_guard lock(mutex_);
        state = state_;
    }
    if (!state) return "host";

    auto context = std::make_unique<State>(state);
    {
        std::lock_guard lock(state->mutex);
        if (state->closed) return "cancelled";
        if (state->running) return "host";
        state->running = true;
    }
    ConcordOhosHost host{context.release(), Protect, Release};
    if (concord_set_platform_host(&host) != 0) {
        {
            std::lock_guard lock(state->mutex);
            state->closed = true;
            state->running = false;
            state->ready.notify_one();
        }
        return "host";
    }
    const char* failure = probe.Check(interfaceName);
    {
        std::lock_guard lock(state->mutex);
        if (!failure && (state->closed || !state->granted)) failure = "protect";
        state->closed = true;
        state->ready.notify_one();
    }
    const int detached = concord_set_platform_host(nullptr);
    {
        std::lock_guard lock(state->mutex);
        state->running = false;
    }
    return detached == 0 ? failure : "detach";
}

void SocketGuard::Cancel() {
    State state;
    {
        std::lock_guard lock(mutex_);
        state = state_;
    }
    if (!state) return;
    // Leave state_ in place so a concurrent Check keeps its own protection generation.
    napi_threadsafe_function callback = nullptr;
    {
        std::lock_guard lock(state->mutex);
        state->closed = true;
        state->ready.notify_one();
        callback = std::exchange(state->callback, nullptr);
    }
    if (callback) napi_release_threadsafe_function(callback, napi_tsfn_release);
}
