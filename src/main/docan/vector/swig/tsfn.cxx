
#include "napi.h"
#include <chrono>
#include "../../nativePeriod.hpp"
#include <thread>
#include <windows.h>
#include <map>
#include <cstring>
#include "vxlapi.h"

// Vector CAN Bus implementation
class VectorBus : public BusABC {
  public:
    VectorBus(XLportHandle portHandle, XLaccess channelMask, bool canfd) 
      : portHandle_(portHandle), channelMask_(channelMask), canfd_(canfd) {}
    
    void send(const CanMessage& msg) override {
      unsigned int canId = msg.arbitration_id;
      unsigned int flag = 0;      
      if (canfd_) {        
        if (msg.extendId) {
          canId |= XL_CAN_EXT_MSG_ID; 
        }
        // Remote transmission request
        if (msg.remoteFrame) {
          flag |= XL_CAN_TXMSG_FLAG_RTR; 
        }
        // Extended data length
        if (msg.canfd) {
          flag |= XL_CAN_TXMSG_FLAG_EDL;  
          // Bit rate switch
          if (msg.brs) {
            flag |= XL_CAN_TXMSG_FLAG_BRS;  
          }
        }
        // CAN FD message using xlCanTransmitEx
        XLcanTxEvent canTxEvt;
        //clae
        memset(&canTxEvt, 0, sizeof(canTxEvt));
        canTxEvt.tag = XL_CAN_EV_TAG_TX_MSG; 
        canTxEvt.tagData.canMsg.canId = canId;
        canTxEvt.tagData.canMsg.msgFlags = flag;
        // Calculate DLC from data length
        unsigned char dlc = 0;
        if (msg.data.size() <= 8) {
          dlc = msg.data.size();
        } else if (msg.data.size() <= 12) {
          dlc = 9;
        } else if (msg.data.size() <= 16) {
          dlc = 10;
        } else if (msg.data.size() <= 20) {
          dlc = 11;
        } else if (msg.data.size() <= 24) {
          dlc = 12;
        } else if (msg.data.size() <= 32) {
          dlc = 13;
        } else if (msg.data.size() <= 48) {
          dlc = 14;
        } else {
          dlc = 15;
        }        
        canTxEvt.tagData.canMsg.dlc = dlc;
        std::memset(canTxEvt.tagData.canMsg.data, 0, sizeof(canTxEvt.tagData.canMsg.data));                               
        for (size_t i = 0; i < msg.data.size() && i < sizeof(canTxEvt.tagData.canMsg.data); i++) {
          canTxEvt.tagData.canMsg.data[i] = msg.data[i];
        }
        
        unsigned int messageCount = 1;
        unsigned int cntSent = 0;
        const auto status = xlCanTransmitEx(portHandle_, channelMask_, messageCount, &cntSent, &canTxEvt);
        if (status != XL_SUCCESS || cntSent != 1) {
          throw std::runtime_error("xlCanTransmitEx failed: " + std::to_string(status));
        }

      } else {
        // Standard CAN message using xlCanTransmit
        XLevent       xlEvent;
        //clear the event
        memset(&xlEvent, 0, sizeof(xlEvent));
        xlEvent.tag                 = XL_TRANSMIT_MSG;
        canId = msg.arbitration_id;
        if (msg.extendId) {
          canId |= XL_CAN_EXT_MSG_ID; 
        }
        
        unsigned short flag = 0;
        if (msg.remoteFrame) {
          flag |= XL_CAN_MSG_FLAG_REMOTE_FRAME;  
        }
        
        xlEvent.tagData.msg.id = canId;
        xlEvent.tagData.msg.flags = flag;
        
        // Calculate DLC from data length
        unsigned char dlc = (msg.data.size() <= 8) ? msg.data.size() : 8;
        xlEvent.tagData.msg.dlc = dlc;
        
        std::memset(xlEvent.tagData.msg.data, 0, sizeof(xlEvent.tagData.msg.data));
        for (size_t i = 0; i < msg.data.size() && i < sizeof(xlEvent.tagData.msg.data); i++) {
          xlEvent.tagData.msg.data[i] = msg.data[i];
        }
        
        unsigned int cntSent = 1;
        const auto status = xlCanTransmit(portHandle_, channelMask_, &cntSent, &xlEvent);
        if (status != XL_SUCCESS || cntSent != 1) {
          throw std::runtime_error("xlCanTransmit failed: " + std::to_string(status));
        }

      }
    }
    
