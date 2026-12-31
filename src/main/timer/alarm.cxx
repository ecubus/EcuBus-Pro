#include <napi.h>
#include "timer.hpp"

// JS transports (serial, network, simulation) still have to submit on the
// event loop. Keep at most one outstanding wakeup, never a backlog of ticks.
class CanAlarm : public Napi::ObjectWrap<CanAlarm> {
    can_timer::Wake wake_;
    std::mutex mutex_;
    can_timer::Time due_ = (can_timer::Time::max)();
    Napi::ThreadSafeFunction callback_;
    bool closed_ = false;
    std::thread thread_;

    void run() {
        can_timer::configureTimerThread();
        std::unique_lock<std::mutex> lock(mutex_);
        while (!closed_) {
            if (due_ > can_timer::Clock::now()) {
                wake_.wait(lock, due_);
                continue;
            }
            due_ = (can_timer::Time::max)();
            if (callback_.NonBlockingCall() == napi_closing) return;
        }
    }
    void stop() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (closed_) return;
            closed_ = true;
            wake_.signal();
        }
        if (thread_.joinable()) thread_.join();
        callback_.Release();
    }
    void arm(const Napi::CallbackInfo& info) {
        auto delay = info[0].As<Napi::Number>().Int64Value();
        std::lock_guard<std::mutex> lock(mutex_);
        if (closed_) return;
        due_ = can_timer::Clock::now() + can_timer::Us(delay);
        wake_.reschedule(due_);
    }
    void close(const Napi::CallbackInfo&) { stop(); }
public:
    CanAlarm(const Napi::CallbackInfo& info) : ObjectWrap(info) {
        callback_ = Napi::ThreadSafeFunction::New(info.Env(), info[0].As<Napi::Function>(),
            "CAN deadline", 1, 1);
        try {
            thread_ = std::thread(&CanAlarm::run, this);
        } catch (...) {
            callback_.Release();
            throw Napi::Error::New(info.Env(), "Cannot start CAN timer thread");
        }
    }
    ~CanAlarm() { stop(); }
    static Napi::Object init(Napi::Env env, Napi::Object exports) {
        exports.Set("CanAlarm", DefineClass(env, "CanAlarm", {
            InstanceMethod("arm", &CanAlarm::arm), InstanceMethod("close", &CanAlarm::close)
        }));
        return exports;
    }
};

Napi::Object initAlarm(Napi::Env env, Napi::Object exports) {
    return CanAlarm::init(env, exports);
}
NODE_API_MODULE(can_timer, initAlarm)
