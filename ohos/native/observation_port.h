#pragma once

#include <napi/native_api.h>

// Takes ownership of the socketpair endpoint even when construction fails.
napi_value ObservationPort(napi_env env, int fd) noexcept;
