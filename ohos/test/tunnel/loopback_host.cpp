#include "control_socket.h"
#include "platform_host.h"

#include <string>

namespace {
struct LoopbackHost {
    const std::string path;
    const std::string id;
    std::atomic_flag used = ATOMIC_FLAG_INIT;
};

bool Bind(void* context, int32_t fd) noexcept try {
    auto& host = *static_cast<LoopbackHost*>(context);
    if (fd < 3 || host.used.test_and_set()) return false;
    return ControlSocket::Exchange(host.path, host.id + ":guard", fd) == host.id + ":bound";
} catch (...) {
    return false;
}

void Release(void* context) {
    delete static_cast<LoopbackHost*>(context);
}
}  // namespace

extern "C" __attribute__((visibility("default"))) int peer_host(decltype(&concord_set_platform_host) install,
                                                                const char* path, const char* id) noexcept try {
    if (!install) return -1;
    if (!path && !id) return install(nullptr);
    if (!path || !id || !*path || !*id) return -1;
    const ConcordOhosHost host{new LoopbackHost{path, id}, Bind, Release};
    return install(&host);
} catch (...) {
    return -1;
}
