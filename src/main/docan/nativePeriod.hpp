#pragma once

#include "../timer/timer.hpp"
#include "napi.h"
#include <cmath>
#include <cstring>
#include <limits>
#include <map>
#include <memory>
#include <string>
#include <utility>

// The driver owns one of these per open channel. JS calls have only weak
// references so an old socket can never target a subsequently reopened device.
class NativePeriodChannel {
public:
    using Confirm = std::function<void(const CanMessage&, double)>;
    using Factory = std::function<std::unique_ptr<BusABC>(const CanMessage&, Confirm)>;
    using EchoFactory = std::function<std::unique_ptr<BusABC>(const CanMessage&)>;

    static std::shared_ptr<NativePeriodChannel> bind(
        const Napi::CallbackInfo& info, size_t index, std::string name, EchoFactory makeBus) {
        return bind(info, index, std::move(name),
            [makeBus](const CanMessage& msg, Confirm) { return makeBus(msg); });
    }

    // CreateTSFN receives an optional object for the channel-specific API.
    // Older native modules leave the object empty, allowing JS to fall back.
    static std::shared_ptr<NativePeriodChannel> bind(
        const Napi::CallbackInfo& info, size_t index, std::string name, Factory makeBus) {
        if (info.Length() <= index || !info[index].IsObject()) return nullptr;
        auto api = info[index].As<Napi::Object>();
        auto env = info.Env();
        auto channel = std::shared_ptr<NativePeriodChannel>(
            new NativePeriodChannel(env, api, std::move(name), std::move(makeBus)));
        std::weak_ptr<NativePeriodChannel> weak = channel;
        api.Set("start", Napi::Function::New(env, [weak](const Napi::CallbackInfo& args) {
            auto owner = weak.lock();
            if (!owner) throw Napi::Error::New(args.Env(), "CAN channel closed");
            try {
                return owner->start(args);
            } catch (const std::exception& e) {
                throw Napi::Error::New(args.Env(), e.what());
            }
        }));
        api.Set("stop", Napi::Function::New(env, [weak](const Napi::CallbackInfo& args) {
            bool stopped = true;
            uint64_t missed = 0;
            if (auto owner = weak.lock()) {
                auto it = owner->tasks_.find(args[0].As<Napi::String>().Utf8Value());
                if (it != owner->tasks_.end()) {
                    stopped = it->second.task->stop();
                    missed = it->second.task->missed();
                    owner->tasks_.erase(it);
                }
            }
            // Report the final worker count without changing the legacy boolean result.
            if (args.Length() > 1 && args[1].IsObject()) {
                args[1].As<Napi::Object>().Set("missed", Napi::Number::New(args.Env(), static_cast<double>(missed)));
            }
            return Napi::Boolean::New(args.Env(), stopped);
        }));
        api.Set("change", Napi::Function::New(env, [weak](const Napi::CallbackInfo& args) {
            if (auto owner = weak.lock()) {
                if (auto entry = owner->find(args)) {
                    auto data = payload(args[1], entry->canfd);
                    try {
                        entry->task->modifyData(data);
                    } catch (const std::exception& e) {
                        throw Napi::Error::New(args.Env(), e.what());
                    }
                }
            }
        }));
        api.Set("delayUs", Napi::Function::New(env, [weak](const Napi::CallbackInfo& args) {
            double delay = std::numeric_limits<double>::infinity();
            if (auto owner = weak.lock()) {
                if (auto entry = owner->find(args)) delay = static_cast<double>(entry->task->delayUs());
            }
            return Napi::Number::New(args.Env(), delay);
        }));
        return channel;
    }

    ~NativePeriodChannel() {
        // Wait for send() to return before releasing the notifier or device.
        tasks_.clear();
        notify_.Release();
    }

private:
    struct Entry {
        bool canfd;
        std::unique_ptr<BusABC> bus;
        std::unique_ptr<CyclicSendTask> task; // destroyed before its bus
    };

