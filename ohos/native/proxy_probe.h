#pragma once

#include <cstdint>

class ProxyProbe {
public:
    ProxyProbe() = default;
    ~ProxyProbe();
    ProxyProbe(const ProxyProbe&) = delete;
    ProxyProbe& operator=(const ProxyProbe&) = delete;

    int Prepare();
    const char* Check(const char* interfaceName, uint16_t* sourcePort = nullptr) noexcept;
    static bool BindLoopback(int fd);
    static int CopySocket(int fd);
    static void ReleaseSocket(int fd);

private:
    int listener_ = -1;
};
