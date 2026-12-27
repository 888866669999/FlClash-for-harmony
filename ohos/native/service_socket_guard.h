#pragma once

#include <napi/native_api.h>

#include <array>
#include <cstdint>
#include <functional>
#include <memory>

struct ServiceGuardState;

class ServiceSocketGuard {
public:
    ServiceSocketGuard() = default;
    ~ServiceSocketGuard();
    ServiceSocketGuard(const ServiceSocketGuard&) = delete;
    ServiceSocketGuard& operator=(const ServiceSocketGuard&) = delete;

    bool Open(napi_env env, napi_value callback, std::function<bool(int)> filter = {});
    static constexpr size_t kCapacity = 32;
    using Batch = std::array<int, kCapacity>;
    bool ProtectBatch(const Batch& sockets) const;
    uint64_t Granted() const;
    void Close();
    bool Drained() const;

private:
    std::shared_ptr<ServiceGuardState> state_;
};
