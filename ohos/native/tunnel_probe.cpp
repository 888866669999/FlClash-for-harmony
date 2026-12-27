#include "tunnel_probe.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <linux/if_tun.h>
#include <net/if.h>
#include <netinet/in.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cstring>

extern "C" uint64_t concord_adopt_fd(int32_t fd);

namespace {
constexpr uint32_t kTunnel = 0xc0000201;  // 192.0.2.1

int Datagram() {
    return socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
}

uint32_t Source(int fd) {
    sockaddr_in target{};
    target.sin_family = AF_INET;
    target.sin_addr.s_addr = htonl(kTunnel + 1);
    target.sin_port = htons(9);
    if (connect(fd, reinterpret_cast<const sockaddr*>(&target), sizeof(target)) != 0) return 0;
    sockaddr_in local{};
    socklen_t len = sizeof(local);
    if (getsockname(fd, reinterpret_cast<sockaddr*>(&local), &len) != 0 ||
        len != sizeof(local) || local.sin_family != AF_INET) return 0;
    return ntohl(local.sin_addr.s_addr);
}
}  // namespace

TunnelProbe::~TunnelProbe() {
    if (socket_ >= 0) close(socket_);
}

uint64_t TunnelProbe::Adopt(int fd) {
    if (!original_ || adopted_) return 0;
    // VpnConnection owns the original; Concord consumes the duplicate on both success and failure.
    const int copy = fcntl(fd, F_DUPFD_CLOEXEC, 3);
    if (copy < 0) return 0;
    ifreq request{};
    static_assert(sizeof(request.ifr_name) == sizeof(interface_));
    if (ioctl(copy, TUNGETIFF, &request) == 0 && (request.ifr_flags & IFF_TUN) &&
        std::memchr(request.ifr_name, 0, sizeof(interface_))) {
        std::memcpy(interface_, request.ifr_name, sizeof(interface_));
    }
    adopted_ = true;
    return concord_adopt_fd(copy);
}

const char* TunnelProbe::Route() {
    const int fd = Datagram();
    if (fd < 0) return "unknown";
    const auto source = Source(fd);
    close(fd);
    if (!source || (source >> 24) == 127) return "unknown";
    if (source == kTunnel) return "tunnel";
    if (!original_ && (source >> 8) != (kTunnel >> 8)) original_ = source;
    return source == original_ ? "original" : "unknown";
}

int TunnelProbe::OpenSocket() {
    if (!adopted_ || socket_ >= 0) return -1;
    socket_ = Datagram();
    return socket_;
}

bool TunnelProbe::CheckProtection() {
    return UsesOriginalRoute(socket_);
}

bool TunnelProbe::UsesOriginalRoute(int fd) const {
    return fd > 0 && original_ && Source(fd) == original_;
}
