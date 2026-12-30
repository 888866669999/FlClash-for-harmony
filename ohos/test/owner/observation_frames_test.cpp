#include "observation_frames.h"
#include "utf8.h"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <cassert>
#include <vector>

namespace {
using Bytes = std::vector<uint8_t>;

void PutHeader(uint8_t* out, uint32_t length) {
    for (size_t i = 0; i < observation::kPrefix; ++i) {
        out[i] = static_cast<uint8_t>(length >> (8 * (observation::kPrefix - 1 - i)));
    }
}

Bytes Frame(const Bytes& payload) {
    Bytes frame(observation::kPrefix + payload.size());
    PutHeader(frame.data(), static_cast<uint32_t>(payload.size()));
    std::copy(payload.begin(), payload.end(), frame.begin() + observation::kPrefix);
    return frame;
}

void Append(Bytes& target, const Bytes& source) {
    target.insert(target.end(), source.begin(), source.end());
}

void Feed(observation::Reader& reader, const uint8_t* data, size_t size) {
    while (size) {
        const size_t count = std::min(size, reader.Capacity());
        assert(count);
        std::memcpy(reader.Next(), data, count);
        assert(reader.Advance(count));
        data += count;
        size -= count;
    }
}

void Consume(observation::Outbox& outbox, size_t size) {
    while (size) {
        const size_t count = std::min(size, outbox.Remaining());
        assert(count);
        assert(outbox.Advance(count));
        size -= count;
    }
}

void TestConstants() {
    assert(observation::kPrefix == 4);
    assert(observation::kChunkBytes == 64 * 1024);
    assert(observation::kRequestBytes == 1024);
    assert(observation::kResponseBytes == 4 * 1024 * 1024);
    assert(observation::kQueueBytes == 8 * 1024 * 1024);
    assert(observation::kQueueFrames == 32);
}

void TestBigEndianLengths() {
    const Bytes payload(258, 0x5a);
    const uint8_t header[] = {0, 0, 1, 2};
    observation::Outbox outbox(observation::kRequestBytes);
    assert(outbox.Push(payload.data(), payload.size()));
    assert(outbox.Remaining() == observation::kPrefix + payload.size());
    assert(std::equal(header, header + observation::kPrefix, outbox.Next()));

    observation::Reader reader(observation::kRequestBytes);
    std::memcpy(reader.Next(), header, observation::kPrefix);
    assert(reader.Advance(observation::kPrefix));
    assert(reader.Size() == payload.size());
    assert(reader.Capacity() == payload.size());
    assert(!reader.Complete());
}

void TestShortWritesAndFragments() {
    const Bytes first{0x10, 0x11, 0x12};
    const Bytes second{0x20, 0x21, 0x22, 0x23};
    const Bytes third{0x30, 0x31, 0x32, 0x33, 0x34};
    observation::Outbox outbox(observation::kRequestBytes);
    assert(outbox.Push(first.data(), first.size()));
    assert(outbox.Push(second.data(), second.size()));
    assert(outbox.Push(third.data(), third.size()));
    Bytes expected = Frame(first);
    Append(expected, Frame(second));
    Append(expected, Frame(third));
    Bytes actual;
    const size_t steps[] = {1, 2, 3, 5, 2, 4};
    size_t turn = 0;
    while (!outbox.Empty()) {
        const size_t step = steps[turn++ % (sizeof(steps) / sizeof(steps[0]))];
        const size_t count = std::min(step, outbox.Remaining());
        const uint8_t* data = outbox.Next();
        actual.insert(actual.end(), data, data + count);
        assert(outbox.Advance(count));
    }
    assert(actual == expected);

    const Bytes payload{0x41, 0x42, 0x43, 0x44, 0x45};
    const Bytes wire = Frame(payload);
    observation::Reader reader(observation::kRequestBytes);
    const size_t parts[] = {1, 1, 2, 1, 2, 2};
    size_t offset = 0;
    for (const size_t part : parts) {
        assert(part <= reader.Capacity());
        std::memcpy(reader.Next(), wire.data() + offset, part);
        assert(reader.Advance(part));
        offset += part;
        if (offset < wire.size()) assert(!reader.Complete());
    }
    assert(offset == wire.size());
    assert(reader.Complete());
    auto delivered = reader.Take();
    assert(delivered);
    assert(std::equal(payload.begin(), payload.end(), delivered.get()));

    const Bytes tail{0x7e};
    const Bytes tailWire = Frame(tail);
    Feed(reader, tailWire.data(), tailWire.size());
    assert(reader.Complete());
    assert(reader.Size() == tail.size());
    auto next = reader.Take();
    assert(next);
    assert(next[0] == tail[0]);
}

void TestUtf8AcrossChunk() {
    Bytes payload(observation::kChunkBytes + 2, 'a');
    payload[observation::kChunkBytes - 1] = 0xe6;
    payload[observation::kChunkBytes] = 0x96;
    payload[observation::kChunkBytes + 1] = 0x87;
    const Bytes wire = Frame(payload);
    observation::Reader reader(observation::kResponseBytes);
    Feed(reader, wire.data(), observation::kPrefix + observation::kChunkBytes);
    assert(reader.Size() == payload.size());
    assert(reader.Capacity() == 2);
    assert(!reader.Complete());
    Feed(reader, wire.data() + observation::kPrefix + observation::kChunkBytes, 2);
    assert(reader.Complete());
    auto delivered = reader.Take();
    assert(delivered);
    assert(!ValidUtf8(delivered.get(), observation::kChunkBytes));
    assert(ValidUtf8(delivered.get(), payload.size()));
    assert(std::equal(payload.begin(), payload.end(), delivered.get()));
}

void TestResponseLimit() {
    const Bytes payload(observation::kResponseBytes + 1, 0x51);
    observation::Reader reader(observation::kResponseBytes);
    uint8_t header[observation::kPrefix];
    PutHeader(header, static_cast<uint32_t>(observation::kResponseBytes));
    std::memcpy(reader.Next(), header, observation::kPrefix);
    assert(reader.Advance(observation::kPrefix));
    while (!reader.Complete()) {
        const size_t count = reader.Capacity();
        assert(count && count <= observation::kChunkBytes);
        std::memset(reader.Next(), 0x5a, count);
        assert(reader.Advance(count));
    }
    auto delivered = reader.Take();
    assert(delivered);
    assert(delivered[0] == 0x5a);
    assert(delivered[observation::kResponseBytes - 1] == 0x5a);

    observation::Reader rejectedReader(observation::kResponseBytes);
    PutHeader(header, static_cast<uint32_t>(observation::kResponseBytes + 1));
    std::memcpy(rejectedReader.Next(), header, observation::kPrefix);
    assert(!rejectedReader.Advance(observation::kPrefix));
    assert(rejectedReader.Capacity() == 0);
    assert(!rejectedReader.Complete());

    observation::Outbox exact(observation::kResponseBytes);
    assert(exact.Push(payload.data(), observation::kResponseBytes));
    assert(exact.Remaining() == observation::kChunkBytes);
    observation::Outbox rejected(observation::kResponseBytes);
    assert(!rejected.Push(payload.data(), payload.size()));
    assert(rejected.Empty());
}

void TestRequestLimit() {
    const Bytes accepted(observation::kRequestBytes, 0x41);
    const Bytes rejected(observation::kRequestBytes + 1, 0x41);
    const Bytes wire = Frame(accepted);
    observation::Reader reader(observation::kRequestBytes);
    Feed(reader, wire.data(), wire.size());
    assert(reader.Complete());
    auto delivered = reader.Take();
    assert(delivered);
    assert(std::equal(accepted.begin(), accepted.end(), delivered.get()));

    observation::Reader rejectedReader(observation::kRequestBytes);
    uint8_t header[observation::kPrefix];
    PutHeader(header, static_cast<uint32_t>(observation::kRequestBytes + 1));
    std::memcpy(rejectedReader.Next(), header, observation::kPrefix);
    assert(!rejectedReader.Advance(observation::kPrefix));

    observation::Outbox exact(observation::kRequestBytes);
    assert(exact.Push(accepted.data(), accepted.size()));
    const uint8_t expectedHeader[] = {0, 0, 4, 0};
    assert(std::equal(expectedHeader, expectedHeader + observation::kPrefix, exact.Next()));
    observation::Outbox outbox(observation::kRequestBytes);
    assert(!outbox.Push(rejected.data(), rejected.size()));
    assert(outbox.Empty());
}

void TestQueueLimits() {
    const uint8_t byte = 0x61;
    observation::Outbox frames(observation::kRequestBytes);
    for (size_t i = 0; i < observation::kQueueFrames; ++i) assert(frames.Push(&byte, 1));
    assert(!frames.Push(&byte, 1));

    const Bytes payload(observation::kResponseBytes, 0x62);
    observation::Outbox bytes(observation::kResponseBytes);
    assert(bytes.Push(payload.data(), payload.size()));
    assert(bytes.Push(payload.data(), payload.size()));
    assert(!bytes.Push(&byte, 1));
    Consume(bytes, observation::kPrefix + payload.size() - 1);
    assert(!bytes.Push(&byte, 1));
    assert(bytes.Advance(1));
    assert(bytes.Push(payload.data(), payload.size()));
}

void TestWrapAndClear() {
    observation::Outbox outbox(observation::kRequestBytes);
    for (size_t i = 0; i < 3; ++i) {
        const uint8_t value = static_cast<uint8_t>(i);
        assert(outbox.Push(&value, 1));
    }
    for (size_t i = 0; i < 3; ++i) Consume(outbox, observation::kPrefix + 1);
    assert(outbox.Empty());
    for (size_t i = 0; i < observation::kQueueFrames; ++i) {
        const uint8_t value = static_cast<uint8_t>(i);
        assert(outbox.Push(&value, 1));
    }
    const uint8_t extra = 0xff;
    assert(!outbox.Push(&extra, 1));
    for (size_t i = 0; i < observation::kQueueFrames; ++i) {
        const uint8_t* next = outbox.Next();
        assert(next[0] == 0 && next[1] == 0 && next[2] == 0 && next[3] == 1);
        assert(next[observation::kPrefix] == static_cast<uint8_t>(i));
        Consume(outbox, observation::kPrefix + 1);
    }
    assert(outbox.Empty());

    observation::Outbox cleared(observation::kResponseBytes);
    const Bytes full(observation::kResponseBytes, 0x6b);
    assert(cleared.Push(full.data(), full.size()));
    assert(cleared.Push(full.data(), full.size()));
    assert(cleared.Advance(1));
    cleared.Clear();
    assert(cleared.Empty());
    const uint8_t marker = 0x37;
    for (size_t i = 0; i < observation::kQueueFrames; ++i) assert(cleared.Push(&marker, 1));
    assert(!cleared.Push(&marker, 1));
    const uint8_t* first = cleared.Next();
    assert(first[0] == 0 && first[1] == 0 && first[2] == 0 && first[3] == 1);
    assert(first[observation::kPrefix] == marker);
    assert(cleared.Remaining() == observation::kPrefix + 1);
}

void TestInvalidInputs() {
    observation::Reader reader(observation::kRequestBytes);
    assert(!reader.Advance(0));
    assert(!reader.Advance(observation::kPrefix + 1));
    assert(reader.Capacity() == observation::kPrefix);
    const uint8_t zeroHeader[observation::kPrefix]{};
    std::memcpy(reader.Next(), zeroHeader, observation::kPrefix);
    assert(!reader.Advance(observation::kPrefix));
    assert(reader.Size() == observation::kPrefix);
    assert(reader.Capacity() == 0);
    assert(!reader.Complete());

    uint8_t header[observation::kPrefix];
    PutHeader(header, 1);
    observation::Reader zeroLimit(0);
    std::memcpy(zeroLimit.Next(), header, observation::kPrefix);
    assert(!zeroLimit.Advance(observation::kPrefix));
    PutHeader(header, 0xffffffffu);
    observation::Reader oversized(observation::kResponseBytes);
    std::memcpy(oversized.Next(), header, observation::kPrefix);
    assert(!oversized.Advance(observation::kPrefix));

    observation::Outbox outbox(observation::kRequestBytes);
    const uint8_t byte = 0x11;
    assert(!outbox.Push(nullptr, 1));
    assert(!outbox.Push(&byte, 0));
    assert(outbox.Empty());
    assert(outbox.Push(&byte, 1));
    assert(!outbox.Advance(0));
    const size_t remaining = outbox.Remaining();
    assert(!outbox.Advance(remaining + 1));
    assert(outbox.Remaining() == remaining);
    assert(outbox.Advance(remaining));
    assert(outbox.Empty());
    assert(!outbox.Advance(1));
    observation::Outbox zeroLimitOutbox(0);
    assert(!zeroLimitOutbox.Push(&byte, 1));
}

}  // namespace

int main() {
    TestConstants();
    TestBigEndianLengths();
    TestShortWritesAndFragments();
    TestUtf8AcrossChunk();
    TestResponseLimit();
    TestRequestLimit();
    TestQueueLimits();
    TestWrapAndClear();
    TestInvalidInputs();
}
