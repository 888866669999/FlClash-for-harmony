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
    void Close() { guard_.Close(); }
    bool Drained() const { return guard_.Drained(); }

private:
    ServiceSocketGuard guard_;
    std::shared_ptr<std::atomic_bool> armed_ = std::make_shared<std::atomic_bool>(false);
    bool verified_ = false;
};
