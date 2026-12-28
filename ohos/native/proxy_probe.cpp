#include "proxy_probe.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <poll.h>
#include <sys/random.h>
#include <sys/socket.h>
#include <unistd.h>

#include <array>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <string_view>

namespace {
using Clock = std::chrono::steady_clock;
using Deadline = Clock::time_point;
constexpr int kFlags = SOCK_CLOEXEC | SOCK_NONBLOCK;
constexpr uint32_t kTunnel = 0xc0000201;

struct Socket {
    explicit Socket(int value) : fd(value) {}
    ~Socket() { if (fd >= 0) close(fd); }
    Socket(const Socket&) = delete;
    Socket& operator=(const Socket&) = delete;
    const int fd;
};

sockaddr_in Endpoint(uint32_t ip, uint16_t port) {
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(ip);
    address.sin_port = htons(port);
    return address;
}

bool Bind(int fd, uint32_t ip) {
    auto address = Endpoint(ip, 0);
    return bind(fd, reinterpret_cast<const sockaddr*>(&address), sizeof(address)) == 0;
}

const char* FindTunnel(char (&name)[IF_NAMESIZE]) {
    ifaddrs* list = nullptr;
    if (getifaddrs(&list) != 0) return "addresses";
    const char* result = "missing";
    for (const auto* item = list; item; item = item->ifa_next) {
        if (!item->ifa_addr || item->ifa_addr->sa_family != AF_INET) continue;
        const auto* address = reinterpret_cast<const sockaddr_in*>(item->ifa_addr);
        if (ntohl(address->sin_addr.s_addr) != kTunnel) continue;
        if (*name || !item->ifa_name || !*item->ifa_name || std::strlen(item->ifa_name) >= sizeof(name)) {
            result = "ambiguous";
            break;
        }
        constexpr unsigned required = IFF_UP | IFF_POINTOPOINT;
        if ((item->ifa_flags & required) != required || (item->ifa_flags & IFF_LOOPBACK)) {
            result = "flags";
            break;
        }
        std::memcpy(name, item->ifa_name, std::strlen(item->ifa_name) + 1);
        result = nullptr;
    }
    freeifaddrs(list);
    return result;
}

const char* BindTunnel(int fd, const char* name) {
    char discovered[IF_NAMESIZE]{};
    if (!*name) {
        if (const auto* error = FindTunnel(discovered)) return error;
        name = discovered;
    }
    if (setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, name, std::strlen(name) + 1) != 0) return "device";
    char bound[IF_NAMESIZE]{};
    socklen_t length = sizeof(bound);
    if (getsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, bound, &length) != 0 ||
        length != std::strlen(name) + 1 || std::memcmp(bound, name, length) != 0) return "readback";
    return Bind(fd, kTunnel) ? nullptr : "bind";
}

bool Ready(int fd, short events, Deadline deadline) {
    pollfd item{fd, events, 0};
    for (;;) {
        auto ms = std::chrono::ceil<std::chrono::milliseconds>(deadline - Clock::now()).count();
        if (ms <= 0) return false;
        const int n = poll(&item, 1, static_cast<int>(ms));
        if (n < 0 && errno == EINTR) continue;
        return n == 1 && (item.revents & events) != 0;
    }
}

bool Connect(int fd, Deadline deadline) {
    auto remote = Endpoint(kTunnel + 1, 18080);
    if (connect(fd, reinterpret_cast<const sockaddr*>(&remote), sizeof(remote)) != 0 && errno != EINPROGRESS) {
        return false;
    }
    int error = 0;
    socklen_t length = sizeof(error);
    return Ready(fd, POLLOUT, deadline) && getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) == 0 && error == 0;
}

bool Transfer(int fd, std::string_view bytes, bool sending, Deadline deadline) {
    std::array<char, 128> received;
    while (!bytes.empty()) {
        if (bytes.size() > received.size() || !Ready(fd, sending ? POLLOUT : POLLIN, deadline)) return false;
        const auto n = sending ? send(fd, bytes.data(), bytes.size(), MSG_NOSIGNAL)
                               : recv(fd, received.data(), bytes.size(), 0);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (n <= 0 || (!sending && std::memcmp(bytes.data(), received.data(), n) != 0)) return false;
        bytes.remove_prefix(n);
    }
    return true;
}

bool ReadHeader(int fd, Deadline deadline, std::string_view prefix) {
    std::array<char, 1024> data;
    size_t used = 0;
    while (used < data.size() && Ready(fd, POLLIN, deadline)) {
        const auto n = recv(fd, data.data() + used, data.size() - used, 0);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (n <= 0) return false;
        used += n;
        std::string_view head(data.data(), used);
        const auto end = head.find("\r\n\r\n");
        if (end != std::string_view::npos) {
            return end + 4 == used && head.substr(0, prefix.size()) == prefix;
        }
    }
    return false;
}

bool Handshake(int fd, Deadline deadline) {
    constexpr std::string_view prefix = "CONNECT 192.0.2.2:18080 HTTP/1.1\r\nHost: 192.0.2.2:18080\r\n";
    return ReadHeader(fd, deadline, prefix) &&
           Transfer(fd, "HTTP/1.1 200 Connection Established\r\n\r\n", true, deadline);
}
}  // namespace

