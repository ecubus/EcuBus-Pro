#include <napi.h>

#include <algorithm>
#include <atomic>
#include <cstring>
#include <memory>
#include <string>
#include <thread>
#include <utility>

#include "mycan.h"

namespace {

constexpr int kCommandTimeoutMs = 1500;
constexpr int kSendTimeoutMs = 2000;
constexpr int kMaxDevices = 16;

struct DeviceHandle {
  mycan_device_t* dev = nullptr;

  ~DeviceHandle() {
    if (dev) mycan_close(dev);
  }
};

struct EventData {
  enum Kind : uint8_t { kRx, kStatus, kError, kDisconnect };
  Kind kind = kDisconnect;
  uint8_t channel = 0;
  uint32_t id = 0;
  uint8_t flags = 0;
  uint8_t len = 0;
  uint8_t data[MYCAN_MAX_DATA] = {};
  uint64_t timestamp = 0;
  mycan_status_t status = {};
  uint8_t seq = 0;
  uint16_t arg = 0;
};

const char* ErrorText(int rc) {
  switch (rc) {
    case MYCAN_OK:
      return "ok";
    case -MYCAN_ERR_CMD:
      return "command rejected";
    case -MYCAN_ERR_CHANNEL:
      return "invalid channel";
    case -MYCAN_ERR_ARG:
      return "invalid argument";
    case -MYCAN_ERR_BUSY:
      return "device busy";
    case -MYCAN_ERR_STATE:
      return "invalid state";
    case -MYCAN_ERR_RUNTIME:
      return "runtime error";
    case -MYCAN_ERR_PAYLOAD:
      return "invalid payload";
    case -100:
      return "USB transport error";
    case -101:
      return "command timeout";
    case -102:
      return "protocol mismatch";
    case -103:
      return "event queue overflow";
    default:
      return "MYCAN error";
  }
}

std::string ErrorMessage(int rc, const char* context) {
  return std::string("MYCAN ") + context + " failed: " + ErrorText(rc) + " (" + std::to_string(rc) +
         ")";
}

uint32_t GetU32(const Napi::Object& obj, const char* key, uint32_t max_value) {
  Napi::Value value = obj.Get(key);
  if (!value.IsNumber()) {
    throw Napi::TypeError::New(obj.Env(), std::string("MYCAN timing field '") + key +
                                             "' must be a number");
  }
  double raw = value.As<Napi::Number>().DoubleValue();
  if (raw < 0 || raw > static_cast<double>(max_value) || raw != static_cast<double>(static_cast<uint32_t>(raw))) {
    throw Napi::RangeError::New(obj.Env(), std::string("MYCAN timing field '") + key +
                                               "' is out of range");
  }
  return static_cast<uint32_t>(raw);
}

void DispatchEvent(Napi::Env env, Napi::Function callback, EventData* event) {
  Napi::HandleScope scope(env);
  Napi::Object obj = Napi::Object::New(env);
  switch (event->kind) {
    case EventData::kRx:
      obj.Set("kind", "RX");
      obj.Set("channel", Napi::Number::New(env, event->channel));
      obj.Set("id", Napi::Number::New(env, event->id));
      obj.Set("flags", Napi::Number::New(env, event->flags));
      obj.Set("data", Napi::Buffer<uint8_t>::Copy(env, event->data, event->len));
      obj.Set("timestamp", Napi::Number::New(env, static_cast<double>(event->timestamp)));
      break;
    case EventData::kStatus:
      obj.Set("kind", "STATUS");
      obj.Set("channel", Napi::Number::New(env, event->channel));
      obj.Set("state", Napi::Number::New(env, event->status.state));
      obj.Set("txErr", Napi::Number::New(env, event->status.tx_err));
      obj.Set("rxErr", Napi::Number::New(env, event->status.rx_err));
      obj.Set("lec", Napi::Number::New(env, event->status.lec));
      obj.Set("dlec", Napi::Number::New(env, event->status.dlec));
      obj.Set("txMsgs", Napi::Number::New(env, event->status.tx_msgs));
      obj.Set("rxMsgs", Napi::Number::New(env, event->status.rx_msgs));
      obj.Set("txErrs", Napi::Number::New(env, event->status.tx_errs));
      obj.Set("rxOvfs", Napi::Number::New(env, event->status.rx_ovfs));
      break;
    case EventData::kError:
      obj.Set("kind", "ERROR");
      obj.Set("channel", Napi::Number::New(env, event->channel));
      obj.Set("seq", Napi::Number::New(env, event->seq));
      obj.Set("arg", Napi::Number::New(env, event->arg));
      obj.Set("data", Napi::Buffer<uint8_t>::Copy(env, event->data, event->len));
      obj.Set("message", event->arg == 103 ? "event_queue_overflow" : "host_error");
      break;
    case EventData::kDisconnect:
      obj.Set("kind", "DISCONNECT");
      break;
  }
  try {
    callback.Call({obj});
  } catch (const std::exception&) {
    // Ignore JavaScript listener exceptions so the reader thread keeps running.
  }
  delete event;
}

class PromiseWorker : public Napi::AsyncWorker {
 public:
  PromiseWorker(Napi::Env env, std::shared_ptr<DeviceHandle> handle, const char* name)
      : Napi::AsyncWorker(env, name), deferred_(env), handle_(std::move(handle)) {}

