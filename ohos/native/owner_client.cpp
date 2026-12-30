#include "control_bridge.h"

#include <link.h>
#include <napi/native_api.h>
#include <string_view>

namespace {
struct Modules {
    bool client = false;
    bool flutter = false;
    bool owner = false;
};

int Inspect(dl_phdr_info* info, size_t, void* data) {
    auto& modules = *static_cast<Modules*>(data);
    std::string_view path(info->dlpi_name ? info->dlpi_name : "");
    const auto name = path.substr(path.rfind('/') + 1);
    if (name == "libflclash_client.so") modules.client = true;
    if (name == "libflutter.so") modules.flutter = true;
    if (name == "libconcord.so" || name == "libflclash_bridge.so") modules.owner = true;
    return 0;
}

template<napi_callback Action>
napi_value ClientOnly(napi_env env, napi_callback_info info) {
    Modules modules;
    if (dl_iterate_phdr(Inspect, &modules) != 0 || !modules.client || !modules.flutter || modules.owner) {
        napi_throw_error(env, nullptr, "Unexpected owner client process");
        return nullptr;
    }
    return Action(env, info);
}

napi_value Init(napi_env env, napi_value exports) {
    const napi_property_descriptor methods[] = {
        {"exchangeControl", nullptr, ClientOnly<ExchangeControl>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"requestObservation", nullptr, ClientOnly<RequestObservation>, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"readControlResult", nullptr, ClientOnly<ReadControlResult>, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    return napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) == napi_ok ?
        exports : nullptr;
}
}  // namespace

NAPI_MODULE(flclash_client, Init)
