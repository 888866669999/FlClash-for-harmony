#pragma once

#include <napi/native_api.h>

napi_value RequestObservation(napi_env env, napi_callback_info info);
napi_value ListenControl(napi_env env, napi_callback_info info);
napi_value ReadControlResult(napi_env env, napi_callback_info info);
napi_value ExchangeControl(napi_env env, napi_callback_info info);
