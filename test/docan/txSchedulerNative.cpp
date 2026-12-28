// From the repository root in a VS Developer Command Prompt (node-gyp STL settings):
// cl /nologo /EHsc /std:c++17 /D_HAS_EXCEPTIONS=0 /Fo"%TEMP%\can-timer.obj" /Fe"%TEMP%\can-timer.exe" test\docan\txSchedulerNative.cpp && "%TEMP%\can-timer.exe"
// Linux: c++ -std=c++17 -pthread test/docan/txSchedulerNative.cpp -o /tmp/can-timer && /tmp/can-timer
#include "../../src/main/timer/timer.hpp"
#include <cstdlib>
#include <future>
#include <iostream>

using namespace std::chrono_literals;

static void check(bool ok, const char* message) {
    if (!ok) {
        std::cerr << message << std::endl;
        std::abort();
    }
}

struct TestBus : BusABC {
    std::thread::id owner;
    std::function<void(const CanMessage&)> write;
    unsigned sent = 0, stopped = 0;

    void onStart() override { owner = std::this_thread::get_id(); }
    void send(const CanMessage& msg) override {
        check(owner == std::this_thread::get_id() && !stopped, "send outside worker lifetime");
        ++sent;
        write(msg);
    }
    void onStop() override {
        check(owner == std::this_thread::get_id(), "stop on wrong thread");
        ++stopped;
    }
};

static void checkPhase() {
    auto channel = can_timer::Channel::acquire("phase");
    TestBus bus;
    can_timer::Entry entry{};
    entry.period = 2500us;
    can_timer::Time first;
    std::promise<void> verified;
    unsigned count = 0;
    entry.fire = [&] {
        if (++count == 1) {
            first = entry.due;
            std::this_thread::sleep_for(4 * entry.period);
        } else if (count == 2) {
            // Compare logical deadlines rather than imposing a host latency limit.
            const auto skipped = static_cast<int64_t>(entry.skipped.load());
            check(skipped >= 4, "overdue frames were replayed");
            check(entry.due == first + (skipped + 1) * entry.period, "period phase drifted");
            verified.set_value();
        }
    };
    channel->add(entry, bus);
    check(verified.get_future().wait_for(5s) == std::future_status::ready, "no next deadline");
    channel->remove(entry, bus);
}

static void checkDeadlineOrder() {
    auto channel = can_timer::Channel::acquire("deadlines");
    TestBus buses[3];
    can_timer::Entry entries[3]{};
    unsigned counts[3]{};
    can_timer::Time last{};
    std::promise<void> complete;
    unsigned observed = 0;
    for (int i = 0; i < 3; ++i) {
        auto& entry = entries[i];
        entry.period = (3 - i) * 2500us;
        entry.fire = [&, i] {
            const auto due = entries[i].due;
            check(due >= last, "later deadline ran before an earlier one");
            last = due;
            // Stall one write so that the worker must choose among overdue frames.
            if (counts[0] + counts[1] + counts[2] == 0) std::this_thread::sleep_for(12ms);
            if (++counts[i] == 3 && ++observed == 3) complete.set_value();
        };
        channel->add(entry, buses[i]);
    }
    check(complete.get_future().wait_for(5s) == std::future_status::ready, "starved periodic task");
    for (int i = 0; i < 3; ++i) channel->remove(entries[i], buses[i]);
}

static void checkConcurrentStop() {
    TestBus sibling, blocked;
    std::promise<void> entered, release, updated;
    auto resume = release.get_future();
    bool sawUpdate = false;
    sibling.write = [&](const CanMessage& msg) {
        if (!sawUpdate && msg.data == std::vector<uint8_t>{2}) {
            sawUpdate = true;
            updated.set_value();
        }
    };
    blocked.write = [&](const CanMessage& msg) {
        entered.set_value();
        resume.wait();
        check(msg.data == std::vector<uint8_t>{1}, "in-flight payload changed");
    };
    CanMessage msg;
    msg.data = {1};
    CyclicSendTask a(&sibling, msg, 0.003, nullptr, true, "shared");
    CyclicSendTask b(&blocked, msg, 0.002, nullptr, true, "shared");
    check(sibling.owner == blocked.owner && blocked.owner != std::this_thread::get_id(), "worker not shared");
    check(entered.get_future().wait_for(5s) == std::future_status::ready, "no TX in progress");
    auto stop = std::async(std::launch::async, [&] { b.stop(); });
    const auto limit = can_timer::Clock::now() + 5s;
    while (b.isRunning() && can_timer::Clock::now() < limit) std::this_thread::yield();
    check(!b.isRunning() && stop.wait_for(0s) == std::future_status::timeout, "stop did not wait");
    b.modifyData({3});
    a.modifyData({2});
    release.set_value();
    check(stop.wait_for(5s) == std::future_status::ready, "blocked stop");
    stop.get();
    check(updated.get_future().wait_for(5s) == std::future_status::ready, "sibling update lost");
    a.stop();
    b.stop();
    check(blocked.sent == 1 && blocked.stopped == 1 && sibling.stopped == 1, "unbalanced shutdown");
}

