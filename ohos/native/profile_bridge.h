#pragma once

#include <napi/native_api.h>

#if FLCLASH_SERVICE_LAB
napi_value ProfileTrial(napi_env env, napi_callback_info info);
#endif
napi_value Profile(napi_env env, napi_callback_info info);
napi_value ExportProfile(napi_env env, napi_callback_info info);
