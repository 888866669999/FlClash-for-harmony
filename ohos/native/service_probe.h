#pragma once

#include "service_socket_guard.h"

#include <atomic>
#include <cstdint>

class ProxyProbe;
class TunnelProbe;

class ServiceProbe {
public:
    bool Open(napi_env env, napi_value callback);
    bool CheckBatch(const TunnelProbe& tunnel);
    const char* CheckProxy(ProxyProbe& proxy, const char* interfaceName, uint16_t& sourcePort);
    bool ArmDelay();
    bool CheckDelay(ProxyProbe& proxy);
    void Disarm() { gate_->armed = false; }
    void Close() { Disarm(); guard_.Close(); }
    bool Drained() const { return guard_.Drained(); }

private:
    ServiceSocketGuard guard_;
    struct Gate {
        std::atomic_bool armed{false};
        std::atomic<uint16_t> port{0};
    };
    std::shared_ptr<Gate> gate_ = std::make_shared<Gate>();
    uint64_t beforeDelay_ = 0;
    bool verified_ = false;
};
