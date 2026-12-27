#pragma once

#include <napi/native_api.h>

#include <memory>

namespace SocketReply {
template <typename Pending>
void Finalize(napi_env, void* data, void*) {
    delete static_cast<Pending*>(data);
}

template <typename Pending>
napi_value Answer(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value value;
    void* data = nullptr;
    if (napi_get_cb_info(env, info, &count, &value, nullptr, &data) == napi_ok && data) {
        bool ok = false;
        static_cast<Pending*>(data)->Finish(count == 1 && napi_get_value_bool(env, value, &ok) == napi_ok && ok);
    }
    napi_value result = nullptr;
    napi_get_undefined(env, &result);
    return result;
}

template <typename Pending>
void Dispatch(napi_env env, napi_value callback, void*, void* data) {
    std::unique_ptr<Pending> pending(static_cast<Pending*>(data));
    if (!pending || !env || !callback || !pending->Live()) return;
    napi_value receiver, args[2];
    if (napi_get_undefined(env, &receiver) != napi_ok || napi_create_int32(env, pending->fd, &args[0]) != napi_ok ||
        napi_create_function(env, "answer", NAPI_AUTO_LENGTH, Answer<Pending>, pending.get(), &args[1]) != napi_ok ||
        napi_add_finalizer(env, args[1], pending.get(), Finalize<Pending>, nullptr, nullptr) != napi_ok) return;
    // Keep the duplicated socket alive until the OS call settles, even if the core already timed out.
    auto* job = pending.release();
    if (napi_call_function(env, receiver, callback, 2, args, nullptr) != napi_ok) {
        napi_value error;
        napi_get_and_clear_last_exception(env, &error);
        job->Reject();
    }
}
}  // namespace SocketReply
