#include "adapter.h"
#include "../../nativePeriod.hpp"
#include <napi.h>
#include <uv.h>
#include <atomic>
#include <chrono>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <unordered_map>

namespace etas {
namespace {
struct Batch {
  std::vector<Frame> frames;
  std::string error;
};

// A queued callback can outlive the channel. Only the TSFN finalizer owns
// this state after the receiver stops.
struct Callbacks {
  Napi::FunctionReference onError;
  std::atomic_bool stopped{false};
};

void deliver(Napi::Env env, Napi::Function onFrames, Callbacks* callbacks, Batch* raw) {
  std::unique_ptr<Batch> batch(raw);
  if (!env || callbacks->stopped) return;
  if (!batch->error.empty()) {
    callbacks->onError.Call({Napi::String::New(env, batch->error)});
    return;
  }
  auto frames = Napi::Array::New(env, batch->frames.size());
  uint32_t i = 0;
  for (const auto& frame : batch->frames) {
    auto obj = Napi::Object::New(env);
    obj.Set("id", frame.id);
    obj.Set("flags", frame.flags);
    obj.Set("timestamp", frame.timestamp);
    if (frame.errorFrameId != 0xffffffffu) obj.Set("errorFrameId", frame.errorFrameId);
    obj.Set("data", frame.data.empty()
        ? Napi::Buffer<uint8_t>::New(env, 0)
        : Napi::Buffer<uint8_t>::Copy(env, frame.data.data(), frame.data.size()));
    frames[i++] = obj;
  }
  onFrames.Call({frames});
}

using Dispatch = Napi::TypedThreadSafeFunction<Callbacks, Batch, deliver>;
struct Receiver;
// Handles are local to the JS thread, never addresses passed through JS numbers.
thread_local std::unordered_map<unsigned, std::unique_ptr<Receiver>> receivers;
// Native timer keys must be unique across JS environments.
std::atomic_uint nextId{0};

struct Receiver {
  std::unique_ptr<Channel> channel;
  std::mutex txMutex;
  std::shared_ptr<NativePeriodChannel> periods;
  Dispatch dispatch;
  Callbacks* callbacks;
  std::thread reader;
  unsigned id;
  napi_env env;

  static void cleanup(void* data) {
    auto self = static_cast<Receiver*>(data);
    self->env = nullptr;
    close(self->id);
  }

  static void cleanupPeriods(void* data) {
    static_cast<Receiver*>(data)->periods.reset();
  }

  Receiver(std::unique_ptr<Channel> opened, Napi::Function onFrames, Napi::Function onError)
      : channel(std::move(opened)), id(++nextId), env(onFrames.Env()) {
    auto state = std::make_unique<Callbacks>();
    state->onError = Napi::Persistent(onError);
    dispatch = Dispatch::New(env, onFrames, "ETAS CAN receive", 64, 1, state.get(),
        [](Napi::Env, void*, Callbacks* state) { delete state; });
    callbacks = state.release();
    try {
      if (napi_add_env_cleanup_hook(env, cleanup, this) != napi_ok)
        throw std::runtime_error("Could not register ETAS cleanup");
      reader = std::thread(&Receiver::receive, this);
    } catch (...) {
      napi_remove_env_cleanup_hook(env, cleanup, this);
      dispatch.Release();
      throw;
    }
  }

  ~Receiver() {
    if (env) {
      if (periods) napi_remove_env_cleanup_hook(env, cleanupPeriods, this);
      napi_remove_env_cleanup_hook(env, cleanup, this);
    }
    callbacks->stopped = true;
    periods.reset(); // Fence all periodic writes before releasing the BOA queues.
    reader.join();
    dispatch.Release();
    // The channel (queues, controller and DLL references) is destroyed last.
  }

  double transmit(unsigned id, unsigned flags, const void* data, size_t length) {
    // Single writes and the timer thread share one OCI TX queue. Stamp the
    // submission on the same clock as process.hrtime(), after acquiring it.
    std::lock_guard<std::mutex> lock(txMutex);
    const auto ts = uv_hrtime() / 1000;
    channel->write(id, flags, data, length);
    return static_cast<double>(ts);
  }

  void receive() {
    auto batch = std::make_unique<Batch>();
    while (!callbacks->stopped) {
      try {
        channel->read(batch->frames);
        if (batch->frames.empty()) continue;
      } catch (const std::exception& error) {
        batch->error = error.what();
      }
      const bool failed = !batch->error.empty();
      // Bounded backpressure. A blocking call could deadlock close() if the
      // JS thread were waiting for this thread to join with a full queue.
      while (!callbacks->stopped) {
        auto result = dispatch.NonBlockingCall(batch.get());
        if (result == napi_ok) {
          batch.release();
          break;
        }
        if (result != napi_queue_full) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      if (failed) return;
      batch = std::make_unique<Batch>();
    }
  }
};

class PeriodicBus final : public BusABC {
  Receiver& receiver;
  NativePeriodChannel::Confirm confirm;

 public:
  PeriodicBus(Receiver& owner, NativePeriodChannel::Confirm notify)
      : receiver(owner), confirm(std::move(notify)) {}

