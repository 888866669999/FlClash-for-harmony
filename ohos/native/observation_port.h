#pragma once

#include <napi/native_api.h>

enum class ObservationSide { Client, Owner };
// Takes ownership of the socketpair endpoint even when construction fails.
napi_value ObservationPort(napi_env env, int fd, ObservationSide side) noexcept;
