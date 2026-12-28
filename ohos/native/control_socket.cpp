#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "control_socket.h"
#include "utf8.h"

#include <fcntl.h>
#include <poll.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include <array>
#include <cerrno>
#include <chrono>
#include <cstddef>
#include <cstring>
#include <utility>

namespace {
using Clock = std::chrono::steady_clock;
using Deadline = Clock::time_point;

constexpr char kSocketName[] = "control.sock";
constexpr char kLockName[] = "control.lock";
constexpr char kResultName[] = "control.result";
constexpr size_t kMaxData = 1024;
constexpr auto kExchangeTimeout = std::chrono::milliseconds(1500);
constexpr auto kRequestHold = std::chrono::milliseconds(1000);
constexpr int kBacklog = 4;
constexpr mode_t kModeMask = S_IRWXU | S_IRWXG | S_IRWXO;
constexpr mode_t kPrivateDirMask = S_IRWXG | S_IRWXO;
constexpr mode_t kPrivateMode = S_IRUSR | S_IWUSR;
constexpr size_t kSunPathSize = sizeof(sockaddr_un{}.sun_path);

class UniqueFd {
public:
    UniqueFd() = default;
    explicit UniqueFd(int fd) : fd_(fd) {}
    ~UniqueFd() { Reset(); }

    UniqueFd(const UniqueFd&) = delete;
    UniqueFd& operator=(const UniqueFd&) = delete;

    UniqueFd(UniqueFd&& other) noexcept : fd_(std::exchange(other.fd_, -1)) {}

    UniqueFd& operator=(UniqueFd&& other) noexcept {
        if (this != &other) {
            Reset();
            fd_ = std::exchange(other.fd_, -1);
        }
        return *this;
    }

    int Get() const { return fd_; }

    int Release() { return std::exchange(fd_, -1); }

    void Reset(int fd = -1) {
        if (fd_ >= 0) close(fd_);
        fd_ = fd;
    }

private:
    int fd_ = -1;
};

struct Paths {
    std::string socket;
    std::string lock;
    std::string result;
};

bool ValidDirectoryPath(const std::string& path) {
    if (path.empty() || path.front() != '/' || path.back() == '/' ||
        !ValidUtf8(reinterpret_cast<const uint8_t*>(path.data()), path.size())) return false;
    for (unsigned char c : path) {
        if (c < 0x20 || c == 0x7f) return false;
    }
    size_t start = 1;
    for (size_t index = 1; index <= path.size(); ++index) {
        if (index != path.size() && path[index] != '/') continue;
        const size_t length = index - start;
        if (length == 0) return false;
        if (length == 1 && path[start] == '.') return false;
        if (length == 2 && path[start] == '.' && path[start + 1] == '.') return false;
        start = index + 1;
    }
    return true;
}

bool BuildPaths(const std::string& filesDir, Paths& paths) {
    if (!ValidDirectoryPath(filesDir)) return false;
    std::string socket = filesDir + "/" + kSocketName;
    if (socket.size() + 1 > kSunPathSize) return false;
    paths.socket = std::move(socket);
    paths.lock = filesDir + "/" + kLockName;
    paths.result = filesDir + "/" + kResultName;
    return true;
}

bool IsPrivateDirectory(const std::string& path) {
    struct stat info{};
    return lstat(path.c_str(), &info) == 0 && S_ISDIR(info.st_mode) && info.st_uid == geteuid() &&
           (info.st_mode & kPrivateDirMask) == 0;
}

bool MakeAddress(const std::string& path, sockaddr_un& address, socklen_t& length) {
    if (path.empty() || path.size() + 1 > kSunPathSize) return false;
    address = {};
    address.sun_family = AF_UNIX;
    std::memcpy(address.sun_path, path.data(), path.size());
    address.sun_path[path.size()] = '\0';
    length = static_cast<socklen_t>(offsetof(sockaddr_un, sun_path) + path.size() + 1);
    return true;
}

bool SameUid(int fd) {
    struct ucred credentials{};
    socklen_t length = sizeof(credentials);
    return getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &credentials, &length) == 0 &&
           length == sizeof(credentials) && credentials.uid == geteuid();
}