  void send(const CanMessage& msg) override {
    const unsigned flags = (msg.extendId ? Extended : 0) | (msg.remoteFrame ? Remote : 0) |
                           (msg.canfd ? FD : 0) | (msg.brs ? BRS : 0);
    const auto ts = receiver.transmit(msg.arbitration_id, flags, msg.data.data(), msg.data.size());
    // Self-reception is disabled. Only a successful enqueue produces OUT.
    confirm(msg, ts);
  }
};

void bindPeriods(const Napi::CallbackInfo& info) {
  if (!info[0].IsNumber() || !info[1].IsObject() ||
      !info[1].As<Napi::Object>().Get("notify").IsFunction())
    throw Napi::TypeError::New(info.Env(), "Invalid ETAS periodic API");
  const auto it = receivers.find(info[0].As<Napi::Number>().Uint32Value());
  if (it == receivers.end()) throw Napi::Error::New(info.Env(), "ETAS channel is closed");
  auto* owner = it->second.get();
  if (owner->periods) throw Napi::Error::New(info.Env(), "ETAS periodic API already bound");
  owner->periods = NativePeriodChannel::bind(
      info, 1, "ETAS:" + std::to_string(owner->id),
      [owner](const CanMessage&, NativePeriodChannel::Confirm confirm) {
        return std::make_unique<PeriodicBus>(*owner, std::move(confirm));
      });
  // Environment hooks run in reverse order. Stop the sender before its
  // notification TSFN is torn down, even on forced worker termination.
  if (napi_add_env_cleanup_hook(info.Env(), Receiver::cleanupPeriods, owner) != napi_ok) {
    owner->periods.reset();
    throw Napi::Error::New(info.Env(), "Could not register ETAS periodic cleanup");
  }
}

// Discovery and opening may involve a hardware search. Neither runs on
// Electron's event loop. JS references are touched only on the JS thread.
class Discovery : public Napi::AsyncWorker {
 public:
  explicit Discovery(Napi::Env env, std::string directory = {})
      : AsyncWorker(env, "ETAS discovery"), deferred(Napi::Promise::Deferred::New(env)),
        framework(std::move(directory)) {}

  Napi::Promise start() {
    auto promise = deferred.Promise();
    Queue();
    return promise;
  }

 protected:
  Napi::Promise::Deferred deferred;
  void OnError(const Napi::Error& error) override { deferred.Reject(error.Value()); }

 private:
  std::string framework;
  std::vector<std::string> devices;
  void Execute() override { devices = enumerate(framework); }
  void OnOK() override {
    auto list = Napi::Array::New(Env(), devices.size());
    for (uint32_t i = 0; i < devices.size(); ++i) list[i] = Napi::String::New(Env(), devices[i]);
    deferred.Resolve(list);
  }
};

class OpenChannel final : public Discovery {
 public:
  explicit OpenChannel(const Napi::CallbackInfo& info)
      : Discovery(info.Env()),
        settings{info[0].As<Napi::String>().Utf8Value(), info[1].As<Napi::Number>().Uint32Value(),
                 info[2].As<Napi::Number>().Uint32Value(), info[3].As<Napi::Number>().Uint32Value(),
                 info[4].As<Napi::Number>().Uint32Value(), info[5].As<Napi::Boolean>().Value(),
                 info[8].As<Napi::String>().Utf8Value(),
                 info.Length() == 10 ? info[9].As<Napi::Number>().Uint32Value() : 1u},
        onFrames(Napi::Persistent(info[6].As<Napi::Function>())),
        onError(Napi::Persistent(info[7].As<Napi::Function>())) {}

 private:
  Settings settings;
  Napi::FunctionReference onFrames, onError;
  std::unique_ptr<Channel> opened;

  void Execute() override { opened = std::make_unique<Channel>(settings); }
  void OnOK() override {
    try {
      auto receiver = std::make_unique<etas::Receiver>(std::move(opened), onFrames.Value(), onError.Value());
      const auto id = receiver->id;
      receivers.emplace(id, std::move(receiver));
      deferred.Resolve(Napi::Number::New(Env(), id));
    } catch (const std::exception& error) {
      deferred.Reject(Napi::Error::New(Env(), error.what()).Value());
    }
  }
};
} // namespace

void send(unsigned channel, unsigned id, unsigned flags, const void* data, size_t length) {
  auto it = receivers.find(channel);
  if (it == receivers.end()) throw std::runtime_error("ETAS channel is closed");
  it->second->transmit(id, flags, data, length);
}

void close(unsigned channel) { receivers.erase(channel); }

Napi::Value getTiming(const Napi::CallbackInfo& info) {
  if (!info[0].IsNumber()) throw Napi::TypeError::New(info.Env(), "Missing ETAS channel");
  const auto it = receivers.find(info[0].As<Napi::Number>().Uint32Value());
  if (it == receivers.end()) return info.Env().Undefined();
  const auto& timing = it->second->channel->timing();
  auto result = Napi::Object::New(info.Env());
  result.Set("requested", timing.requested);
  result.Set("adapted", timing.adapted);
  if (!timing.actual.empty()) result.Set("actual", timing.actual);
  return result;
}
} // namespace etas

void RegisterEtasAsync(Napi::Env env, Napi::Object exports) {
  exports.Set("bindPeriods", Napi::Function::New(env, etas::bindPeriods));
  exports.Set("getTiming", Napi::Function::New(env, etas::getTiming));
  exports.Set("enumerate", Napi::Function::New(env, [](const Napi::CallbackInfo& info) {
    if (!info[0].IsString()) throw Napi::TypeError::New(info.Env(), "Missing ETAS framework path");
    return (new etas::Discovery(info.Env(), info[0].As<Napi::String>().Utf8Value()))->start();
  }));
  exports.Set("open", Napi::Function::New(env, [](const Napi::CallbackInfo& info) {
    if ((info.Length() != 9 && info.Length() != 10) || !info[0].IsString() || !info[1].IsNumber() ||
        !info[2].IsNumber() || !info[3].IsNumber() || !info[4].IsNumber() ||
        (info.Length() == 10 && !info[9].IsNumber()) ||
        !info[5].IsBoolean() || !info[6].IsFunction() || !info[7].IsFunction() || !info[8].IsString())
      throw Napi::TypeError::New(info.Env(), "Invalid ETAS open arguments");
    return (new etas::OpenChannel(info))->start();
  }));
}
