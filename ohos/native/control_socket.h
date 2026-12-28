#pragma once

#include <sys/types.h>

#include <chrono>
#include <string>

class ControlSocket {
public:
    ControlSocket();
    ~ControlSocket();

    bool Listen(const std::string& filesDir);
    std::string Read(int* descriptor = nullptr);
    bool Reply(const std::string& data) { return ReplyDescriptor(data, -1); }
    bool ReplyDescriptor(const std::string& data, int descriptor);
    bool MarkPending();
    bool ConfirmCleanup(const std::string& result);
    void Close();

    static std::string Exchange(const std::string& filesDir, const std::string& data, int descriptor = -1);
    static int RequestDescriptor(const std::string& filesDir, const std::string& data, const std::string& expected);
    static std::string ReadResult(const std::string& filesDir);
    static bool Absent(const std::string& filesDir);

private:
    using Clock = std::chrono::steady_clock;

    ControlSocket(const ControlSocket&) = delete;
    ControlSocket& operator=(const ControlSocket&) = delete;

    void DropPeer();

    int listener_ = -1;
    int lock_ = -1;
    int peer_ = -1;
    bool awaitingReply_ = false;
    bool hasSocketIdentity_ = false;
    bool hasLockIdentity_ = false;
    dev_t socketDev_ = 0;
    ino_t socketIno_ = 0;
    dev_t lockDev_ = 0;
    ino_t lockIno_ = 0;
    Clock::time_point peerDeadline_{};
    std::string socketPath_;
    std::string lockPath_;
    std::string resultPath_;
};