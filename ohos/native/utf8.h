#pragma once

#include <cstddef>
#include <cstdint>

inline bool ValidUtf8(const uint8_t* data, size_t size) noexcept {
    size_t index = 0;
    while (index < size) {
        const uint8_t first = data[index++];
        if (first < 0x80) continue;
        size_t extra = 0;
        uint32_t code = 0;
        if (first >= 0xC2 && first <= 0xDF) {
            extra = 1;
            code = first & 0x1F;
        } else if (first >= 0xE0 && first <= 0xEF) {
            extra = 2;
            code = first & 0x0F;
        } else if (first >= 0xF0 && first <= 0xF4) {
            extra = 3;
            code = first & 0x07;
        } else {
            return false;
        }
        if (size - index < extra) return false;
        for (size_t i = 0; i < extra; ++i) {
            const uint8_t next = data[index++];
            if ((next & 0xC0) != 0x80) return false;
            code = (code << 6) | (next & 0x3F);
        }
        if ((extra == 2 && (code < 0x800 || (code >= 0xD800 && code <= 0xDFFF))) ||
            (extra == 3 && (code < 0x10000 || code > 0x10FFFF))) {
            return false;
        }
    }
    return true;
}