static void checkHardwarePeriod() {
    struct HardwareBus : TestBus {
        bool available = true;
        unsigned starts = 0;
        uint8_t value = 0;
        bool startHardware(const CanMessage& msg, uint64_t periodUs) override {
            check(owner == std::this_thread::get_id(), "hardware start on wrong thread");
            check(periodUs == 2500 && msg.data.size() == 1, "incorrect hardware configuration");
            ++starts;
            if (!available) return false;
            value = msg.data.front();
            return true;
        }
        void updateHardware(const CanMessage& msg) override {
            check(owner == std::this_thread::get_id() && !stopped, "hardware update outside lifetime");
            if (msg.data.empty()) throw std::runtime_error("device rejected update");
            value = msg.data.front();
        }
    } hardware, fallback;
    fallback.available = false; // no more device object buffers
    std::promise<void> ticks;
    fallback.write = [&](const CanMessage&) { if (fallback.sent == 3) ticks.set_value(); };
    hardware.write = [](const CanMessage&) { check(false, "duplicate software transmission"); };
    CanMessage msg;
    msg.data = {1};
    CyclicSendTask a(&hardware, msg, 0.0025, nullptr, true, "hardware");
    CyclicSendTask b(&fallback, msg, 0.0025, nullptr, true, "hardware");
    check(hardware.starts == 1 && hardware.value == 1 && fallback.starts == 1, "hardware not attempted");
    a.modifyData({2});
    check(hardware.value == 2, "hardware update did not complete synchronously");
    try {
        a.modifyData({});
        check(false, "hardware update failure lost");
    } catch (const std::runtime_error& e) {
        check(std::string(e.what()) == "device rejected update", "wrong hardware update error");
    }
    check(hardware.value == 2, "failed update replaced active hardware data");
    for (uint8_t value = 3; value <= 12; ++value) {
        a.modifyData({value});
        check(hardware.value == value, "stale hardware data after repeated updates");
    }
    check(ticks.get_future().wait_for(5s) == std::future_status::ready, "software sibling blocked");
    const auto remaining = a.delayUs();
    check(remaining >= 0 && remaining <= 2500, "hardware deadline out of range");
    a.stop();
    b.stop();
    check(hardware.starts == 1 && !hardware.sent && hardware.stopped == 1, "hardware recovery or stop failed");
    struct Rejected : HardwareBus {
        bool startHardware(const CanMessage&, uint64_t) override {
            throw std::runtime_error("hardware setup failed");
        }
    } rejected;
    try {
        CyclicSendTask bad(&rejected, msg, 0.0025);
        check(false, "hardware setup failure lost");
    } catch (const std::runtime_error& e) {
        check(std::string(e.what()) == "hardware setup failed", "wrong hardware setup error");
        check(rejected.stopped == 1, "failed hardware setup did not release driver");
    }
}

int main() {
    struct FailingBus : TestBus {
        void onStart() override { throw std::runtime_error("device unavailable"); }
    } failed;
    try {
        CyclicSendTask bad(&failed, {}, 0.01);
        check(false, "driver initialization error lost");
    } catch (const std::runtime_error& e) {
        check(std::string(e.what()) == "device unavailable", "wrong initialization error");
    }
    checkPhase();
    checkDeadlineOrder();
    checkConcurrentStop();
    checkHardwarePeriod();
    std::cout << "CAN scheduler checks passed\n";
}