bool ValidPayload(const char* data, size_t size) {
    if (size == 0 || size > kMaxData) return false;
    for (size_t index = 0; index < size; ++index) {
        const auto byte = static_cast<unsigned char>(data[index]);
        if (byte < 0x20 || byte > 0x7e) return false;
    }
    return true;
}

bool ValidPayload(const std::string& data) {
    return ValidPayload(data.data(), data.size());
}

void UnlinkIfSame(const std::string& path, dev_t device, ino_t inode, mode_t type) {
    struct stat info{};
    if (lstat(path.c_str(), &info) == 0 && (info.st_mode & S_IFMT) == type && info.st_dev == device &&
        info.st_ino == inode) {
        unlink(path.c_str());
    }
}

bool AcquireLock(const std::string& path, UniqueFd& result, dev_t& device, ino_t& inode) {
    UniqueFd fd(open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, kPrivateMode));
    if (fd.Get() < 0) return false;
    struct stat info{};
    if (fstat(fd.Get(), &info) != 0 || !S_ISREG(info.st_mode) || info.st_uid != geteuid()) return false;
    if (flock(fd.Get(), LOCK_EX | LOCK_NB) != 0 || fstat(fd.Get(), &info) != 0 || info.st_size != 0) return false;
    if (fchmod(fd.Get(), kPrivateMode) != 0) {
        UnlinkIfSame(path, info.st_dev, info.st_ino, S_IFREG);
        return false;
    }
    struct stat current{};
    if (lstat(path.c_str(), &current) != 0 || !S_ISREG(current.st_mode) || current.st_uid != geteuid() ||
        current.st_dev != info.st_dev || current.st_ino != info.st_ino ||
        (current.st_mode & kModeMask) != kPrivateMode) {
        return false;
    }
    device = info.st_dev;
    inode = info.st_ino;
    result = std::move(fd);
    return true;
}

bool ClearStaleEndpoint(const std::string& path, const sockaddr_un& address, socklen_t length) {
    struct stat info{};
    if (lstat(path.c_str(), &info) != 0) return errno == ENOENT;
    if (!S_ISSOCK(info.st_mode) || info.st_uid != geteuid()) return false;
    UniqueFd probe(::socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC | SOCK_NONBLOCK, 0));
    if (probe.Get() < 0) return false;
    int result;
    do {
        result = connect(probe.Get(), reinterpret_cast<const sockaddr*>(&address), length);
    } while (result != 0 && errno == EINTR);
    if (result == 0) return false;
    const int error = errno;
    if (error == ENOENT) return true;
    if (error == EINPROGRESS || error == EAGAIN || error == EWOULDBLOCK) return false;
    if (error != ECONNREFUSED) return false;
    struct stat current{};
    if (lstat(path.c_str(), &current) != 0) return errno == ENOENT;
    if (!S_ISSOCK(current.st_mode) || current.st_uid != geteuid() || current.st_dev != info.st_dev ||
        current.st_ino != info.st_ino) {
        return false;
    }
    if (unlink(path.c_str()) != 0) return errno == ENOENT;
    return true;
}

class OwnedLock {
public:
    OwnedLock(UniqueFd fd, const std::string& path, dev_t device, ino_t inode)
        : fd_(std::move(fd)), path_(&path), device_(device), inode_(inode) {}
    ~OwnedLock() {
        if (fd_.Get() >= 0) {
            UnlinkIfSame(*path_, device_, inode_, S_IFREG);
            fd_.Reset();
        }
    }

    OwnedLock(const OwnedLock&) = delete;
    OwnedLock& operator=(const OwnedLock&) = delete;

    int Release() { return fd_.Release(); }

private:
    UniqueFd fd_;
    const std::string* path_;
    dev_t device_;
    ino_t inode_;
};

class OwnedSocket {
public:
    OwnedSocket(UniqueFd fd, const std::string& path) : fd_(std::move(fd)), path_(&path) {}
    ~OwnedSocket() {
        if (fd_.Get() >= 0) {
            fd_.Reset();
            if (hasIdentity_) UnlinkIfSame(*path_, device_, inode_, S_IFSOCK);
        }
    }

    OwnedSocket(const OwnedSocket&) = delete;
    OwnedSocket& operator=(const OwnedSocket&) = delete;

    int Get() const { return fd_.Get(); }