ProxyProbe::~ProxyProbe() {
    if (listener_ >= 0) close(listener_);
}

int ProxyProbe::Prepare() {
    if (listener_ >= 0) return -1;
    listener_ = socket(AF_INET, SOCK_STREAM | kFlags, IPPROTO_TCP);
    sockaddr_in local{};
    socklen_t length = sizeof(local);
    if (listener_ < 0 || !Bind(listener_, INADDR_LOOPBACK) || listen(listener_, 1) != 0 ||
        getsockname(listener_, reinterpret_cast<sockaddr*>(&local), &length) != 0 ||
        length != sizeof(local) || local.sin_family != AF_INET || ntohl(local.sin_addr.s_addr) != INADDR_LOOPBACK) {
        return -1;
    }
    return ntohs(local.sin_port);
}

bool ProxyProbe::BindLoopback(int fd, uint16_t* port) {
    int kind = 0;
    socklen_t length = sizeof(kind);
    if (fd < 0 || getsockopt(fd, SOL_SOCKET, SO_TYPE, &kind, &length) != 0 || kind != SOCK_STREAM ||
        !Bind(fd, INADDR_LOOPBACK)) return false;
    if (!port) return true;
    sockaddr_in local{};
    length = sizeof(local);
    if (getsockname(fd, reinterpret_cast<sockaddr*>(&local), &length) != 0 || length != sizeof(local) ||
        local.sin_family != AF_INET || ntohl(local.sin_addr.s_addr) != INADDR_LOOPBACK || !local.sin_port) return false;
    *port = ntohs(local.sin_port);
    return true;
}

#if FLCLASH_SERVICE_LAB
bool ProxyProbe::CheckDelay(const std::atomic<uint16_t>& sourcePort) const noexcept {
    constexpr std::string_view request = "HEAD /generate_204 HTTP/1.1\r\nHost: 192.0.2.2:18080\r\n"
                                         "User-Agent: Go-http-client/1.1\r\n\r\n";
    const auto deadline = Clock::now() + std::chrono::seconds(2);
    if (listener_ < 0 || !Ready(listener_, POLLIN, deadline)) return false;
    sockaddr_in remote{};
    socklen_t length = sizeof(remote);
    const Socket server(accept4(listener_, reinterpret_cast<sockaddr*>(&remote), &length, kFlags));
    return server.fd >= 0 && length == sizeof(remote) && remote.sin_family == AF_INET &&
           ntohl(remote.sin_addr.s_addr) == INADDR_LOOPBACK && remote.sin_port && ntohs(remote.sin_port) == sourcePort &&
           Handshake(server.fd, deadline) && ReadHeader(server.fd, deadline, request) &&
           Transfer(server.fd, "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n", true, deadline);
}
#endif

int ProxyProbe::CopySocket(int fd) {
    if (!BindLoopback(fd)) return -1;
    return fcntl(fd, F_DUPFD_CLOEXEC, 3);
}

void ProxyProbe::ReleaseSocket(int fd) {
    close(fd);
}

const char* ProxyProbe::Check(const char* interfaceName, uint16_t* sourcePort) noexcept {
    const int listener = listener_;
    if (listener < 0 || !interfaceName) return "interface";
    const Socket client(socket(AF_INET, SOCK_STREAM | kFlags, IPPROTO_TCP));
    if (client.fd < 0) return "bind";
    if (const auto* error = BindTunnel(client.fd, interfaceName)) return error;
    std::array<char, 64> data;
    if (getrandom(data.data(), data.size(), GRND_NONBLOCK) != static_cast<ssize_t>(data.size())) return "random";
    const std::string_view outbound(data.data(), 32), inbound(data.data() + 32, 32);
    const auto deadline = Clock::now() + std::chrono::seconds(2);
    if (!Connect(client.fd, deadline)) return "connect";
    if (sourcePort) {
        sockaddr_in local{};
        socklen_t size = sizeof(local);
        if (getsockname(client.fd, reinterpret_cast<sockaddr*>(&local), &size) != 0 || size != sizeof(local) ||
            local.sin_family != AF_INET || ntohl(local.sin_addr.s_addr) != kTunnel || !local.sin_port) return "source";
        *sourcePort = ntohs(local.sin_port);
    }
    if (!Transfer(client.fd, outbound, true, deadline)) return "send";
    if (!Ready(listener, POLLIN, deadline)) return "accept";
    sockaddr_in remote{};
    socklen_t length = sizeof(remote);
    const Socket server(accept4(listener, reinterpret_cast<sockaddr*>(&remote), &length, kFlags));
    if (server.fd < 0 || length != sizeof(remote) || remote.sin_family != AF_INET ||
        ntohl(remote.sin_addr.s_addr) != INADDR_LOOPBACK || !Handshake(server.fd, deadline)) return "handshake";
    if (!Transfer(server.fd, outbound, false, deadline)) return "upload";
    if (!Transfer(server.fd, inbound, true, deadline) || !Transfer(client.fd, inbound, false, deadline)) return "download";
    return nullptr;
}