    NativePeriodChannel(Napi::Env env, Napi::Object api, std::string name, Factory makeBus)
        : name_(std::move(name)), makeBus_(std::move(makeBus)),
          notify_(Napi::ThreadSafeFunction::New(
              env, api.Get("notify").As<Napi::Function>(), "CAN periodic TX", 256, 1)) {
        notify_.Unref(env);
    }

    Entry* find(const Napi::CallbackInfo& args) {
        auto it = tasks_.find(args[0].As<Napi::String>().Utf8Value());
        return it == tasks_.end() ? nullptr : &it->second;
    }

    static std::vector<uint8_t> payload(Napi::Value value, bool canfd) {
        if (!value.IsBuffer()) throw Napi::TypeError::New(value.Env(), "CAN payload must be a Buffer");
        const auto bytes = value.As<Napi::Buffer<uint8_t>>();
        const auto len = bytes.Length();
        if (len > (canfd ? 64u : 8u)) {
            throw Napi::RangeError::New(value.Env(), "CAN payload too large");
        }
        // Every adapter gets a valid wire length, including on data updates.
        for (const size_t size : {8u, 12u, 16u, 20u, 24u, 32u, 48u, 64u}) {
            if (len <= size) {
                std::vector<uint8_t> data(len <= 8 ? len : size, 0);
                if (len) std::memcpy(data.data(), bytes.Data(), len);
                return data;
            }
        }
        return {};
    }

    Napi::Value start(const Napi::CallbackInfo& args) {
        auto frame = args[0].As<Napi::Object>();
        CanMessage msg;
        msg.extendId = frame.Get("extendId").As<Napi::Boolean>().Value();
        msg.remoteFrame = frame.Get("remoteFrame").As<Napi::Boolean>().Value();
        msg.canfd = frame.Get("canfd").As<Napi::Boolean>().Value();
        msg.brs = frame.Get("brs").As<Napi::Boolean>().Value() && msg.canfd;
        const auto id = frame.Get("id").As<Napi::Number>().DoubleValue();
        if (!std::isfinite(id) || id != std::floor(id) || id < 0 ||
            id > (msg.extendId ? 0x1fffffff : 0x7ff) || (msg.canfd && msg.remoteFrame)) {
            throw std::invalid_argument("Invalid CAN frame");
        }
        msg.arbitration_id = static_cast<uint32_t>(id);
        msg.data = payload(frame.Get("data"), msg.canfd);
        const double period = args[1].As<Napi::Number>().DoubleValue();
        const std::string taskId = name_ + ":" + std::to_string(++counter_);
        // Only adapters without a separate echo use this notification for TX.
        auto confirm = [this, taskId](const CanMessage& sent, double ts) {
            notify_.NonBlockingCall([taskId, data = sent.data, ts](Napi::Env env, Napi::Function cb) {
                cb.Call({Napi::String::New(env, taskId), env.Null(),
                         Napi::Buffer<uint8_t>::Copy(env, data.data(), data.size()),
                         Napi::Number::New(env, ts)});
            });
        };
        using Clock = std::chrono::steady_clock;
        auto onError = [this, taskId, next = Clock::time_point{}](const std::exception& e) mutable {
            auto now = Clock::now();
            if (now >= next) {
                next = now + std::chrono::seconds(1);
                notify_.NonBlockingCall([taskId, reason = std::string(e.what())](Napi::Env env, Napi::Function cb) {
                    cb.Call({Napi::String::New(env, taskId), Napi::String::New(env, reason)});
                });
            }
            return true;
        };
        Entry entry{msg.canfd, makeBus_(msg, std::move(confirm)), nullptr};
        entry.task = std::make_unique<CyclicSendTask>(entry.bus.get(), msg, period, onError, true, name_);
        tasks_.emplace(taskId, std::move(entry));
        return Napi::String::New(args.Env(), taskId);
    }

    std::string name_;
    Factory makeBus_;
    Napi::ThreadSafeFunction notify_;
    std::map<std::string, Entry> tasks_;
    uint64_t counter_ = 0;
};