    void SetIdentity(dev_t device, ino_t inode) {
        device_ = device;
        inode_ = inode;
        hasIdentity_ = true;
    }

    int Release() { return fd_.Release(); }

private:
    UniqueFd fd_;
    const std::string* path_;
    dev_t device_ = 0;
    ino_t inode_ = 0;
    bool hasIdentity_ = false;
};

bool WaitFor(int fd, short events, Deadline deadline) {
    for (;;) {
        const auto remaining = deadline - Clock::now();
        if (remaining <= Clock::duration::zero()) return false;
        const auto milliseconds = std::chrono::duration_cast<std::chrono::milliseconds>(remaining).count();
        if (milliseconds <= 0) return false;
        pollfd item{fd, events, 0};
        const int ready = poll(&item, 1, static_cast<int>(milliseconds));
        if (ready < 0 && errno == EINTR) continue;
        if (ready <= 0) return false;
        if ((item.revents & events) != 0) return true;
        if ((item.revents & (POLLERR | POLLHUP | POLLNVAL)) != 0) return false;
    }
}

bool ConnectEndpoint(int fd, const sockaddr_un& address, socklen_t length, Deadline deadline) {
    for (;;) {
        if (Clock::now() >= deadline) return false;
        const int result = connect(fd, reinterpret_cast<const sockaddr*>(&address), length);
        if (result == 0) return true;
        if (errno == EINTR) continue;
        if (errno != EINPROGRESS) return false;
        if (!WaitFor(fd, POLLOUT, deadline)) return false;
        int error = 0;
        socklen_t errorLength = sizeof(error);
        return getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &errorLength) == 0 &&
               errorLength == sizeof(error) && error == 0;
    }
}

ssize_t SendMessage(int socket, const std::string& data, int descriptor) {
    if (descriptor < 0) return send(socket, data.data(), data.size(), MSG_NOSIGNAL);
    iovec body{const_cast<char*>(data.data()), data.size()};
    msghdr message{};
    message.msg_iov = &body;
    message.msg_iovlen = 1;
    alignas(cmsghdr) unsigned char control[CMSG_SPACE(sizeof(int))]{};
    message.msg_control = control;
    message.msg_controllen = sizeof(control);
    auto* header = CMSG_FIRSTHDR(&message);
    header->cmsg_level = SOL_SOCKET;
    header->cmsg_type = SCM_RIGHTS;
    header->cmsg_len = CMSG_LEN(sizeof(int));
    std::memcpy(CMSG_DATA(header), &descriptor, sizeof(descriptor));
    return sendmsg(socket, &message, MSG_NOSIGNAL);
}

ssize_t ReceiveMessage(int socket, char* data, size_t size, UniqueFd& descriptor) {
    iovec body{data, size};
    alignas(cmsghdr) unsigned char control[CMSG_SPACE(sizeof(int))]{};
    msghdr message{};
    message.msg_iov = &body;
    message.msg_iovlen = 1;
    message.msg_control = control;
    message.msg_controllen = sizeof(control);
    const auto received = recvmsg(socket, &message, MSG_CMSG_CLOEXEC);
    if (received < 0) return received;
    static_assert(sizeof(control) < 2 * CMSG_LEN(0));
    const auto* header = CMSG_FIRSTHDR(&message);
    if (header) {
        if (header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS ||
            header->cmsg_len < CMSG_LEN(sizeof(int)) || header->cmsg_len > sizeof(control)) return 0;
        // Alignment padding can hold a second descriptor, but not a second header.
        const size_t bytes = header->cmsg_len - CMSG_LEN(0);
        for (size_t i = 0; i + sizeof(int) <= bytes; i += sizeof(int)) {
            int fd;
            std::memcpy(&fd, CMSG_DATA(header) + i, sizeof(fd));
            descriptor.Reset(fd);
        }
        if (bytes != sizeof(int) || descriptor.Get() < 3 || fcntl(descriptor.Get(), F_GETFD) != FD_CLOEXEC) return 0;
    }
    return (message.msg_flags & (MSG_TRUNC | MSG_CTRUNC)) ? 0 : received;
}

