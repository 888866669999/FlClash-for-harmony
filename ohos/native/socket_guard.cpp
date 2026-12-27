#include "socket_guard.h"
#include "platform_host.h"
#include "proxy_probe.h"
#include "socket_reply.h"

#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <utility>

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

struct Pending {
    State state;
    int fd = -1;

    bool Live() const {
        std::lock_guard lock(state->mutex);
        return !state->closed && !state->answered && GuardState::Clock::now() < state->deadline;
    }

    void Reject() { state->Answer(false); }

    void Finish(bool ok) {
        if (fd < 0) return;
        ProxyProbe::ReleaseSocket(std::exchange(fd, -1));
        state->Answer(ok);
    }

    ~Pending() { Finish(false); }
};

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
    if (napi_create_threadsafe_function(env, protect, nullptr, label, 1, 1, nullptr, nullptr, nullptr,
                                        SocketReply::Dispatch<Pending>,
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
    HostLease owner;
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
