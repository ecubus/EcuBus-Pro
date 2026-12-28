#include "canlib.h"
#include "napi.h"
#include "../../nativePeriod.hpp"
#include <chrono>
#include <thread>
#include <windows.h>
#include <map>
#include <cstring>

struct KvaserTxChannel {
  int channel = -1;
  bool canfd = false;
  CanHandle handle = -1;
  unsigned int users = 0;
};

// Kvaser CAN Bus implementation
class KvaserBus : public BusABC {
public:
  explicit KvaserBus(KvaserTxChannel& tx) : tx_(tx) {}

  // CANlib handles are thread-affine. All tasks on this channel use the
  // same scheduler thread, so one extra handle suffices irrespective of count.
  void onStart() override {
    if (tx_.users == 0) {
      const int flags = canOPEN_ACCEPT_VIRTUAL | canOPEN_NO_INIT_ACCESS |
                        (tx_.canfd ? canOPEN_CAN_FD : 0);
      const CanHandle handle = canOpenChannel(tx_.channel, flags);
      if (handle < 0) {
        throw std::runtime_error("canOpenChannel failed: " + std::to_string(handle));
      }
      const canStatus status = canBusOn(handle);
      if (status != canOK) {
        canClose(handle);
        throw std::runtime_error("canBusOn failed: " + std::to_string(status));
      }
      tx_.handle = handle;
    }
    ++tx_.users;
    active_ = true;
  }

  bool startHardware(const CanMessage& msg, uint64_t periodUs) override {
    // CANlib takes an unsigned microsecond interval. Unsupported models and
    // exhausted object buffers keep using the channel's software scheduler.
    if (!periodUs || periodUs > (std::numeric_limits<unsigned int>::max)() ||
        !validLength(msg)) return false;

    buffer_ = canObjBufAllocate(tx_.handle, canOBJBUF_TYPE_PERIODIC_TX);
    if (buffer_ < 0) return false;

    if (writeBuffer(msg) != canOK ||
        canObjBufSetPeriod(tx_.handle, buffer_, static_cast<unsigned int>(periodUs)) != canOK) {
      canObjBufFree(tx_.handle, buffer_);
      buffer_ = -1;
      return false;
    }
    if (canObjBufEnable(tx_.handle, buffer_) != canOK) {
      // Never start a second sender if an enable request may have reached
      // the device and neither cancellation nor deallocation succeeded.
      if (!releaseBuffer()) {
        throw std::runtime_error("Cannot confirm Kvaser object buffer shutdown");
      }
      return false;
    }
    // CANlib does not generate a local TXACK for board-generated messages.
    return true;
  }

  void updateHardware(const CanMessage& msg) override {
    if (buffer_ < 0 || !validLength(msg)) {
      throw std::runtime_error("Invalid Kvaser object buffer update");
    }
    const auto status = writeBuffer(msg);
    if (status != canOK) {
      throw std::runtime_error("canObjBufWrite failed: " + std::to_string(status));
    }
  }

  void onStop() override {
    if (!active_) return;
    active_ = false;
    const bool stopped = buffer_ < 0 || releaseBuffer();
    if (--tx_.users == 0) {
      canBusOff(tx_.handle);
      canClose(tx_.handle);
      tx_.handle = -1;
    }
    if (!stopped) throw std::runtime_error("Cannot confirm Kvaser object buffer shutdown");
  }

  void send(const CanMessage& msg) override {
    const canStatus status = canWrite(
      tx_.handle,
      msg.arbitration_id,
      const_cast<uint8_t*>(msg.data.data()),
      static_cast<unsigned int>(msg.data.size()),
      flags(msg)
    );
    if (status != canOK) {
      throw std::runtime_error("canWrite failed: " + std::to_string(status));
    }
  }

private:
  static unsigned int flags(const CanMessage& msg) {
    unsigned int flag = msg.extendId ? canMSG_EXT : canMSG_STD;
    if (msg.remoteFrame) flag |= canMSG_RTR;
    if (msg.canfd) flag |= canFDMSG_FDF | (msg.brs ? canFDMSG_BRS : 0);
    return flag;
  }

  static bool validLength(const CanMessage& msg) {
    const auto n = msg.data.size();
    return n <= 8 || (msg.canfd && (n == 12 || n == 16 || n == 20 || n == 24 ||
                                    n == 32 || n == 48 || n == 64));
  }

  canStatus writeBuffer(const CanMessage& msg) const {
    return canObjBufWrite(tx_.handle, buffer_, static_cast<int>(msg.arbitration_id),
                          const_cast<uint8_t*>(msg.data.data()),
                          static_cast<unsigned int>(msg.data.size()), flags(msg));
  }

  bool releaseBuffer() {
    const auto disabled = canObjBufDisable(tx_.handle, buffer_);
    const auto freed = canObjBufFree(tx_.handle, buffer_);
    if (freed == canOK) buffer_ = -1;
    return disabled == canOK || freed == canOK;
  }

  int buffer_ = -1;
  KvaserTxChannel& tx_;
  bool active_ = false;
};