bool SendPacket(int fd, const std::string& data, Deadline deadline, int descriptor) {
    for (;;) {
        if (Clock::now() >= deadline) return false;
        const ssize_t sent = SendMessage(fd, data, descriptor);
        if (sent == static_cast<ssize_t>(data.size())) return true;
        if (sent >= 0) return false;
        if (errno == EINTR) continue;
        if (errno != EAGAIN && errno != EWOULDBLOCK) return false;
        if (!WaitFor(fd, POLLOUT, deadline)) return false;
    }
}

bool ReceivePacket(int fd, std::string& reply, Deadline deadline) {
    std::array<char, kMaxData + 1> buffer{};
    for (;;) {
        if (Clock::now() >= deadline) return false;
        UniqueFd unexpected;
        const ssize_t received = ReceiveMessage(fd, buffer.data(), buffer.size(), unexpected);
        if (unexpected.Get() >= 0) return false;
        if (received > 0) {
            const auto size = static_cast<size_t>(received);
            if (size > kMaxData || !ValidPayload(buffer.data(), size)) return false;
            reply.assign(buffer.data(), size);
            return true;
        }
        if (received == 0) return false;
        if (errno == EINTR) continue;
        if (errno != EAGAIN && errno != EWOULDBLOCK) return false;
        if (!WaitFor(fd, POLLIN, deadline)) return false;
    }
}

bool LockIsHeld(const std::string& path, bool& held) {
    held = false;
    struct stat info{};
    if (lstat(path.c_str(), &info) != 0) return errno == ENOENT;
    if (!S_ISREG(info.st_mode) || info.st_uid != geteuid() || (info.st_mode & kModeMask) != kPrivateMode) {
        return false;
    }
    UniqueFd fd(open(path.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK));
    if (fd.Get() < 0) return errno == ENOENT;
    struct stat opened{};
    if (fstat(fd.Get(), &opened) != 0 || !S_ISREG(opened.st_mode) || opened.st_uid != geteuid() ||
        opened.st_dev != info.st_dev || opened.st_ino != info.st_ino ||
        (opened.st_mode & kModeMask) != kPrivateMode) {
        return false;
    }
    if (flock(fd.Get(), LOCK_EX | LOCK_NB) == 0) {
        struct stat current{};
        if (lstat(path.c_str(), &current) != 0) return errno == ENOENT;
        return S_ISREG(current.st_mode) && current.st_uid == geteuid() &&
               current.st_size == 0 && current.st_dev == opened.st_dev && current.st_ino == opened.st_ino &&
               (current.st_mode & kModeMask) == kPrivateMode;
    }
    if (errno == EWOULDBLOCK || errno == EAGAIN) {
        held = true;
        return true;
    }
    return false;
}
}  // namespace

ControlSocket::ControlSocket() = default;

ControlSocket::~ControlSocket() {
    Close();
}

void ControlSocket::DropPeer() {
    if (peer_ >= 0) {
        const int peer = std::exchange(peer_, -1);
        close(peer);
    }
    awaitingReply_ = false;
    peerDeadline_ = {};
}

bool ControlSocket::Listen(const std::string& filesDir) {
    Close();

    Paths paths;
    if (!BuildPaths(filesDir, paths) || !IsPrivateDirectory(filesDir)) return false;

    UniqueFd lock;
    dev_t lockDevice = 0;
    ino_t lockInode = 0;
    if (!AcquireLock(paths.lock, lock, lockDevice, lockInode)) return false;
    OwnedLock ownedLock(std::move(lock), paths.lock, lockDevice, lockInode);

    sockaddr_un address{};
    socklen_t addressLength = 0;
    if (!MakeAddress(paths.socket, address, addressLength) ||
        !ClearStaleEndpoint(paths.socket, address, addressLength)) {
        return false;
    }

    UniqueFd listener(::socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC | SOCK_NONBLOCK, 0));
    if (listener.Get() < 0) return false;
    if (bind(listener.Get(), reinterpret_cast<const sockaddr*>(&address), addressLength) != 0) return false;

    OwnedSocket ownedSocket(std::move(listener), paths.socket);
    struct stat info{};
    if (lstat(paths.socket.c_str(), &info) != 0 || !S_ISSOCK(info.st_mode) || info.st_uid != geteuid()) {
        return false;
    }
    ownedSocket.SetIdentity(info.st_dev, info.st_ino);
    if (chmod(paths.socket.c_str(), kPrivateMode) != 0) return false;

    struct stat current{};
    if (lstat(paths.socket.c_str(), &current) != 0 || !S_ISSOCK(current.st_mode) ||
        current.st_uid != geteuid() || current.st_dev != info.st_dev || current.st_ino != info.st_ino ||
        (current.st_mode & kModeMask) != kPrivateMode) {
        return false;
    }
    if (listen(ownedSocket.Get(), kBacklog) != 0) return false;

    if (unlink(paths.result.c_str()) != 0 && errno != ENOENT) return false;
    socketPath_ = paths.socket;
    lockPath_ = paths.lock;
    resultPath_ = paths.result;
    socketDev_ = current.st_dev;
    socketIno_ = current.st_ino;
    lockDev_ = lockDevice;
    lockIno_ = lockInode;
    hasSocketIdentity_ = true;
    hasLockIdentity_ = true;
    listener_ = ownedSocket.Release();
    lock_ = ownedLock.Release();
    return true;
}

