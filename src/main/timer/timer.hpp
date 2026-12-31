#pragma once

#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <exception>
#include <memory>
#include <mutex>
#include <set>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>
#ifdef _WIN32
#include <windows.h>
#endif

struct CanMessage {
    uint32_t arbitration_id = 0;
    std::vector<uint8_t> data;
    bool extendId = false;
    bool remoteFrame = false;
    bool brs = false;
    bool canfd = false;
};

class BusABC {
public:
    // Called on the TX thread, including for SDKs with thread-affine handles.
    virtual void onStart() {}
    // A successful adapter-owned schedule replaces the software tick entirely.
    virtual bool startHardware(const CanMessage&, uint64_t) { return false; }
    virtual void updateHardware(const CanMessage&) {}
    virtual void send(const CanMessage& msg) = 0;
    virtual void onStop() {}
    virtual ~BusABC() = default;
};

namespace can_timer {
using Clock = std::chrono::steady_clock;
using Us = std::chrono::microseconds;
using Time = Clock::time_point;

inline void configureTimerThread() {
#ifdef _WIN32
    SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
#endif
}

// Interruptible one-shot wait. The same monotonic deadline is used for the
// first tick, rescheduling, and the ISO-TP guard, even after a missed tick.
class Wake {
#ifdef _WIN32
    HANDLE changed_ = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    HANDLE timer_ = CreateWaitableTimerExW(nullptr, nullptr,
        CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_MODIFY_STATE | SYNCHRONIZE);
    Time armedFor_ = (Time::max)();

    // The owner's mutex protects both the deadline and the timer state.
    // An unrelated control command need not restart an existing countdown.
    bool arm(Time deadline) {
        if (deadline == armedFor_) return true;
        const auto left = deadline - Clock::now();
        if (left <= Clock::duration::zero()) return false;
        using Tick = std::chrono::duration<LONGLONG, std::ratio<1, 10000000>>;
        LARGE_INTEGER due;
        due.QuadPart = -std::chrono::ceil<Tick>(left).count();
        if (!SetWaitableTimerEx(timer_, &due, 0, nullptr, nullptr, nullptr, 0)) return false;
        armedFor_ = deadline;
        return true;
    }
#else
    std::condition_variable changed_;
#endif
public:
    Wake() {
#ifdef _WIN32
        if (!timer_) timer_ = CreateWaitableTimerW(nullptr, FALSE, nullptr);
        if (!changed_ || !timer_) {
            if (timer_) CloseHandle(timer_);
            if (changed_) CloseHandle(changed_);
            throw std::runtime_error("CAN timer initialization failed");
        }
#endif
    }
    ~Wake() {
#ifdef _WIN32
        CloseHandle(timer_);
        CloseHandle(changed_);
#endif
    }
    void signal() {
#ifdef _WIN32
        SetEvent(changed_);
#else
        changed_.notify_one();
#endif
    }
    // The alarm caller already knows the new deadline. On Windows it can
    // program the timer directly while the worker remains blocked on it.
    void reschedule([[maybe_unused]] Time deadline) {
#ifdef _WIN32
        if (arm(deadline)) return;
#endif
        signal();
    }
    void wait(std::unique_lock<std::mutex>& lock, Time deadline) {
#ifdef _WIN32
        DWORD timeout = INFINITE;
        if (deadline == (Time::max)()) {
            if (armedFor_ != (Time::max)()) {
                CancelWaitableTimer(timer_);
                armedFor_ = (Time::max)();
            }
        } else if (!arm(deadline)) {
            if (deadline <= Clock::now()) return;
            // Retry after a failed arm, still accepting a new deadline or stop.
            timeout = 1;
        }
        // Include the timer even when idle so reschedule() needs no wakeup
        // just to arm it. Always recheck the latest deadline under the lock.
        HANDLE handles[] = {changed_, timer_};
        lock.unlock();
        const auto result = WaitForMultipleObjects(2, handles, FALSE, timeout);
        lock.lock();
        if (result == WAIT_OBJECT_0 + 1) armedFor_ = (Time::max)();
#else
        if (deadline == (Time::max)()) changed_.wait(lock);
        else changed_.wait_until(lock, deadline);
#endif
    }
};

struct Entry {
    Time due;
    Us period;
    bool hardware = false;
    std::function<void()> fire;
    std::atomic<uint64_t> skipped{0};
};
struct Earlier {
    bool operator()(const Entry* a, const Entry* b) const {
        return a->due != b->due ? a->due < b->due : std::less<const Entry*>()(a, b);
    }
};

class Channel {
    std::set<Entry*, Earlier> deadlines_;
    struct Command {
        std::function<void()> fn;
        std::exception_ptr error;
        bool done = false;
        std::condition_variable completed;
    };
    std::deque<Command*> commands_;
    std::mutex mutex_;
    Wake wake_;
    bool closing_ = false;
    std::thread thread_;

