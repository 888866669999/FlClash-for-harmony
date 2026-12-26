#pragma once

#include <napi/native_api.h>

#include <memory>
#include <mutex>

class ProxyProbe;
struct GuardState;

class SocketGuard {
public:
    SocketGuard() = default;
    ~SocketGuard();
    SocketGuard(const SocketGuard&) = delete;
    SocketGuard& operator=(const SocketGuard&) = delete;

    bool Prepare(napi_env env, napi_value protect);
    const char* Check(ProxyProbe& probe, const char* interfaceName);
    void Cancel();

private:
    std::mutex mutex_;
    std::shared_ptr<GuardState> state_;
};
