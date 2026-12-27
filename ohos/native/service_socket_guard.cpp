#include "service_socket_guard.h"

#include "network_socket.h"
#include "platform_host.h"
#include "socket_reply.h"

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <utility>

struct ServiceGuardState {
    HostLease lease;
    std::mutex mutex;
    std::condition_variable ready;
    napi_threadsafe_function callback = nullptr;
    std::function<bool(int)> filter;
    size_t pending = 0;
    uint64_t granted = 0;
    bool closed = false;
    bool released = false;
    bool finalized = false;
    bool detached = false;

    void DrainLocked() {
        if (closed && detached && released && finalized && !pending) lease.Reset();
    }

    void Close(bool teardown = false) {
        napi_threadsafe_function target;
        bool alreadyReleased;
        {
            std::lock_guard lock(mutex);
            if (teardown) finalized = true;
            if (closed) return DrainLocked();
            closed = true;
            ready.notify_all();
            target = std::exchange(callback, nullptr);
            alreadyReleased = released;
        }
        const bool cleared = alreadyReleased || concord_set_platform_host(nullptr) == 0;
        if (target && !teardown) napi_release_threadsafe_function(target, napi_tsfn_release);
        std::lock_guard lock(mutex);
        detached = cleared;
        DrainLocked();
    }
};

namespace {
using State = std::shared_ptr<ServiceGuardState>;
using Clock = std::chrono::steady_clock;

struct Request {
    const Clock::time_point deadline = Clock::now() + std::chrono::seconds(1);
    State state;
    bool answered = false;
    bool granted = false;

    bool LiveLocked() const {
        return !state->closed && !state->released && state->callback && Clock::now() < deadline;
    }

    void AnswerLocked(bool ok) {
        if (answered) return;
        answered = true;
        granted = ok && LiveLocked();
        state->ready.notify_all();
    }

    bool Wait() {
        std::unique_lock lock(state->mutex);
        state->ready.wait_until(lock, deadline, [&] { return answered || !LiveLocked(); });
        if (!granted || !LiveLocked()) return false;
        ++state->granted;
        return true;
    }
};

struct Pending {
    std::shared_ptr<Request> request;
    int fd = -1;

    bool Live() const {
        std::lock_guard lock(request->state->mutex);
        return !request->answered && request->LiveLocked();
    }

    void Reject() {
        if (!request) return;
        std::lock_guard lock(request->state->mutex);
        request->AnswerLocked(false);
    }

    void Finish(bool ok) {
        if (fd < 0) return;
        ReleaseNetworkSocket(std::exchange(fd, -1));
        auto job = std::move(request);
        auto& state = *job->state;
        std::lock_guard lock(state.mutex);
        --state.pending;
        job->AnswerLocked(ok);
        state.DrainLocked();
    }

    ~Pending() { Finish(false); }
};

std::shared_ptr<Request> Post(const State& state, int fd, bool probe) {
    auto request = std::make_shared<Request>();
    request->state = state;
    auto pending = std::make_unique<Pending>();
    pending->request = request;
    std::lock_guard lock(state->mutex);
    if (!request->LiveLocked() || state->pending >= ServiceSocketGuard::kCapacity) return {};
    pending->fd = CopyNetworkSocket(fd);
    if (pending->fd < 0) return {};
    ++state->pending;
    if (!probe && state->filter && !state->filter(pending->fd)) return {};
    const auto status = napi_call_threadsafe_function(state->callback, pending.get(), napi_tsfn_nonblocking);
    if (status != napi_ok) {
        if (status == napi_closing) {
            state->callback = nullptr;
            state->ready.notify_all();
        }
        return {};
    }
    pending.release();
    return request;
}

bool Protect(void* context, int32_t fd) noexcept try {
    auto request = Post(*static_cast<State*>(context), fd, false);
    return request && request->Wait();
} catch (...) {
    return false;
}

void Release(void* context) {
    std::unique_ptr<State> state(static_cast<State*>(context));
    std::lock_guard lock((*state)->mutex);
    (*state)->released = true;
    (*state)->ready.notify_all();
    (*state)->DrainLocked();
}

void Finalize(napi_env, void* data, void*) {
    std::unique_ptr<State> state(static_cast<State*>(data));
    (*state)->Close(true);
}
}  // namespace

ServiceSocketGuard::~ServiceSocketGuard() {
    Close();
}

bool ServiceSocketGuard::Open(napi_env env, napi_value callback, std::function<bool(int)> filter) {
    napi_valuetype type;
    napi_value label;
    if (state_ || napi_typeof(env, callback, &type) != napi_ok || type != napi_function ||
        napi_create_string_utf8(env, "Concord.serviceProtect", NAPI_AUTO_LENGTH, &label) != napi_ok) return false;
    auto state = std::make_shared<ServiceGuardState>();
    if (!state->lease) return false;
    state->filter = std::move(filter);
    auto tsfn = std::make_unique<State>(state);
    auto core = std::make_unique<State>(state);
    if (napi_create_threadsafe_function(env, callback, nullptr, label, kCapacity, 1, tsfn.get(), Finalize,
        nullptr, SocketReply::Dispatch<Pending>, &state->callback) != napi_ok) return false;
    tsfn.release();
    state_ = state;
    ConcordOhosHost host{core.release(), Protect, Release};
    if (concord_set_platform_host(&host) == 0) return true;
    Close();
    return false;
}

bool ServiceSocketGuard::ProtectBatch(const Batch& sockets) const {
    if (!state_) return false;
    std::array<std::shared_ptr<Request>, kCapacity> batch;
    for (size_t i = 0; i < sockets.size(); ++i) {
        batch[i] = Post(state_, sockets[i], true);
        if (!batch[i]) return false;
    }
    for (const auto& request : batch) {
        if (!request->Wait()) return false;
    }
    return true;
}

uint64_t ServiceSocketGuard::Granted() const {
    if (!state_) return 0;
    std::lock_guard lock(state_->mutex);
    return state_->granted;
}

void ServiceSocketGuard::Close() {
    if (state_) state_->Close();
}

bool ServiceSocketGuard::Drained() const {
    if (!state_) return true;
    std::lock_guard lock(state_->mutex);
    return !state_->lease;
}