    // All queue mutations and bus access run here. A control command completes
    // synchronously, so stop() is a fence before the driver can free its handle.
    void run() {
        configureTimerThread();
        std::unique_lock<std::mutex> lock(mutex_);
        while (!closing_) {
            if (!commands_.empty()) {
                auto* cmd = commands_.front();
                commands_.pop_front();
                lock.unlock();
                try { cmd->fn(); }
                catch (...) { cmd->error = std::current_exception(); }
                lock.lock();
                cmd->done = true;
                cmd->completed.notify_one();
                continue;
            }
            const auto due = deadlines_.empty() ? (Time::max)() : (*deadlines_.begin())->due;
            if (due > Clock::now()) {
                wake_.wait(lock, due);
                continue;
            }
            auto slot = deadlines_.extract(deadlines_.begin());
            auto* entry = slot.value();
            lock.unlock();
            entry->fire();
            lock.lock();
            entry->due += entry->period;
            const auto now = Clock::now();
            if (entry->due <= now) {
                auto missed = (now - entry->due) / entry->period + 1;
                entry->skipped += missed;
                entry->due += missed * entry->period;
            }
            deadlines_.insert(std::move(slot));
        }
    }
    void invoke(std::function<void()> fn) {
        // Do not pass SDK exceptions through std::packaged_task. Node builds
        // MSVC's STL with _HAS_EXCEPTIONS=0 even with /EHsc enabled.
        Command job;
        job.fn = std::move(fn);
        std::unique_lock<std::mutex> lock(mutex_);
        commands_.push_back(&job);
        wake_.signal();
        job.completed.wait(lock, [&] { return job.done; });
        if (job.error) std::rethrow_exception(job.error);
    }
public:
    Channel() : thread_(&Channel::run, this) {}
    ~Channel() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closing_ = true;
            wake_.signal();
        }
        thread_.join();
    }
    static std::shared_ptr<Channel> acquire(const std::string& key) {
        static std::mutex guard;
        static std::unordered_map<std::string, std::weak_ptr<Channel>> channels;
        std::lock_guard<std::mutex> lock(guard);
        auto existing = channels[key].lock();
        if (existing) return existing;
        for (auto it = channels.begin(); it != channels.end();) {
            if (it->second.expired()) it = channels.erase(it);
            else ++it;
        }
        auto channel = std::make_shared<Channel>();
        channels[key] = channel;
        return channel;
    }
    void add(Entry& entry, BusABC& bus, const CanMessage& message = {}) {
        invoke([&] {
            bus.onStart();
            try {
                entry.hardware = bus.startHardware(message, entry.period.count());
                entry.due = Clock::now() + entry.period;
                if (!entry.hardware) deadlines_.insert(&entry);
            } catch (...) {
                bus.onStop();
                throw;
            }
        });
    }
    void updateHardware(BusABC& bus, const CanMessage& message) {
        invoke([&] { bus.updateHardware(message); });
    }
    void remove(Entry& entry, BusABC& bus) {
        invoke([&] {
            if (!entry.hardware) deadlines_.erase(&entry);
            bus.onStop();
        });
    }
    int64_t delayUs(const Entry& entry) {
        std::lock_guard<std::mutex> lock(mutex_);
        auto remaining = std::chrono::duration_cast<Us>(entry.due - Clock::now());
        // A device-owned timer has no software tick. Project its initial
        // phase onto the host clock for the download guard.
        if (entry.hardware && remaining < Us::zero())
            remaining += ((-remaining) / entry.period + 1) * entry.period;
        return remaining.count();
    }
};
} // namespace can_timer

