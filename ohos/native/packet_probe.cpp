#include "packet_probe.h"

#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <cstddef>

extern "C" uint64_t concord_adopt_fd(int32_t fd);

namespace {
using Packet = std::array<uint8_t, 36>;
constexpr size_t kIp = 20;

constexpr uint16_t Checksum(const Packet& bytes, size_t first, size_t end) {
    uint32_t sum = 0;
    for (size_t i = first; i < end; i += 2) {
        sum += (bytes[i] << 8) | bytes[i + 1];
    }
    while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
    return static_cast<uint16_t>(~sum);
}

constexpr Packet Echo(bool reply) {
    Packet packet{
        0x45, 0, 0, 36, 0, 0, 0x40, 0, 64, 1, 0, 0, 192, 0, 2, 2, 192, 0, 2, 1,
        8, 0, 0, 0, 0x46, 0x43, 0, 1, 'F', 'l', 'C', 'l', 'a', 's', 'h', '!'
    };
    if (reply) {
        packet[15] = 1;
        packet[19] = 2;
        packet[kIp] = 0;
    }
    const auto ip = Checksum(packet, 0, kIp);
    packet[10] = ip >> 8;
    packet[11] = ip & 0xff;
    const auto icmp = Checksum(packet, kIp, packet.size());
    packet[kIp + 2] = icmp >> 8;
    packet[kIp + 3] = icmp & 0xff;
    return packet;
}
}  // namespace

PacketProbe::~PacketProbe() {
    if (peer_ >= 0) close(peer_);
}

uint64_t PacketProbe::Prepare() {
    if (peer_ >= 0) return 0;
    int fds[2];
    if (socketpair(AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0, fds) != 0) return 0;
    peer_ = fds[0];
    // Concord consumes the other end even when adoption fails.
    return concord_adopt_fd(fds[1]);
}

bool PacketProbe::Check() {
    constexpr auto request = Echo(false);
    constexpr auto expected = Echo(true);
    if (peer_ < 0 || send(peer_, request.data(), request.size(), 0) != static_cast<ssize_t>(request.size())) {
        return false;
    }
    pollfd poller{peer_, POLLIN, 0};
    if (poll(&poller, 1, 1500) != 1 || !(poller.revents & POLLIN)) return false;
    std::array<uint8_t, expected.size() + 1> bytes{};
    return recv(peer_, bytes.data(), bytes.size(), 0) == static_cast<ssize_t>(expected.size()) &&
           std::equal(expected.begin(), expected.end(), bytes.begin());
}
