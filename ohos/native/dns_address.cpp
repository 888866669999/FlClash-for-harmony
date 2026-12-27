#include "dns_address.h"

#include <arpa/inet.h>
#include <netinet/in.h>

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>

namespace {
constexpr size_t kOutputCapacity = 64;
constexpr uint8_t kMappedPrefix[] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff};

napi_value MakeString(napi_env env, const char* data, size_t length) {
    napi_value value = nullptr;
    if (napi_create_string_utf8(env, data, length, &value) != napi_ok) return nullptr;
    return value;
}

napi_value Empty(napi_env env) {
    return MakeString(env, "", 0);
}

bool ReadAddress(napi_env env, napi_value value, char* out, size_t capacity) {
    napi_valuetype type = napi_undefined;
    size_t size = 0;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_string ||
        napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok ||
        size == 0 || size >= capacity) return false;
    size_t copied = 0;
    return napi_get_value_string_utf8(env, value, out, size + 1, &copied) == napi_ok &&
           copied == size && out[size] == '\0' && std::memchr(out, '\0', size) == nullptr;
}

bool ReadNumber(napi_env env, napi_value value, double& number) {
    napi_valuetype type = napi_undefined;
    return napi_typeof(env, value, &type) == napi_ok && type == napi_number &&
           napi_get_value_double(env, value, &number) == napi_ok &&
           std::isfinite(number) && std::trunc(number) == number;
}

bool ReadFamily(napi_env env, napi_value value, int& family) {
    double number = 0;
    if (!ReadNumber(env, value, number) || (number != 0 && number != 1 && number != 2)) return false;
    family = static_cast<int>(number);
    return true;
}

bool ReadPort(napi_env env, napi_value value, uint16_t& port) {
    double number = 0;
    if (!ReadNumber(env, value, number) || number < 0 || number > 65535) return false;
    port = number == 0 ? 53 : static_cast<uint16_t>(number);
    return true;
}

bool BlockedIpv4(const in_addr& address) {
    const uint8_t first = reinterpret_cast<const uint8_t*>(&address)[0];
    return first == 0 || first >= 240 || (first & 0xf0) == 0xe0;
}

bool BlockedIpv6(const in6_addr& address) {
    const uint8_t* bytes = address.s6_addr;
    bool unspecified = true;
    for (size_t i = 0; i < 16; ++i) {
        if (bytes[i] != 0) {
            unspecified = false;
            break;
        }
    }
    if (unspecified || bytes[0] == 0xff) return true;
    if (bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80) return true;
    return std::memcmp(bytes, kMappedPrefix, sizeof(kMappedPrefix)) == 0;
}

bool Parse(const char* text, int family, int& address_family, in_addr& ipv4, in6_addr& ipv6) {
    if (std::strchr(text, '%') != nullptr) return false;
    if (family == 0) {
        if (inet_pton(AF_INET, text, &ipv4) == 1) {
            address_family = AF_INET;
            return true;
        }
        if (inet_pton(AF_INET6, text, &ipv6) == 1) {
            address_family = AF_INET6;
            return true;
        }
        return false;
    }
    const int af = family == 1 ? AF_INET : AF_INET6;
    void* destination = af == AF_INET ? static_cast<void*>(&ipv4) : static_cast<void*>(&ipv6);
    if (inet_pton(af, text, destination) != 1) return false;
    address_family = af;
    return true;
}
}  // namespace

napi_value DnsAddress(napi_env env, napi_callback_info info) {
    napi_value args[4]{};
    size_t argc = 4;
    if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 3) return Empty(env);

    char address[INET6_ADDRSTRLEN]{};
    int family = 0;
    uint16_t port = 0;
    if (!ReadAddress(env, args[0], address, sizeof(address)) || !ReadFamily(env, args[1], family) ||
        !ReadPort(env, args[2], port)) return Empty(env);

    in_addr ipv4{};
    in6_addr ipv6{};
    int address_family = 0;
    if (!Parse(address, family, address_family, ipv4, ipv6)) return Empty(env);
    if (address_family == AF_INET ? BlockedIpv4(ipv4) : BlockedIpv6(ipv6)) return Empty(env);

    char normalized[INET6_ADDRSTRLEN]{};
    const void* source = address_family == AF_INET ? static_cast<const void*>(&ipv4) : static_cast<const void*>(&ipv6);
    if (inet_ntop(address_family, source, normalized, sizeof(normalized)) == nullptr) return Empty(env);

    char output[kOutputCapacity]{};
    const int length = address_family == AF_INET
        ? std::snprintf(output, sizeof(output), "%s:%u", normalized, static_cast<unsigned>(port))
        : std::snprintf(output, sizeof(output), "[%s]:%u", normalized, static_cast<unsigned>(port));
    if (length <= 0 || static_cast<size_t>(length) >= sizeof(output)) return Empty(env);
    return MakeString(env, output, static_cast<size_t>(length));
}