class CyclicSendTask {
public:
    using OnErrorCallback = std::function<bool(const std::exception&)>;
    CyclicSendTask(BusABC* bus, const CanMessage& message, double periodSec,
                   OnErrorCallback onError = nullptr, bool autostart = true,
                   std::string channelKey = {})
        : bus_(bus), message_(message), onError_(std::move(onError)), key_(std::move(channelKey)) {
        if (!bus || !std::isfinite(periodSec) || periodSec < 0.001 || periodSec > 2147483.647)
            throw std::invalid_argument("Invalid CAN period (minimum 1 ms)");
        entry_.period = can_timer::Us(std::llround(periodSec * 1000000.0));
        entry_.fire = [this] { send(); };
        snapshot_.data.reserve(64);
        if (autostart) start();
    }
    ~CyclicSendTask() { stop(); }
    CyclicSendTask(const CyclicSendTask&) = delete;
    CyclicSendTask& operator=(const CyclicSendTask&) = delete;

    void start() {
        std::lock_guard<std::mutex> lifecycle(lifecycleLock_);
        std::lock_guard<std::mutex> lock(dataLock_);
        if (channel_) return;
        auto channel = can_timer::Channel::acquire(key_);
        channel->add(entry_, *bus_, message_);
        channel_ = std::move(channel);
        enabled_ = true;
    }
    bool stop() noexcept {
        std::lock_guard<std::mutex> lifecycle(lifecycleLock_);
        std::shared_ptr<can_timer::Channel> channel;
        {
            std::lock_guard<std::mutex> lock(dataLock_);
            if (!channel_) return true;
            enabled_ = false;
            channel = std::move(channel_);
        }
        // A software tick may be waiting to take its payload snapshot.
        // Never hold dataLock_ while waiting for that tick to finish.
        try { channel->remove(entry_, *bus_); }
        catch (...) { ++errors_; return false; }
        return true;
    }
    void modifyData(const std::vector<uint8_t>& data) {
        std::lock_guard<std::mutex> lock(dataLock_);
        if (channel_ && entry_.hardware) {
            auto updated = message_;
            updated.data = data;
            channel_->updateHardware(*bus_, updated);
        }
        message_.data = data;
    }
    void modifyMessage(const CanMessage& msg) {
        std::lock_guard<std::mutex> lock(dataLock_);
        if (channel_ && entry_.hardware) channel_->updateHardware(*bus_, msg);
        message_ = msg;
    }
    double getPeriod() const { return entry_.period.count() / 1000000.0; }
    bool isRunning() const { return enabled_; }
    int64_t delayUs() const {
        std::lock_guard<std::mutex> lock(dataLock_);
        return channel_ ? channel_->delayUs(entry_) : 0;
    }
    uint64_t errors() const { return errors_; }
    uint64_t missed() const { return entry_.skipped; }
private:
    void send() noexcept {
        try {
            {
                std::lock_guard<std::mutex> lock(dataLock_);
                // start() can still be publishing the handle at the first tick.
                if (!enabled_) return;
                snapshot_ = message_;
            }
            bus_->send(snapshot_);
        } catch (const std::exception& ex) {
            ++errors_;
            try {
                if (onError_ && !onError_(ex)) enabled_ = false;
            } catch (...) { enabled_ = false; }
        } catch (...) { ++errors_; }
    }
    BusABC* bus_;
    CanMessage message_, snapshot_;
    OnErrorCallback onError_;
    std::string key_;
    std::mutex lifecycleLock_;
    mutable std::mutex dataLock_;
    std::atomic<bool> enabled_{false};
    std::atomic<uint64_t> errors_{0};
    can_timer::Entry entry_;
    std::shared_ptr<can_timer::Channel> channel_;
};
