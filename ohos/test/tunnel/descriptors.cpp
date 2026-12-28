#include "control_socket.h"

#include <fcntl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include <chrono>
#include <cstring>
#include <string>
#include <thread>

namespace {
template <typename Check>
bool WithEndpoint(Check check) {
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0, pair) != 0) return false;
    const bool ok = check(pair[0], pair[1]);
    close(pair[0]);
    // EOF proves that no copy of this endpoint survived, even on a rejected transfer.
    char byte;
    const bool released = recv(pair[1], &byte, 1, MSG_DONTWAIT) == 0;
    close(pair[1]);
    return ok && released;
}

bool SendExtra(int client, int fd, size_t count, size_t size) {
    std::string data(size, 'x');
    iovec body{data.data(), data.size()};
    alignas(cmsghdr) unsigned char control[CMSG_SPACE(sizeof(int) * 3)]{};
    msghdr message{};
    message.msg_iov = &body;
    message.msg_iovlen = 1;
    message.msg_control = control;
    message.msg_controllen = CMSG_SPACE(sizeof(int) * count);
    auto* header = CMSG_FIRSTHDR(&message);
    header->cmsg_level = SOL_SOCKET;
    header->cmsg_type = SCM_RIGHTS;
    header->cmsg_len = CMSG_LEN(sizeof(int) * count);
    for (size_t i = 0; i < count; ++i) std::memcpy(CMSG_DATA(header) + i * sizeof(int), &fd, sizeof(fd));
    return sendmsg(client, &message, MSG_NOSIGNAL) == static_cast<ssize_t>(size);
}

bool Reject(ControlSocket& server, const std::string& dir, size_t count, size_t size, bool textOnly = false) {
    sockaddr_un address{};
    address.sun_family = AF_UNIX;
    const auto path = dir + "/control.sock";
    if (path.size() >= sizeof(address.sun_path)) return false;
    std::memcpy(address.sun_path, path.c_str(), path.size() + 1);
    return WithEndpoint([&](int fd, int) {
        const int client = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
        if (client < 0) return false;
        int incoming = -1;
        char byte;
        const bool ok = connect(client, reinterpret_cast<sockaddr*>(&address), sizeof(address)) == 0 &&
                        SendExtra(client, fd, count, size) && server.Read(textOnly ? nullptr : &incoming).empty() &&
                        incoming == -1 && recv(client, &byte, 1, MSG_DONTWAIT) == 0;
        if (incoming >= 0) close(incoming);
        close(client);
        return ok;
    });
}

enum class Response { Valid, Missing, Stale, TextOnly };

bool Transfer(ControlSocket& server, const std::string& dir, Response response) {
    return WithEndpoint([&](int fd, int other) {
        bool sent = false;
        std::thread sender([&] {
            using Clock = std::chrono::steady_clock;
            const auto until = Clock::now() + std::chrono::seconds(1);
            while (Clock::now() < until) {
                if (server.Read() == "take") {
                    sent = server.ReplyDescriptor(response == Response::Stale ? "old" : "now",
                                                  response == Response::Missing ? -1 : fd);
                    return;
                }
                usleep(1000);
            }
        });
        const bool text = response == Response::TextOnly;
        const int copy = text ? -1 : ControlSocket::RequestDescriptor(dir, "take", "now");
        const bool rejected = !text || ControlSocket::Exchange(dir, "take").empty();
        sender.join();
        if (copy < 0) return sent && rejected && response != Response::Valid;
        char byte;
        const bool ok = sent && response == Response::Valid && copy != fd && fcntl(copy, F_GETFD) == FD_CLOEXEC &&
                        send(copy, "a", 1, MSG_NOSIGNAL) == 1 && recv(other, &byte, 1, 0) == 1 && byte == 'a' &&
                        send(other, "b", 1, MSG_NOSIGNAL) == 1 && recv(copy, &byte, 1, 0) == 1 && byte == 'b';
        close(copy);
        return ok;
    });
}
}  // namespace

bool CheckDescriptors(const std::string& base) {
    const auto dir = base + "/check";
    if (mkdir(dir.c_str(), 0700) != 0 && errno != EEXIST) return false;
    ControlSocket server;
    const bool ok = server.Listen(dir) && Reject(server, dir, 1, 4, true) && Reject(server, dir, 2, 4) &&
                    Reject(server, dir, 3, 4) && Reject(server, dir, 1, 1026) &&
                    Transfer(server, dir, Response::Missing) && Transfer(server, dir, Response::Stale) &&
                    Transfer(server, dir, Response::TextOnly) && Transfer(server, dir, Response::Valid);
    server.Close();
    return rmdir(dir.c_str()) == 0 && ok;
}
