#pragma once

#include <cstdint>

class TunnelProbe {
public:
    TunnelProbe() = default;
    ~TunnelProbe();
    TunnelProbe(const TunnelProbe&) = delete;
    TunnelProbe& operator=(const TunnelProbe&) = delete;

    uint64_t Adopt(int fd);
    const char* Interface() const { return interface_; }
    const char* Route();
    int OpenSocket();
    bool CheckProtection();
    bool UsesOriginalRoute(int fd) const;

private:
    uint32_t original_ = 0;
    int socket_ = -1;
    bool adopted_ = false;
    char interface_[16]{};
};