  Napi::Promise Promise() const { return deferred_.Promise(); }

 protected:
  void OnError(const Napi::Error& error) override { deferred_.Reject(error.Value()); }

  void RejectCode(int rc, const char* context) {
    Napi::Error error = Napi::Error::New(Env(), ErrorMessage(rc, context));
    error.Value().As<Napi::Object>().Set("code", Napi::Number::New(Env(), rc));
    deferred_.Reject(error.Value());
  }

  Napi::Promise::Deferred deferred_;
  std::shared_ptr<DeviceHandle> handle_;
};

class StartWorker final : public PromiseWorker {
 public:
  StartWorker(Napi::Env env, std::shared_ptr<DeviceHandle> handle, uint8_t channel,
              uint16_t flags, mycan_timing_t timing)
      : PromiseWorker(env, std::move(handle), "mycan_start"),
        channel_(channel),
        flags_(flags),
        timing_(timing) {}

  void Execute() override {
    rc_ = mycan_start(handle_->dev, channel_, flags_, &timing_, kCommandTimeoutMs);
  }

  void OnOK() override {
    if (rc_ != MYCAN_OK) {
      RejectCode(rc_, "start");
      return;
    }
    deferred_.Resolve(Env().Undefined());
  }

 private:
  uint8_t channel_;
  uint16_t flags_;
  mycan_timing_t timing_;
  int rc_ = MYCAN_OK;
};

class StopWorker final : public PromiseWorker {
 public:
  StopWorker(Napi::Env env, std::shared_ptr<DeviceHandle> handle, uint8_t channel)
      : PromiseWorker(env, std::move(handle), "mycan_stop"), channel_(channel) {}

  void Execute() override {
    rc_ = mycan_stop(handle_->dev, channel_, kCommandTimeoutMs);
  }

  void OnOK() override {
    if (rc_ != MYCAN_OK) {
      RejectCode(rc_, "stop");
      return;
    }
    deferred_.Resolve(Env().Undefined());
  }

 private:
  uint8_t channel_;
  int rc_ = MYCAN_OK;
};

class SendWorker final : public PromiseWorker {
 public:
  SendWorker(Napi::Env env, std::shared_ptr<DeviceHandle> handle, uint8_t channel,
             mycan_frame_t frame)
      : PromiseWorker(env, std::move(handle), "mycan_send"), channel_(channel), frame_(frame) {}

  void Execute() override {
    rc_ = mycan_send_timestamp(handle_->dev, channel_, &frame_, &timestamp_, kSendTimeoutMs);
  }

  void OnOK() override {
    if (rc_ != MYCAN_OK) {
      RejectCode(rc_, "send");
      return;
    }
    deferred_.Resolve(Napi::Number::New(Env(), static_cast<double>(timestamp_)));
  }

 private:
  uint8_t channel_;
  mycan_frame_t frame_;
  uint64_t timestamp_ = 0;
  int rc_ = MYCAN_OK;
};

class StatusWorker final : public PromiseWorker {
 public:
  StatusWorker(Napi::Env env, std::shared_ptr<DeviceHandle> handle, uint8_t channel)
      : PromiseWorker(env, std::move(handle), "mycan_status"), channel_(channel) {}

  void Execute() override {
    rc_ = mycan_get_status(handle_->dev, channel_, &status_, kCommandTimeoutMs);
  }

