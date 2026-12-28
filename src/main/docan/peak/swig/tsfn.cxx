#include "PCAN-ISO-TP_2016.h"
#include "napi.h"
#include "../../nativePeriod.hpp"
#include <chrono>
#include <thread>
#include <windows.h>
#include <map>
#include <cstring>
#include <atomic>
// PEAK CAN Bus implementation using PCAN-ISO-TP_2016 API
class PeakBus : public BusABC {
public:
  PeakBus(cantp_handle handle, bool canfd) : handle_(handle) {
    const auto type = canfd ? PCANTP_MSGTYPE_CANFD : PCANTP_MSGTYPE_CAN;
    const auto status = CANTP_MsgDataAlloc_2016(&frame_, type);
    if (status != PCANTP_STATUS_OK) {
      throw std::runtime_error("CANTP_MsgDataAlloc failed: " + std::to_string(status));
    }
  }

  ~PeakBus() override { CANTP_MsgDataFree_2016(&frame_); }

  void send(const CanMessage& msg) override {
    // Build CAN message type flags
    cantp_can_msgtype msgType = static_cast<cantp_can_msgtype>(0);
    if (msg.extendId) {
      msgType = PCANTP_CAN_MSGTYPE_EXTENDED;
    } else {
      msgType = PCANTP_CAN_MSGTYPE_STANDARD;
    }
    
    if (msg.remoteFrame) {
      msgType |= PCANTP_CAN_MSGTYPE_RTR;
    }
    
    if (msg.canfd) {
      msgType |= PCANTP_CAN_MSGTYPE_FD;
      if (msg.brs) {
        msgType |= PCANTP_CAN_MSGTYPE_BRS;
      }
    }
    
    // Update frame data
    cantp_status status = CANTP_MsgDataInit_2016(
      &frame_,
      msg.arbitration_id,
      msgType,
      static_cast<uint32_t>(msg.data.size()),
      msg.data.data(),
      nullptr  // No ISO-TP addressing for CAN frames
    );
    
    if (status != PCANTP_STATUS_OK) {
      throw std::runtime_error("CANTP_MsgDataInit failed: " + std::to_string(status));
    }

    status = CANTP_Write_2016(handle_, &frame_);
    if (!CANTP_StatusIsOk_2016(status, PCANTP_STATUS_OK, false)) {
      throw std::runtime_error("CANTP_Write failed: " + std::to_string(status));
    }
  }

private:
  cantp_handle handle_;
  cantp_msg frame_{};
};

// Data structure representing our thread-safe function context.
struct TsfnContext {
  std::shared_ptr<NativePeriodChannel> periods;
  // Native thread
  std::thread nativeThread;
  HANDLE rEvent;
  HANDLE stopEvent;
  Napi::ThreadSafeFunction tsfn;
  cantp_handle handle;
  bool canfd;
  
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
  cantp_handle handle = (cantp_handle)info[0].As<Napi::Number>().Uint32Value();
  Napi::String name = info[1].As<Napi::String>();
  // Construct context data
  auto testData = new TsfnContext();
  testData->handle = handle;  // Store the handle
  testData->canfd = info.Length() > 3 ? info[3].As<Napi::Boolean>().Value() : false;  // Store CAN FD capability
  testData->rEvent = CreateEvent(NULL, FALSE, FALSE, NULL);
  testData->stopEvent = CreateEvent(NULL, FALSE, FALSE, NULL);
  cantp_status status =
      CANTP_SetValue_2016(handle, PCANTP_PARAMETER_RECEIVE_EVENT,
                          &(testData->rEvent), sizeof(testData->rEvent));
  if (status != PCANTP_STATUS_OK) {
    char errorText[256];
    CANTP_GetErrorText_2016(status,9, errorText, sizeof(errorText));
    CloseHandle(testData->rEvent);
    CloseHandle(testData->stopEvent);
    delete testData;
    Napi::Error::New(env, errorText).ThrowAsJavaScriptException();
    return;
  }
  testData->periods = NativePeriodChannel::bind(
      info, 4, name.Utf8Value(), [testData](const CanMessage& msg) {
        if (msg.canfd && !testData->canfd) {
          throw std::invalid_argument("CAN FD not enabled on the channel");
        }
        return std::make_unique<PeakBus>(testData->handle, msg.canfd);
      });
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
  auto it = tsfnContextMap.find(name.Utf8Value());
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
  HANDLE handles[2] = {context->stopEvent, context->rEvent};
  while (WaitForMultipleObjects(2, handles, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
    if (context->tsfn.NonBlockingCall() != napi_ok) break;
  }
  // Release the thread-safe function. This decrements the internal thread
  // count, and will perform finalization since the count will reach 0.
}

void FinalizerCallback(Napi::Env env, void *finalizeData,
                       TsfnContext *context) {
  
  if (context->nativeThread.joinable()) {
    SetEvent(context->stopEvent);
    context->nativeThread.join();
  }
  // free event
  CloseHandle(context->rEvent);
  CloseHandle(context->stopEvent);
  // Clean up the context.
  delete context;
}
