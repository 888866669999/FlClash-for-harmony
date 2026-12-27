#include <asset/asset_api.h>

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <iterator>

namespace {
constexpr char alias[] = "flclash.profile.v1";

Asset_Attr Number(Asset_Tag tag, uint32_t value) {
    Asset_Attr attr{};
    attr.tag = tag;
    attr.value.u32 = value;
    return attr;
}

Asset_Attr Bytes(Asset_Tag tag, const void* data, uint32_t size) {
    Asset_Attr attr{};
    attr.tag = tag;
    attr.value.blob = {size, const_cast<uint8_t*>(static_cast<const uint8_t*>(data))};
    return attr;
}

Asset_Attr Alias() {
    return Bytes(ASSET_TAG_ALIAS, alias, sizeof(alias) - 1);
}

bool Matches(const Asset_Result* result, Asset_Tag tag, uint32_t expected) {
    const auto* attr = OH_Asset_ParseAttr(result, tag);
    return attr && attr->value.u32 == expected;
}
}  // namespace

extern "C" int32_t flclash_asset_read(uint8_t* out, size_t size) {
    const Asset_Attr query[] = {Alias(), Number(ASSET_TAG_RETURN_TYPE, ASSET_RETURN_ALL)};
    Asset_ResultSet result{};
    const auto code = OH_Asset_Query(query, std::size(query), &result);
    if (code == ASSET_NOT_FOUND) return 1;
    if (code != ASSET_SUCCESS) return -1;
    int32_t status = -1;
    if (result.count == 1 && result.results) {
        auto* secret = OH_Asset_ParseAttr(result.results, ASSET_TAG_SECRET);
        if (secret && secret->value.blob.data) {
            const auto& blob = secret->value.blob;
            if (blob.size == size && Matches(result.results, ASSET_TAG_ACCESSIBILITY, ASSET_ACCESSIBILITY_DEVICE_UNLOCKED) &&
                Matches(result.results, ASSET_TAG_SYNC_TYPE, ASSET_SYNC_TYPE_NEVER) &&
                Matches(result.results, ASSET_TAG_WRAP_TYPE, ASSET_WRAP_TYPE_NEVER)) {
                std::memcpy(out, blob.data, size);
                status = 0;
            }
            volatile uint8_t* ptr = blob.data;
            for (uint32_t i = 0; i < blob.size; ++i) ptr[i] = 0;
        }
    }
    OH_Asset_FreeResultSet(&result);
    return status;
}

extern "C" bool flclash_asset_write(const uint8_t* data, size_t size, bool create) {
    if (size > UINT32_MAX) return false;
    const auto secret = Bytes(ASSET_TAG_SECRET, data, static_cast<uint32_t>(size));
    if (!create) {
        const auto query = Alias();
        return OH_Asset_Update(&query, 1, &secret, 1) == ASSET_SUCCESS;
    }
    const Asset_Attr attributes[] = {
        Alias(), secret,
        Number(ASSET_TAG_ACCESSIBILITY, ASSET_ACCESSIBILITY_DEVICE_UNLOCKED),
        Number(ASSET_TAG_SYNC_TYPE, ASSET_SYNC_TYPE_NEVER),
        Number(ASSET_TAG_WRAP_TYPE, ASSET_WRAP_TYPE_NEVER),
        Number(ASSET_TAG_CONFLICT_RESOLUTION, ASSET_CONFLICT_THROW_ERROR),
    };
    return OH_Asset_Add(attributes, std::size(attributes)) == ASSET_SUCCESS;
}