  void OnOK() override {
    if (rc_ != MYCAN_OK) {
      RejectCode(rc_, "status");
      return;
    }
    Napi::Env env = Env();
    Napi::Object obj = Napi::Object::New(env);
    obj.Set("state", Napi::Number::New(env, status_.state));
    obj.Set("txErr", Napi::Number::New(env, status_.tx_err));
    obj.Set("rxErr", Napi::Number::New(env, status_.rx_err));
    obj.Set("lec", Napi::Number::New(env, status_.lec));
    obj.Set("dlec", Napi::Number::New(env, status_.dlec));
    obj.Set("txMsgs", Napi::Number::New(env, status_.tx_msgs));
    obj.Set("rxMsgs", Napi::Number::New(env, status_.rx_msgs));
    obj.Set("txErrs", Napi::Number::New(env, status_.tx_errs));
    obj.Set("rxOvfs", Napi::Number::New(env, status_.rx_ovfs));
    deferred_.Resolve(obj);
  }

 private:
  uint8_t channel_;
  mycan_status_t status_ = {};
  int rc_ = MYCAN_OK;
};

class FilterWorker final : public PromiseWorker {
 public:
  FilterWorker(Napi::Env env, std::shared_ptr<DeviceHandle> handle, uint8_t channel,
               bool extended, uint32_t id, uint32_t mask)
      : PromiseWorker(env, std::move(handle), "mycan_filter"),
        channel_(channel),
        extended_(extended),
        id_(id),
        mask_(mask) {}

  void Execute() override {
    rc_ = mycan_set_filter(handle_->dev, channel_, extended_ ? 1 : 0, id_, mask_,
                           kCommandTimeoutMs);
  }

  void OnOK() override {
    if (rc_ != MYCAN_OK) {
      RejectCode(rc_, "filter");
      return;
    }
    deferred_.Resolve(Env().Undefined());
  }

 private:
  uint8_t channel_;
  bool extended_;
  uint32_t id_;
  uint32_t mask_;
  int rc_ = MYCAN_OK;
};

class MycanDevice final : public Napi::ObjectWrap<MycanDevice> {
 public:
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    exports.Set("listDevices", Napi::Function::New(env, ListDevices));
    Napi::Function func = DefineClass(
        env, "MycanDevice",
        {
            InstanceMethod("start", &MycanDevice::Start),
            InstanceMethod("stop", &MycanDevice::Stop),
            InstanceMethod("send", &MycanDevice::Send),
            InstanceMethod("status", &MycanDevice::Status),
            InstanceMethod("filter", &MycanDevice::Filter),
            InstanceMethod("close", &MycanDevice::Close),
        });
    exports.Set("MycanDevice", func);
    return exports;
  }

  explicit MycanDevice(const Napi::CallbackInfo& info) : ObjectWrap<MycanDevice>(info) {
    Napi::Env env = info.Env();
    if (info.Length() < 2 || !info[0].IsString() || !info[1].IsFunction()) {
      throw Napi::TypeError::New(env, "MycanDevice(path, onEvent) requires a path and callback");
    }
    const std::string path = info[0].As<Napi::String>().Utf8Value();

    mycan_dev_info_t devices[kMaxDevices];
    int count = mycan_list(devices, kMaxDevices);
    if (count < 0) count = 0;
    if (count > kMaxDevices) count = kMaxDevices;
    int index = -1;
    for (int i = 0; i < count; ++i) {
      if (path == devices[i].path) {
        index = i;
        break;
      }
    }
    if (index < 0) {
      throw Napi::Error::New(env, "MYCAN device not found: " + path);
    }

    auto handle = std::make_shared<DeviceHandle>();
    handle->dev = mycan_open(index);
    if (!handle->dev) {
      throw Napi::Error::New(env, "Failed to open MYCAN device: " + path);
    }
    handle_ = std::move(handle);

    tsfn_ = Napi::ThreadSafeFunction::New(env, info[1].As<Napi::Function>(), "MYCAN events", 0,
                                          1);
    tsfn_.Unref(env);
    closing_.store(false);
    closed_.store(false);
    reader_ = std::thread([this] { ReaderLoop(); });
  }

  ~MycanDevice() override { CloseInternal(); }

 private:
  static Napi::Value ListDevices(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    mycan_dev_info_t devices[kMaxDevices];
    int count = mycan_list(devices, kMaxDevices);
    if (count < 0) count = 0;
    if (count > kMaxDevices) count = kMaxDevices;
    Napi::Array result = Napi::Array::New(env, count);
    for (int i = 0; i < count; ++i) {
      Napi::Object item = Napi::Object::New(env);
      item.Set("path", Napi::String::New(env, devices[i].path));
      item.Set("hardwareId", Napi::String::New(env, devices[i].hardware_id));
      result.Set(i, item);
    }
    return result;
  }

