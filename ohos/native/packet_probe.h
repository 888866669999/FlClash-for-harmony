#pragma once

#include <cstdint>

class PacketProbe {
public:
    PacketProbe() = default;
    ~PacketProbe();
    PacketProbe(const PacketProbe&) = delete;
    PacketProbe& operator=(const PacketProbe&) = delete;

    uint64_t Prepare();
    bool Check();

private:
    int peer_ = -1;
};
