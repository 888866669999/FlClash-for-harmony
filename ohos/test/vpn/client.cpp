#include "control_socket.h"
#include "platform_host.h"
#include "proxy_probe.h"
#include "tunnel_probe.h"

#include <unistd.h>

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <utility>

namespace {
using Installer = decltype(&concord_set_platform_host);
using Adopter = uint64_t (*)(int32_t);

struct Run {
    const std::string root;
    const std::string id;
    TunnelProbe tunnel;
    ProxyProbe proxy;
    std::atomic<bool> armed{false};
    std::atomic<int> granted{0};
    bool installed = false;
    int staged = -1;

    Run(const char* files, const char* request) : root(files), id(request) {}
    ~Run() { if (staged >= 0) close(staged); }

    bool Exchange(const char* request, const char* reply, int fd = -1) const {
        return ControlSocket::Exchange(root, id + request, fd) == id + reply;
    }

    bool Routed(const char* expected) {
        return tunnel.Route() == std::string_view(expected);
    }

    bool Receive() {
        if (staged >= 0 || installed) return false;
        const int copy = ControlSocket::RequestDescriptor(root, id + ":take", id + ":tun");
        if (copy < 0) return false;
        staged = tunnel.Duplicate(copy);
        close(copy);
        return staged >= 3;
    }

    bool CheckProtection() {
        if (!installed || !Routed("tunnel")) return false;
        const int fd = tunnel.OpenSocket();
        return fd >= 3 && Exchange(":protect", ":protected", fd) && tunnel.CheckProtection() && Routed("tunnel");
    }

    bool CheckTraffic() {
        if (!installed || !Routed("tunnel")) return false;
        const int before = granted;
        armed = true;
        const auto failure = proxy.Check(tunnel.Interface());
        armed = false;
        return !failure && granted == before + 1 && Routed("tunnel");
    }
};

using Handle = std::shared_ptr<Run>;
std::mutex serial;
Handle active;

bool Protect(void* context, int32_t fd) noexcept try {
    auto& run = **static_cast<Handle*>(context);
    if (!run.armed.exchange(false) || fd < 3 || !ProxyProbe::BindLoopback(fd) ||
        !run.Exchange(":protect", ":protected", fd)) return false;
    ++run.granted;
    return true;
} catch (...) {
    return false;
}

void Release(void* context) {
    delete static_cast<Handle*>(context);
}
}  // namespace

extern "C" __attribute__((visibility("default"))) int vpn_call(const char* path, const char* id,
                                                               const char* operation) noexcept try {
    if (!path || !id || !operation || !*path || std::string_view(id).size() != 36) return -1;
    const std::string_view op(operation);
    std::lock_guard lock(serial);
    if (op == "prepare") {
        if (active) return -1;
        auto run = std::make_shared<Run>(path, id);
        if (!run->Routed("original")) return -1;
        const int port = run->proxy.Prepare();
        if (port > 0) active = std::move(run);
        return port;
    }
    if (!active || active->id != id || active->root != path) return -1;
    auto& run = *active;
    if (op == "ready") return run.Exchange(":ready", ":ready");
    if (op == "alive") return run.Exchange(":alive", ":alive");
    if (op == "open") return run.Exchange(":open", ":opening");
    if (op == "issued") return run.Exchange(":issued", ":issued");
    if (op == "take") return run.Receive();
    if (op == "route") return run.Routed("tunnel");
    if (op == "protect") return run.CheckProtection();
    if (op == "traffic") return run.CheckTraffic();
    if (op == "drop") return run.Exchange(":drop", ":draining");
    if (op == "closed") return ControlSocket::ReadResult(path) == run.id + ":closed" && run.Routed("original");
    if (op == "reset" && !run.installed) {
        active.reset();
        return 1;
    }
    return -1;
} catch (...) {
    return -1;
}

extern "C" __attribute__((visibility("default"))) uint64_t vpn_host(const char* id, Installer install,
                                                                    Adopter adopt) noexcept try {
    std::unique_lock lock(serial, std::try_to_lock);
    if (!lock || !install || !active || !id || active->id != id) return 0;
    if (!adopt) {
        active->armed = false;
        if (active->installed && install(nullptr) != 0) return 0;
        active->installed = false;
        return 1;
    }
    if (active->installed || active->staged < 3) return 0;
    const ConcordOhosHost host{new Handle(active), Protect, Release};
    if (install(&host) != 0) return 0;
    active->installed = true;
    return adopt(std::exchange(active->staged, -1));
} catch (...) {
    return 0;
}