// Data structure representing our thread-safe function context.
struct TsfnContext {
  std::shared_ptr<NativePeriodChannel> periods;
  // Native thread
  std::thread nativeThread;
  HANDLE rEvent;
  HANDLE stopEvent;
  // Set by JavaScript after canRead() returns canERR_NOMSG.
  // CANlib will not signal rEvent again until that drain has happened.
  HANDLE drainedEvent;
  Napi::ThreadSafeFunction tsfn;
  KvaserTxChannel tx;
};

//a std::map store the tsfn context
std::map<std::string, TsfnContext *> tsfnContextMap;

// The thread entry point. This takes as its arguments the specific
// threadsafe-function context created inside the main thread.
void threadEntry(TsfnContext *context);

// The thread-safe function finalizer callback. This callback executes
// at destruction of thread-safe function, taking as arguments the finalizer
// data and threadsafe-function context.
void FinalizerCallback(Napi::Env env, void *finalizeData, TsfnContext *context);

// Exported JavaScript function. Creates the thread-safe function and native
// thread. Promise is resolved in the thread-safe function's finalizer.
void CreateTSFN(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  CanHandle handle = (CanHandle)info[0].As<Napi::Number>().Uint32Value();
  Napi::String name = info[1].As<Napi::String>();
  // Construct context data
  auto testData = new TsfnContext();
  canStatus status= canIoCtl(handle,canIOCTL_GET_EVENTHANDLE,&testData->rEvent,sizeof(testData->rEvent));
   if (canOK != status) {
    char errorText[256];
    delete testData;
    canGetErrorText(status,errorText, sizeof(errorText));
    Napi::Error::New(env, errorText).ThrowAsJavaScriptException();
    return;
  }
  testData->stopEvent = CreateEvent(NULL, TRUE, FALSE, NULL);
  testData->drainedEvent = CreateEvent(NULL, TRUE, FALSE, NULL);
 
  if (info.Length() > 5 && info[5].IsObject()) {
    testData->tx.channel = info[3].As<Napi::Number>().Int32Value();
    testData->tx.canfd = info[4].As<Napi::Boolean>().Value();
    testData->periods = NativePeriodChannel::bind(
        info, 5, name.Utf8Value(), [testData](const CanMessage&) {
          return std::make_unique<KvaserBus>(testData->tx);
        });
  }
  // Create a new ThreadSafeFunction.
  testData->tsfn = Napi::ThreadSafeFunction::New(
      env,                          // Environment
      info[2].As<Napi::Function>(), // JS function from caller
      name.Utf8Value().data(),      // Resource name
      0,                            // Max queue size (0 = unlimited).
      1,                            // Initial thread count
      testData,                     // Context,
      FinalizerCallback,            // Finalizer
      (void *)nullptr               // Finalizer data
  );
  testData->nativeThread = std::thread(threadEntry, testData);
  //store by name
  tsfnContextMap[name.Utf8Value()] = testData;
}

void FreeTSFN(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  Napi::String name = info[0].As<Napi::String>();
  std::string nameStr = name.Utf8Value();
  
  // Clean up tsfn context
  auto it = tsfnContextMap.find(nameStr);
  if (it != tsfnContextMap.end()) {
    TsfnContext *context = it->second;
    context->periods.reset();
    SetEvent(context->stopEvent);
    // The SDK notification handle must remain valid until the reader exits.
    context->nativeThread.join();
    // Release the thread-safe function. This decrements the internal thread
    // count, and will perform finalization since the count will reach 0.
    context->tsfn.Release();
    tsfnContextMap.erase(it);
  }
}

// The thread entry point. This takes as its arguments the specific
// threadsafe-function context created inside the main thread.
void threadEntry(TsfnContext *context) {
  DWORD result;
  HANDLE handles[2] = {context->stopEvent, context->rEvent};
  HANDLE drainedHandles[2] = {context->stopEvent, context->drainedEvent};
  while (1) {
    result = WaitForMultipleObjects(2, handles, FALSE, INFINITE);
    if (result != WAIT_OBJECT_0 + 1) {
      break;
    }
    // Do not wait for the next driver event until JavaScript has drained canRead().
    ResetEvent(context->drainedEvent);
    context->tsfn.BlockingCall();
    result = WaitForMultipleObjects(2, drainedHandles, FALSE, INFINITE);
    if (result != WAIT_OBJECT_0 + 1) {
      break;
    }
  }
  // Release the thread-safe function. This decrements the internal thread
  // count, and will perform finalization since the count will reach 0.
}

void SignalReadDrained(const Napi::CallbackInfo &info) {
  if (info.Length() < 1 || !info[0].IsString()) {
    return;
  }
  std::string name = info[0].As<Napi::String>().Utf8Value();
  auto it = tsfnContextMap.find(name);
  if (it != tsfnContextMap.end()) {
    SetEvent(it->second->drainedEvent);
  }
}

void FinalizerCallback(Napi::Env env, void *finalizeData,
                       TsfnContext *context) {
  
  if (context->nativeThread.joinable()) {
    SetEvent(context->stopEvent);
    context->nativeThread.join();
  }
  // free event
  // CloseHandle(context->rEvent);
  CloseHandle(context->stopEvent);
  CloseHandle(context->drainedEvent);
  // Clean up the context.
  delete context;
}