  static uint8_t CheckChannel(const Napi::CallbackInfo& info, size_t index) {
    if (info.Length() <= index || !info[index].IsNumber()) {
      throw Napi::TypeError::New(info.Env(), "MYCAN channel must be a number");
    }
    double value = info[index].As<Napi::Number>().DoubleValue();
    if (value < 0 || value > 1 || value != static_cast<double>(static_cast<uint8_t>(value))) {
      throw Napi::RangeError::New(info.Env(), "MYCAN channel must be 0 or 1");
    }
    return static_cast<uint8_t>(value);
  }

  void CheckOpen() const {
    if (closed_.load()) {
      throw Napi::Error::New(Env(), "MYCAN device is closed");
    }
  }

  Napi::Value Start(const Napi::CallbackInfo& info) {
    CheckOpen();
    Napi::Env env = info.Env();
    if (info.Length() < 3 || !info[1].IsNumber() || !info[2].IsObject()) {
      throw Napi::TypeError::New(env, "start(channel, flags, timing)");
    }
    uint8_t channel = CheckChannel(info, 0);
    double raw_flags = info[1].As<Napi::Number>().DoubleValue();
    if (raw_flags < 0 || raw_flags > 0xffff ||
        raw_flags != static_cast<double>(static_cast<uint16_t>(raw_flags))) {
      throw Napi::RangeError::New(env, "MYCAN start flags are out of range");
    }
    uint32_t flags = static_cast<uint32_t>(raw_flags);
    Napi::Object timing = info[2].As<Napi::Object>();
    mycan_timing_t t = {};
    t.nominal_bitrate = GetU32(timing, "nominal", 0xffffffffu);
    t.nominal_sample_permille = static_cast<uint16_t>(GetU32(timing, "nominalSample", 0xffffu));
    t.nominal_sjw_permille = static_cast<uint16_t>(GetU32(timing, "nominalSjw", 0xffffu));
    t.data_bitrate = GetU32(timing, "data", 0xffffffffu);
    t.data_sample_permille = static_cast<uint16_t>(GetU32(timing, "dataSample", 0xffffu));
    t.data_sjw_permille = static_cast<uint16_t>(GetU32(timing, "dataSjw", 0xffffu));

    auto* worker = new StartWorker(env, handle_, channel, static_cast<uint16_t>(flags), t);
    Napi::Promise promise = worker->Promise();
    worker->Queue();
    return promise;
  }

  Napi::Value Stop(const Napi::CallbackInfo& info) {
    CheckOpen();
    uint8_t channel = CheckChannel(info, 0);
    auto* worker = new StopWorker(info.Env(), handle_, channel);
    Napi::Promise promise = worker->Promise();
    worker->Queue();
    return promise;
  }

  Napi::Value Send(const Napi::CallbackInfo& info) {
    CheckOpen();
    Napi::Env env = info.Env();
    if (info.Length() < 4 || !info[1].IsNumber() || !info[2].IsNumber() || !info[3].IsBuffer()) {
      throw Napi::TypeError::New(env, "send(channel, id, flags, data)");
    }
    uint8_t channel = CheckChannel(info, 0);
    double raw_id = info[1].As<Napi::Number>().DoubleValue();
    double raw_flags = info[2].As<Napi::Number>().DoubleValue();
    if (raw_id < 0 || raw_id > 0x1fffffff || raw_id != static_cast<double>(static_cast<uint32_t>(raw_id))) {
      throw Napi::RangeError::New(env, "MYCAN CAN ID is out of range");
    }
    if (raw_flags < 0 || raw_flags > 0x1f ||
        raw_flags != static_cast<double>(static_cast<uint8_t>(raw_flags))) {
      throw Napi::RangeError::New(env, "MYCAN frame flags are out of range");
    }
    auto data = info[3].As<Napi::Buffer<uint8_t>>();
    if (data.Length() > MYCAN_MAX_DATA) {
      throw Napi::RangeError::New(env, "MYCAN payload exceeds 64 bytes");
    }
    mycan_frame_t frame = {};
    frame.id = static_cast<uint32_t>(raw_id);
    frame.flags = static_cast<uint8_t>(raw_flags);
    frame.len = static_cast<uint8_t>(data.Length());
    if (data.Length() > 0) std::memcpy(frame.data, data.Data(), data.Length());
    auto* worker = new SendWorker(env, handle_, channel, frame);
    Napi::Promise promise = worker->Promise();
    worker->Queue();
    return promise;
  }

  Napi::Value Status(const Napi::CallbackInfo& info) {
    CheckOpen();
    uint8_t channel = CheckChannel(info, 0);
    auto* worker = new StatusWorker(info.Env(), handle_, channel);
    Napi::Promise promise = worker->Promise();
    worker->Queue();
    return promise;
  }