  private:
    XLportHandle portHandle_;
    XLaccess channelMask_;
    bool canfd_;
  };



// Data structure representing our thread-safe function context
struct TsfnContext {
  std::shared_ptr<NativePeriodChannel> periods;
  std::thread nativeThread;  
  bool closed;                // Flag to signal thread termination
  Napi::ThreadSafeFunction tsfn;
  XLhandle xlHandle;          // Vector handle for notification
  HANDLE stopEvent;
  XLportHandle portHandle;    // Vector port handle
  XLaccess channelMask;
  bool canfd;
};


// Map to store the tsfn context by name
std::map<std::string, TsfnContext *> tsfnContextMap;

// The thread entry point
void threadEntry(TsfnContext *context);
void FinalizerCallback(Napi::Env env, void *finalizeData, TsfnContext *context);


Napi::String JSxlGetErrorString(const Napi::CallbackInfo &info){
  Napi::Env env = info.Env();
  XLstatus status = info[0].As<Napi::Number>().Uint32Value();
  XLstringType errorString = xlGetErrorString(status);
  Napi::String result = Napi::String::New(env, errorString);
  return result;
}
// Creates the thread-safe function and native thread
void CreateTSFN(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  
  // Extract port handle from parameters - directly use Uint64Value
  XLportHandle portHandle = info[0].As<Napi::Number>().Uint32Value();
  Napi::String name = info[1].As<Napi::String>();
  
  // Construct context data
  auto context = new TsfnContext();

  context->portHandle = portHandle;
  context->stopEvent = CreateEvent(NULL, FALSE, FALSE, NULL);
  context->channelMask = static_cast<XLaccess>(info[3].As<Napi::Number>().Int64Value());
  context->canfd = info[4].As<Napi::Boolean>().Value();
  //create handle

  // Set up Vector notification
  XLstatus status = xlSetNotification(portHandle, &context->xlHandle, 1);
  if (status != XL_SUCCESS) {
    char errorText[256];
    // Get error string from Vector API
    XLstringType errorString = xlGetErrorString(status);
    std::snprintf(errorText, sizeof(errorText), "xlSetNotification failed: %s", errorString);
    Napi::Error::New(env, errorText).ThrowAsJavaScriptException();
    CloseHandle(context->stopEvent);
    delete context;
    return;
  }
  
  // Create a new ThreadSafeFunction
  context->tsfn = Napi::ThreadSafeFunction::New(
      env,                          // Environment
      info[2].As<Napi::Function>(), // JS function from caller
      name.Utf8Value().data(),      // Resource name
      0,                            // Max queue size
      1,                            // Initial thread count
      context,                       // Context,
      FinalizerCallback,
      (void *)nullptr               // Finalizer data
  );

  // The LIN binding shares this entry point and omits the CAN API object.
  context->periods = NativePeriodChannel::bind(
      info, 5, name.Utf8Value(), [context](const CanMessage&) {
        return std::make_unique<VectorBus>(context->portHandle, context->channelMask, context->canfd);
      });
  // Start the thread
  context->nativeThread = std::thread(threadEntry, context);
  
  // Store by name
  tsfnContextMap[name.Utf8Value()] = context;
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

// The thread entry point
void threadEntry(TsfnContext *context) {
  HANDLE handles[2] = {context->stopEvent, context->xlHandle};
  while (WaitForMultipleObjects(2, handles, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
    if (context->tsfn.NonBlockingCall() != napi_ok) break;
  }
}

void FinalizerCallback(Napi::Env env, void *finalizeData,
                       TsfnContext *context) {
  
  if (context->nativeThread.joinable()) {
    SetEvent(context->stopEvent);
    context->nativeThread.join();
  }
  // free event
  CloseHandle(context->xlHandle);
  CloseHandle(context->stopEvent);
  // Clean up the context.
  delete context;
}
