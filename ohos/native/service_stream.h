#pragma once

#include <napi/native_api.h>

napi_value OpenServiceStream(napi_env env, napi_callback_info info);
napi_value OpenObservationStream(napi_env env, napi_callback_info info);
