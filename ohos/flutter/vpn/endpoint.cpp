#include "control_socket.h"
#include "network_socket.h"

#include <napi/native_api.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <cstdint>
#include <string>
#include <utility>

namespace {
ControlSocket channel;
int received = -1;
bool listening = false;
bool outstanding = false;

void ReleaseRequest() {
    if (received >= 0) ReleaseNetworkSocket(std::exchange(received, -1));
    outstanding = false;
}

napi_value Fail(napi_env env) {
    napi_throw_error(env, nullptr, "VPN endpoint unavailable");
    return nullptr;
}

napi_value Result(napi_env env, bool ok) {
    napi_value value;
    return napi_get_boolean(env, ok, &value) == napi_ok ? value : Fail(env);
}

bool Text(napi_env env, napi_value value, std::string& text) {
    size_t length;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length > 128) return false;
    text.resize(length);
    size_t copied;
    return napi_get_value_string_utf8(env, value, text.data(), length + 1, &copied) == napi_ok &&
           copied == length && text.find('\0') == std::string::npos;
}

napi_value Listen(napi_env env, napi_callback_info info) try {
    napi_value value;
    size_t count = 1;
    std::string path;
    if (listening || napi_get_cb_info(env, info, &count, &value, nullptr, nullptr) != napi_ok || count != 1 ||
        !Text(env, value, path) || path.size() < 6 || path.compare(path.size() - 6, 6, "/files") != 0 ||
        path[0] != '/' || path.find("/../") != std::string::npos) return Result(env, false);
    path += "/vpn";
    if (mkdir(path.c_str(), 0700) != 0 && errno != EEXIST) return Result(env, false);
    listening = channel.Listen(path);
    return Result(env, listening);
} catch (...) {
    return Fail(env);
}

napi_value Read(napi_env env, napi_callback_info) try {
    if (!listening || outstanding) return Fail(env);
    int fd = -1;
    const auto text = channel.Read(&fd);
    napi_value value, payload, socket;
    if (text.empty()) return napi_get_undefined(env, &value) == napi_ok ? value : Fail(env);
    outstanding = true;
    if (fd >= 0) {
        received = CopyNetworkSocket(fd);
        close(fd);
        if (received < 0) return Fail(env);
    }
    if (napi_create_object(env, &value) != napi_ok ||
        napi_create_string_utf8(env, text.data(), text.size(), &payload) != napi_ok ||
        napi_create_int32(env, received, &socket) != napi_ok ||
        napi_set_named_property(env, value, "text", payload) != napi_ok ||
        napi_set_named_property(env, value, "socket", socket) != napi_ok) return Fail(env);
    return value;
} catch (...) {
    return Fail(env);
}

napi_value Reply(napi_env env, napi_callback_info info) try {
    size_t count = 2;
    napi_value args[2];
    std::string text;
    double fd;
    if (!outstanding || napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 2 ||
        !Text(env, args[0], text) || napi_get_value_double(env, args[1], &fd) != napi_ok ||
        !(fd == -1 || (fd >= 3 && fd <= INT32_MAX && static_cast<int>(fd) == fd && received == -1))) return Fail(env);
    ReleaseRequest();
    return Result(env, channel.ReplyDescriptor(text, static_cast<int>(fd)));
} catch (...) {
    return Fail(env);
}

napi_value Pending(napi_env env, napi_callback_info) {
    return Result(env, listening && channel.MarkPending());
}

napi_value Finish(napi_env env, napi_callback_info info) try {
    napi_value value;
    size_t count = 1;
    std::string receipt;
    ReleaseRequest();
    const bool ok = listening && napi_get_cb_info(env, info, &count, &value, nullptr, nullptr) == napi_ok &&
                    count == 1 && Text(env, value, receipt) && !receipt.empty() && channel.ConfirmCleanup(receipt);
    channel.Close();
    listening = false;
    return Result(env, ok);
} catch (...) {
    channel.Close();
    listening = false;
    return Fail(env);
}

napi_value Init(napi_env env, napi_value exports) {
    const napi_property_descriptor methods[] = {
        {"listen", nullptr, Listen, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"nextRequest", nullptr, Read, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"reply", nullptr, Reply, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"pending", nullptr, Pending, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"finish", nullptr, Finish, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    return napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) == napi_ok
        ? exports : nullptr;
}
}  // namespace

NAPI_MODULE(flclash_vpn, Init)
