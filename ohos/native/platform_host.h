#pragma once

#include <atomic>
#include <cstdint>

extern "C" {
struct ConcordOhosHost {
    void* context;
    bool (*protect)(void*, int32_t);
    void (*release)(void*);
};
int32_t concord_set_platform_host(const ConcordOhosHost* host);
}

class HostLease {
public:
    HostLease() : held_(!owner_.test_and_set()) {}
    ~HostLease() { Reset(); }
    HostLease(const HostLease&) = delete;
    HostLease& operator=(const HostLease&) = delete;

    explicit operator bool() const { return held_; }
    void Reset() {
        if (held_) owner_.clear();
        held_ = false;
    }

private:
    inline static std::atomic_flag owner_ = ATOMIC_FLAG_INIT;
    bool held_;
};
