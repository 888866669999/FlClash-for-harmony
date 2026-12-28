#pragma once

#include <atomic>
#include <cstdint>

class ProxyProbe {
public:
    ProxyProbe() = default;
    ~ProxyProbe();
    ProxyProbe(const ProxyProbe&) = delete;
    ProxyProbe& operator=(const ProxyProbe&) = delete;

    int Prepare();
    const char* Check(const char* interfaceName, uint16_t* sourcePort = nullptr) noexcept;
#if FLCLASH_SERVICE_LAB
    bool CheckDelay(const std::atomic<uint16_t>& sourcePort) const noexcept;
#endif
    static bool BindLoopback(int fd, uint16_t* port = nullptr);
    static int CopySocket(int fd);
    static void ReleaseSocket(int fd);

private:
    int listener_ = -1;
};