std::string ControlSocket::Read(int* descriptor) {
    if (descriptor) *descriptor = -1;
    if (listener_ < 0) return {};

    if (peer_ >= 0 && awaitingReply_) DropPeer();

    if (peer_ < 0) {
        UniqueFd accepted(accept4(listener_, nullptr, nullptr, SOCK_CLOEXEC | SOCK_NONBLOCK));
        if (accepted.Get() < 0 || !SameUid(accepted.Get())) return {};
        peer_ = accepted.Release();
        peerDeadline_ = Clock::now() + kRequestHold;
        awaitingReply_ = false;
    }

    if (Clock::now() >= peerDeadline_) {
        DropPeer();
        return {};
    }

    std::array<char, kMaxData + 1> buffer{};
    UniqueFd incoming;
    ssize_t received;
    do {
        received = ReceiveMessage(peer_, buffer.data(), buffer.size(), incoming);
    } while (received < 0 && errno == EINTR && Clock::now() < peerDeadline_);

    if (received < 0) {
        if (errno == EAGAIN || errno == EWOULDBLOCK) {
            if (Clock::now() >= peerDeadline_) DropPeer();
            return {};
        }
        DropPeer();
        return {};
    }
    if (received <= 0) {
        DropPeer();
        return {};
    }

    const auto size = static_cast<size_t>(received);
    if ((!descriptor && incoming.Get() >= 0) || size > kMaxData || !ValidPayload(buffer.data(), size)) {
        DropPeer();
        return {};
    }
    std::string data(buffer.data(), size);
    if (descriptor) *descriptor = incoming.Release();
    awaitingReply_ = true;
    return data;
}

bool ControlSocket::ReplyDescriptor(const std::string& data, int descriptor) {
    if (peer_ < 0 || !awaitingReply_) return false;
    if (!ValidPayload(data) || Clock::now() >= peerDeadline_) {
        DropPeer();
        return false;
    }

    ssize_t sent;
    do {
        sent = SendMessage(peer_, data, descriptor);
    } while (sent < 0 && errno == EINTR && Clock::now() < peerDeadline_);
    const bool sentAll = sent == static_cast<ssize_t>(data.size());
    DropPeer();
    return sentAll;
}

bool ControlSocket::MarkPending() {
    return lock_ >= 0 && pwrite(lock_, "1", 1, 0) == 1 && fsync(lock_) == 0;
}

bool ControlSocket::ConfirmCleanup(const std::string& result) {
    if (lock_ < 0 || !ValidPayload(result)) return false;
    UniqueFd fd(open(resultPath_.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, kPrivateMode));
    if (fd.Get() < 0 || write(fd.Get(), result.data(), result.size()) != static_cast<ssize_t>(result.size()) ||
        fsync(fd.Get()) != 0) return false;
    return ftruncate(lock_, 0) == 0;
}

