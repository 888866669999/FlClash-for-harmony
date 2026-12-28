#include "control_socket.h"
#include "packet_probe.h"
#include "proxy_probe.h"

#include <napi/native_api.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <chrono>
#include <memory>
#include <string>

bool CheckDescriptors(const std::string& base);

namespace {
using Clock = std::chrono::steady_clock;

bool Serve(const std::string& root, const std::string& run) {
    if (mkdir(root.c_str(), 0700) != 0 && errno != EEXIST) return false;
    if (!CheckDescriptors(root)) return false;
    ControlSocket socket;
    if (!socket.Listen(root)) return false;
    ProxyProbe proxy;
    const int port = proxy.Prepare();
    if (port <= 0) return false;
    const auto deadline = Clock::now() + std::chrono::seconds(45);
    std::unique_ptr<PacketProbe> probe;
    int generation = 1;
    bool granted = false;
    bool served = false;
    while (Clock::now() < deadline) {
        int incoming;
        const auto request = socket.Read(&incoming);
        if (request.empty()) {
            usleep(5000);
            continue;
        }
        const auto id = run + ":" + std::to_string(generation);
        if (incoming >= 0) {
            uint16_t source = 0;
            const bool accept = probe && !granted && request == id + ":guard" &&
                                ProxyProbe::BindLoopback(incoming, &source);
            close(incoming);
            if (accept) {
                granted = true;
                if (!socket.Reply(id + ":bound")) return false;
                served = proxy.CheckDelay(std::atomic<uint16_t>{source});
            } else {
                socket.Reply("refused");
            }
        } else if (request == run + ":ready") {
            socket.Reply(std::to_string(port));
        } else if (!probe && request == id + ":take") {
            probe = std::make_unique<PacketProbe>();
            const int endpoint = probe->OpenEndpoint();
            if (endpoint < 0) return false;
            const bool sent = socket.ReplyDescriptor(id, endpoint);
            close(endpoint);
            if (!sent) return false;
        } else if (probe && request == id + ":echo") {
            socket.Reply(probe->Check() ? "ok" : "failure");
        } else if (probe && served && request == id + ":served") {
            socket.Reply("ok");
        } else if (probe && request == id + ":drop") {
            granted = false;
            served = false;
            probe.reset();
            ++generation;
            socket.Reply("ok");
        } else if (!probe && request == run + ":exit") {
            return socket.Reply("ok");
        } else {
            socket.Reply("refused");
        }
    }
    return false;
}

napi_value ServePeer(napi_env env, napi_callback_info info) try {
    size_t count = 1;
    napi_value argument;
    char input[192];
    size_t size = 0;
    if (napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr) == napi_ok && count == 1 &&
        napi_get_value_string_utf8(env, argument, input, sizeof(input), &size) == napi_ok && size < sizeof(input) - 1) {
        const std::string params(input, size);
        const auto split = params.find('|');
        if (split != std::string::npos && size - split == 37 && params.find('\0') == std::string::npos &&
            Serve(params.substr(0, split), params.substr(split + 1))) {
            napi_value done;
            napi_get_undefined(env, &done);
            return done;
        }
    }
    napi_throw_error(env, nullptr, "Tunnel peer failed");
    return nullptr;
} catch (...) {
    napi_throw_error(env, nullptr, "Tunnel peer unavailable");
    return nullptr;
}

napi_value Init(napi_env env, napi_value exports) {
    const napi_property_descriptor method{"serve", nullptr, ServePeer, nullptr, nullptr, nullptr, napi_default, nullptr};
    return napi_define_properties(env, exports, 1, &method) == napi_ok ? exports : nullptr;
}
}  // namespace

NAPI_MODULE(flclash_peer, Init)

extern "C" __attribute__((visibility("default"))) int peer_request(const char* path, const char* id,
                                                                  const char* action) noexcept try {
    if (!path || !id || !action) return -1;
    const std::string operation(action);
    const auto request = std::string(id) + ":" + action;
    if (operation == "take") {
        const int fd = ControlSocket::RequestDescriptor(path, request, id);
        if (fd < 0) return -1;
        int type = 0;
        socklen_t size = sizeof(type);
        sockaddr_storage peer{};
        socklen_t length = sizeof(peer);
        if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &size) != 0 || type != SOCK_DGRAM ||
            getpeername(fd, reinterpret_cast<sockaddr*>(&peer), &length) != 0 || peer.ss_family != AF_UNIX) {
            close(fd);
            return -1;
        }
        return fd;
    }
    if (operation == "absent") return ControlSocket::Absent(path) ? 1 : 0;
    const auto reply = ControlSocket::Exchange(path, request);
    if (reply == "refused") return -2;
    if (operation == "ready") {
        if (reply.empty() || reply.size() > 5 || reply.find_first_not_of("0123456789") != std::string::npos) return 0;
        const int port = std::stoi(reply);
        return port <= 65535 ? port : 0;
    }
    return reply == "ok" ? 1 : 0;
} catch (...) {
    return -1;
}
