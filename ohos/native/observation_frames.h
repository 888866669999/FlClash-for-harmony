#pragma once

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <new>
#include <utility>

namespace observation {
constexpr size_t kRequestBytes = 1024;
constexpr size_t kResponseBytes = 4 * 1024 * 1024;
constexpr size_t kQueueBytes = 2 * kResponseBytes;
constexpr size_t kQueueFrames = 32;
constexpr size_t kChunkBytes = 64 * 1024;
constexpr size_t kPrefix = 4;

// Each endpoint has one outstanding read. Never consume bytes from the next frame.
class Reader {
public:
    explicit Reader(size_t limit) : limit_(limit) {}

    uint8_t* Next() { return (data_ ? data_.get() : prefix_) + offset_; }
    size_t Capacity() const { return std::min(kChunkBytes, size_ - offset_); }
    bool Complete() const { return data_ && offset_ == size_; }
    size_t Size() const { return size_; }

    bool Advance(size_t n) {
        if (!n || n > Capacity()) return false;
        offset_ += n;
        if (data_ || offset_ != kPrefix) return true;
        const size_t length = (size_t{prefix_[0]} << 24) | (size_t{prefix_[1]} << 16) |
                              (size_t{prefix_[2]} << 8) | prefix_[3];
        if (!length || length > limit_) return false;
        data_.reset(new (std::nothrow) uint8_t[length]);
        size_ = length;
        offset_ = 0;
        return data_ != nullptr;
    }

    std::unique_ptr<uint8_t[]> Take() {
        size_ = kPrefix;
        offset_ = 0;
        return std::move(data_);
    }

private:
    const size_t limit_;
    uint8_t prefix_[kPrefix]{};
    std::unique_ptr<uint8_t[]> data_;
    size_t size_ = kPrefix;
    size_t offset_ = 0;
};

class Outbox {
public:
    explicit Outbox(size_t limit) : limit_(limit) {}

    bool Empty() const { return count_ == 0; }
    void Clear() {
        frames_ = {};
        head_ = count_ = bytes_ = offset_ = 0;
    }

    const uint8_t* Next() const { return frames_[head_].data.get() + offset_; }
    size_t Remaining() const { return std::min(kChunkBytes, frames_[head_].size - offset_); }

    bool Push(const uint8_t* data, size_t size) {
        if (!data || !size || size > limit_ || count_ == frames_.size() || size > kQueueBytes - bytes_) return false;
        auto& frame = frames_[(head_ + count_) % frames_.size()];
        frame.data.reset(new (std::nothrow) uint8_t[kPrefix + size]);
        if (!frame.data) return false;
        for (size_t i = 0; i < kPrefix; ++i) frame.data[i] = static_cast<uint8_t>(size >> (8 * (kPrefix - 1 - i)));
        std::memcpy(frame.data.get() + kPrefix, data, size);
        frame.size = kPrefix + size;
        bytes_ += size;
        ++count_;
        return true;
    }

    bool Advance(size_t n) {
        if (Empty() || !n || n > Remaining()) return false;
        offset_ += n;
        auto& frame = frames_[head_];
        if (offset_ == frame.size) {
            bytes_ -= frame.size - kPrefix;
            frame = {};
            head_ = (head_ + 1) % frames_.size();
            --count_;
            offset_ = 0;
        }
        return true;
    }

private:
    struct Frame {
        std::unique_ptr<uint8_t[]> data;
        size_t size = 0;
    };
    const size_t limit_;
    std::array<Frame, kQueueFrames> frames_{};
    size_t head_ = 0;
    size_t count_ = 0;
    size_t bytes_ = 0;
    size_t offset_ = 0;
};
}  // namespace observation
