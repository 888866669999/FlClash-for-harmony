#include "network_socket.h"

#include <fcntl.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

int CopyNetworkSocket(int fd) {
    if (fd < 3) return -1;
    const int copy = fcntl(fd, F_DUPFD_CLOEXEC, 3);
    if (copy < 0) return -1;
    int type, protocol;
    socklen_t size = sizeof(type);
    sockaddr_storage local{};
    socklen_t length = sizeof(local);
    if (getsockopt(copy, SOL_SOCKET, SO_TYPE, &type, &size) == 0 && size == sizeof(type) &&
        getsockopt(copy, SOL_SOCKET, SO_PROTOCOL, &protocol, &size) == 0 && size == sizeof(protocol) &&
        ((type == SOCK_STREAM && protocol == IPPROTO_TCP) || (type == SOCK_DGRAM && protocol == IPPROTO_UDP)) &&
        getsockname(copy, reinterpret_cast<sockaddr*>(&local), &length) == 0 &&
        ((local.ss_family == AF_INET && length == sizeof(sockaddr_in)) ||
         (local.ss_family == AF_INET6 && length == sizeof(sockaddr_in6)))) return copy;
    close(copy);
    return -1;
}

void ReleaseNetworkSocket(int fd) {
    close(fd);
}
