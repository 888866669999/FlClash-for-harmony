#pragma once

#include <napi/native_api.h>

#include <cstring>

inline bool ObservationBytes(napi_env env, const void* data, size_t size, napi_value* value) {
    napi_value buffer;
    void* bytes = nullptr;
    if (napi_create_arraybuffer(env, size, &bytes, &buffer) != napi_ok || (size && !bytes)) return false;
    if (size) std::memcpy(bytes, data, size);
    return napi_create_typedarray(env, napi_uint8_array, size, buffer, 0, value) == napi_ok;
}