std::string ControlSocket::ReadResult(const std::string& filesDir) {
    Paths paths;
    if (!BuildPaths(filesDir, paths) || !Absent(filesDir)) return {};
    UniqueFd fd(open(paths.result.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK));
    struct stat info{};
    if (fd.Get() < 0 || fstat(fd.Get(), &info) != 0 || !S_ISREG(info.st_mode) || info.st_uid != geteuid() ||
        (info.st_mode & kModeMask) != kPrivateMode || info.st_nlink != 1 || info.st_size <= 0 ||
        info.st_size > static_cast<off_t>(kMaxData)) return {};
    std::string result(static_cast<size_t>(info.st_size), '\0');
    if (read(fd.Get(), result.data(), result.size()) != info.st_size || !ValidPayload(result) || !Absent(filesDir)) {
        return {};
    }
    return result;
}

void ControlSocket::Close() {
    DropPeer();
    if (listener_ >= 0) {
        const int listener = std::exchange(listener_, -1);
        close(listener);
    }
    if (hasSocketIdentity_) {
        UnlinkIfSame(socketPath_, socketDev_, socketIno_, S_IFSOCK);
        hasSocketIdentity_ = false;
    }
    if (hasLockIdentity_) {
        // An unconfirmed owner leaves a nonempty lock even when its process exits.
        struct stat info{};
        if (fstat(lock_, &info) == 0 && info.st_size == 0) {
            UnlinkIfSame(lockPath_, lockDev_, lockIno_, S_IFREG);
        }
        hasLockIdentity_ = false;
    }
    if (lock_ >= 0) {
        const int lock = std::exchange(lock_, -1);
        close(lock);
    }
    socketPath_.clear();
    lockPath_.clear();
    resultPath_.clear();
    socketDev_ = 0;
    socketIno_ = 0;
    lockDev_ = 0;
    lockIno_ = 0;
}

namespace {
UniqueFd Request(const std::string& filesDir, const std::string& data, Deadline deadline, int descriptor = -1) {
    Paths paths;
    if (!ValidPayload(data) || !BuildPaths(filesDir, paths) || !IsPrivateDirectory(filesDir)) return {};

    struct stat info{};
    if (lstat(paths.socket.c_str(), &info) != 0 || !S_ISSOCK(info.st_mode) || info.st_uid != geteuid() ||
        (info.st_mode & kModeMask) != kPrivateMode) {
        return {};
    }

    sockaddr_un address{};
    socklen_t addressLength = 0;
    if (!MakeAddress(paths.socket, address, addressLength)) return {};

    UniqueFd client(::socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC | SOCK_NONBLOCK, 0));
    if (client.Get() < 0) return {};
    if (!ConnectEndpoint(client.Get(), address, addressLength, deadline) || !SameUid(client.Get())) return {};
    if (!SendPacket(client.Get(), data, deadline, descriptor)) return {};
    return client;
}
}  // namespace

std::string ControlSocket::Exchange(const std::string& filesDir, const std::string& data, int descriptor) {
    const auto deadline = Clock::now() + kExchangeTimeout;
    auto client = Request(filesDir, data, deadline, descriptor);
    if (client.Get() < 0) return {};
    std::string reply;
    if (!ReceivePacket(client.Get(), reply, deadline)) return {};
    return reply;
}

int ControlSocket::RequestDescriptor(const std::string& filesDir, const std::string& data,
                                     const std::string& expected) {
    const auto deadline = Clock::now() + kExchangeTimeout;
    if (!ValidPayload(expected)) return -1;
    auto client = Request(filesDir, data, deadline);
    if (client.Get() < 0 || !WaitFor(client.Get(), POLLIN, deadline)) return -1;
    std::array<char, kMaxData> buffer{};
    UniqueFd descriptor;
    ssize_t received;
    do {
        received = ReceiveMessage(client.Get(), buffer.data(), buffer.size(), descriptor);
    } while (received < 0 && errno == EINTR && Clock::now() < deadline);
    if (descriptor.Get() < 0 || received != static_cast<ssize_t>(expected.size()) ||
        std::memcmp(buffer.data(), expected.data(), expected.size()) != 0) return -1;
    return descriptor.Release();
}

bool ControlSocket::Absent(const std::string& filesDir) {
    Paths paths;
    if (!BuildPaths(filesDir, paths) || !IsPrivateDirectory(filesDir)) return false;
    struct stat info{};
    if (lstat(paths.socket.c_str(), &info) == 0) return false;
    if (errno != ENOENT) return false;
    bool held = false;
    return LockIsHeld(paths.lock, held) && !held;
}