  Napi::Value Filter(const Napi::CallbackInfo& info) {
    CheckOpen();
    Napi::Env env = info.Env();
    if (info.Length() < 4 || !info[1].IsBoolean() || !info[2].IsNumber() || !info[3].IsNumber()) {
      throw Napi::TypeError::New(env, "filter(channel, extended, id, mask)");
    }
    uint8_t channel = CheckChannel(info, 0);
    bool extended = info[1].As<Napi::Boolean>().Value();
    double raw_id = info[2].As<Napi::Number>().DoubleValue();
    double raw_mask = info[3].As<Napi::Number>().DoubleValue();
    if (raw_id < 0 || raw_id > 0x1fffffff || raw_id != static_cast<double>(static_cast<uint32_t>(raw_id)) ||
        raw_mask < 0 || raw_mask > 0x1fffffff ||
        raw_mask != static_cast<double>(static_cast<uint32_t>(raw_mask))) {
      throw Napi::RangeError::New(env, "MYCAN filter id/mask is out of range");
    }
    auto* worker = new FilterWorker(env, handle_, channel, extended,
                                    static_cast<uint32_t>(raw_id),
                                    static_cast<uint32_t>(raw_mask));
    Napi::Promise promise = worker->Promise();
    worker->Queue();
    return promise;
  }

  void Close(const Napi::CallbackInfo&) { CloseInternal(); }

  void CloseInternal() {
    bool expected = false;
    if (!closed_.compare_exchange_strong(expected, true)) return;
    closing_.store(true);
    if (reader_.joinable()) reader_.join();
    if (tsfn_) {
      tsfn_.Release();
      tsfn_ = Napi::ThreadSafeFunction();
    }
    handle_.reset();
  }

  void Emit(EventData* event) {
    if (closing_.load()) {
      delete event;
      return;
    }
    napi_status status = tsfn_.NonBlockingCall(event, DispatchEvent);
    if (status != napi_ok) delete event;
  }

  void EmitDisconnect() {
    auto* event = new EventData();
    event->kind = EventData::kDisconnect;
    Emit(event);
  }

  void EmitQueueOverflow() {
    auto* event = new EventData();
    event->kind = EventData::kError;
    event->arg = 103;
    Emit(event);
  }

  void ReaderLoop() {
    while (!closing_.load()) {
      mycan_event_t ev = {};
      int rc = mycan_wait_event(handle_->dev, &ev, 100);
      if (rc == 0) continue;
      if (rc == -1) {
        if (!closing_.load()) EmitDisconnect();
        break;
      }
      if (rc == -103) {
        EmitQueueOverflow();
        continue;
      }
      if (rc != 1) continue;

      if (ev.type == MYCAN_EVT_RX) {
        mycan_frame_t frame = {};
        if (mycan_parse_rx(&ev, &frame) != 0) continue;
        auto* event = new EventData();
        event->kind = EventData::kRx;
        event->channel = frame.channel;
        event->id = frame.id;
        event->flags = frame.flags;
        event->len = frame.len > MYCAN_MAX_DATA ? MYCAN_MAX_DATA : frame.len;
        if (event->len > 0) std::memcpy(event->data, frame.data, event->len);
        event->timestamp = frame.timestamp_us;
        Emit(event);
      } else if (ev.type == MYCAN_EVT_STATUS && ev.len == sizeof(mycan_status_t)) {
        auto* event = new EventData();
        event->kind = EventData::kStatus;
        event->channel = ev.channel;
        std::memcpy(&event->status, ev.data, sizeof(mycan_status_t));
        Emit(event);
      } else if (ev.type == MYCAN_EVT_ERROR) {
        auto* event = new EventData();
        event->kind = EventData::kError;
        event->channel = ev.channel;
        event->seq = ev.seq;
        event->arg = ev.arg;
        event->len = ev.len > MYCAN_MAX_DATA ? MYCAN_MAX_DATA : static_cast<uint8_t>(ev.len);
        if (event->len > 0) std::memcpy(event->data, ev.data, event->len);
        Emit(event);
      }
    }
  }

  std::shared_ptr<DeviceHandle> handle_;
  Napi::ThreadSafeFunction tsfn_;
  std::thread reader_;
  std::atomic<bool> closing_{false};
  std::atomic<bool> closed_{false};
};

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  return MycanDevice::Init(env, exports);
}

}  // namespace

NODE_API_MODULE(mycan, Init)
