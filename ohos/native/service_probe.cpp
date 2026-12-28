#include "service_probe.h"

#include "proxy_probe.h"
#include "tunnel_probe.h"

#include <sys/socket.h>
#include <unistd.h>

namespace {
struct Datagrams {
    ServiceSocketGuard::Batch sockets;
    Datagrams() { sockets.fill(-1); }
    ~Datagrams() {
        for (int fd : sockets) {
            if (fd >= 0) close(fd);
        }
    }
};
}  // namespace

bool ServiceProbe::Open(napi_env env, napi_value callback) {
    return guard_.Open(env, callback, [gate = gate_](int fd) {
        uint16_t port = 0;
        if (!gate->armed.exchange(false) || !ProxyProbe::BindLoopback(fd, &port)) return false;
        gate->port = port;
        return true;
    });
}

bool ServiceProbe::CheckBatch(const TunnelProbe& tunnel) {
    if (verified_ || guard_.Granted()) return false;
    Datagrams batch;
    for (auto& fd : batch.sockets) {
        fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
        if (fd < 3) return false;
    }
    if (!guard_.ProtectBatch(batch.sockets) || guard_.Granted() != batch.sockets.size()) return false;
    for (int fd : batch.sockets) {
        if (!tunnel.UsesOriginalRoute(fd)) return false;
    }
    verified_ = true;
    return true;
}

const char* ServiceProbe::CheckProxy(ProxyProbe& proxy, const char* interfaceName, uint16_t& sourcePort) {
    if (!verified_) return "host";
    const auto before = guard_.Granted();
    gate_->armed = true;
    const auto failure = proxy.Check(interfaceName, &sourcePort);
    Disarm();
    if (!failure && guard_.Granted() != before + 1) return "protect";
    return failure;
}

bool ServiceProbe::ArmDelay() {
    if (!verified_ || gate_->armed) return false;
    beforeDelay_ = guard_.Granted();
    gate_->port = 0;
    gate_->armed = true;
    return true;
}

bool ServiceProbe::CheckDelay(ProxyProbe& proxy) {
    const bool served = proxy.CheckDelay(gate_->port);
    Disarm();
    return served && guard_.Granted() == beforeDelay_ + 1;
}
