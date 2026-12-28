#include "usb2can.h"
#include "usb2canfd.h"
#include "napi.h"
#include <chrono>
#include <thread>
#include <windows.h>
#include <map>
#include <cstring>
#include <queue>
#include <mutex>
#include <condition_variable>
#include "concurrentqueue.h"
#include "blockconcurrentqueue.h"
#include "../../nativePeriod.hpp"
// Data structure representing our thread-safe function context.
struct TxMessage {
    int devHandle;
    uint8_t canIndex;
    bool isCanFd;
    uint32_t cnt;  // 添加发送计数字段
    union {
        CAN_MSG canMsg;
        CANFD_MSG canfdMsg;
    };
};

// 定义队列节点结构
struct TxQueueEntry {
    SLIST_ENTRY ItemEntry;
    TxMessage msg;
};

struct TxResult {
    uint32_t id;      // 发送计数
    uint64_t timestamp;// 时间戳
    int result;        // 发送结果
};

// 1. 首先定义完整的 TsfnContext 结构体
struct TsfnContext {
    std::atomic<bool> closed{false};
    bool isCanFd;
    int DevHandle;
    uint8_t CanIndex;
    
    // 接收线程相关
    std::thread rxThread;
    Napi::ThreadSafeFunction tsfn;
    CAN_MSG canMsg;
    CANFD_MSG canfdMsg;

    // 错误监控线程相关
    std::thread errorThread;
    Napi::ThreadSafeFunction tserror;
    union {
        CAN_STATUS canStatus;
        CANFD_BUS_ERROR canfdError;
    } statusData;

    // 发送线程相关
    std::thread txThread;
    Napi::ThreadSafeFunction txtsfn;
    moodycamel::BlockingConcurrentQueue<TxMessage> txQueue{10000};  // 使用阻塞队列
    std::mutex txMutex;
    std::shared_ptr<NativePeriodChannel> periods;
};

// A periodic frame competes only with the write in progress, never with an
// entire backlog of frames waiting in the ordinary TX queue.
static TxResult transmit(TsfnContext& context, TxMessage& msg) {
    TxResult result{};
    result.id = msg.cnt;
    std::lock_guard<std::mutex> lock(context.txMutex);
    if (msg.isCanFd) {
        auto& frame = msg.canfdMsg;
        frame.TimeStamp = frame.TimeStampHigh = 0;
        result.result = CANFD_SendMsg(msg.devHandle, msg.canIndex, &frame, 1);
        result.timestamp = (static_cast<uint64_t>(frame.TimeStampHigh) << 32) | frame.TimeStamp;
    } else {
        auto& frame = msg.canMsg;
        frame.TimeStamp = frame.TimeStampHigh = 0;
        result.result = CAN_SendMsg(msg.devHandle, msg.canIndex, &frame, 1);
        result.timestamp = (static_cast<uint64_t>(frame.TimeStampHigh) << 32) | frame.TimeStamp;
    }
    return result;
}

class ToomossBus final : public BusABC {
    TsfnContext& context_;
    NativePeriodChannel::Confirm confirm_;
public:
    ToomossBus(TsfnContext& context, NativePeriodChannel::Confirm confirm)
        : context_(context), confirm_(std::move(confirm)) {}

    void send(const CanMessage& msg) override {
        TxMessage tx{};
        tx.devHandle = context_.DevHandle;
        tx.canIndex = context_.CanIndex;
        tx.isCanFd = context_.isCanFd;
        const auto size = static_cast<uint8_t>(msg.data.size());
        if (tx.isCanFd) {
            auto& frame = tx.canfdMsg;
            frame.ID = msg.arbitration_id | (msg.extendId ? CANFD_MSG_FLAG_IDE : 0) |
                       (msg.remoteFrame ? CANFD_MSG_FLAG_RTR : 0);
            frame.DLC = size;
            frame.Flags = (msg.canfd ? CANFD_MSG_FLAG_FDF : 0) | (msg.brs ? CANFD_MSG_FLAG_BRS : 0);
            if (size) std::memcpy(frame.Data, msg.data.data(), size);
        } else {
            if (msg.canfd) throw std::invalid_argument("CAN FD disabled");
            auto& frame = tx.canMsg;
            frame.ID = msg.arbitration_id;
            frame.RemoteFlag = msg.remoteFrame;
            frame.ExternFlag = msg.extendId;
            frame.DataLen = size;
            if (size) std::memcpy(frame.Data, msg.data.data(), size);
        }
        const auto result = transmit(context_, tx);
        if (result.result != 1)
            throw std::runtime_error("Toomoss send failed (" + std::to_string(result.result) + ")");
        confirm_(msg, static_cast<double>(result.timestamp));
    }
};

//a std::map store the tsfn context
std::map<std::string, TsfnContext *> tsfnContextMap;

// 2. 然后定义回调函数
auto callback = []( Napi::Env env, Napi::Function jsCallback, CAN_MSG* value ) {
    // 创建返回对象
    Napi::Object msgObj = Napi::Object::New(env);
    unsigned int id = value->ID;
    if(value->ExternFlag&0x1) {
        id |= 0x80000000;
    }
    if(value->RemoteFlag&0x1) {
        id |= 0x40000000;
    }
    // 设置基本属性
    msgObj.Set("ID", Napi::Number::New(env, id));
    msgObj.Set("TimeStamp", Napi::Number::New(env, value->TimeStamp));
    msgObj.Set("Flags", Napi::Number::New(env, 0));
    msgObj.Set("DLC", Napi::Number::New(env, value->DataLen));
    msgObj.Set("TimeStampHigh", Napi::Number::New(env, value->TimeStampHigh));
    
    // 创建数据Buffer
    Napi::Buffer<unsigned char> dataBuffer = Napi::Buffer<unsigned char>::Copy(env, 
                                                                             value->Data,
                                                                             value->DataLen);
    msgObj.Set("Data", dataBuffer);

    // 调用JavaScript回调函数
    jsCallback.Call( {msgObj} );
};

auto callbackFd = []( Napi::Env env, Napi::Function jsCallback, CANFD_MSG* value ) {
    // 创建返回对象
    Napi::Object msgObj = Napi::Object::New(env);
    
    // 设置基本属性
    msgObj.Set("ID", Napi::Number::New(env, value->ID));
    msgObj.Set("DLC", Napi::Number::New(env, value->DLC));
    msgObj.Set("Flags", Napi::Number::New(env, value->Flags));
    msgObj.Set("TimeStamp", Napi::Number::New(env, value->TimeStamp));
    msgObj.Set("TimeStampHigh", Napi::Number::New(env, value->TimeStampHigh));
    
    // 创建数据Buffer
    Napi::Buffer<unsigned char> dataBuffer = Napi::Buffer<unsigned char>::Copy(env,
                                                                             value->Data,
                                                                             value->DLC);
    msgObj.Set("Data", dataBuffer);

    // 调用JavaScript回调函数
    jsCallback.Call( {msgObj} );
};

auto statusCallback = []( Napi::Env env, Napi::Function jsCallback, void* value ) {
    Napi::Object statusObj = Napi::Object::New(env);
    
    if(!value) {
      jsCallback.Call( {env.Null()} );
      return;
    }

    // 获取上下文
    TsfnContext* context = (TsfnContext*)value;

    if(context->isCanFd) {
      // CANFD总线错误信息
      CANFD_BUS_ERROR* busError = (CANFD_BUS_ERROR*)&context->statusData.canfdError;
      statusObj.Set("type", Napi::String::New(env, "CANFD_BUS_ERROR"));
      statusObj.Set("TEC", Napi::Number::New(env, busError->TEC));
      statusObj.Set("REC", Napi::Number::New(env, busError->REC));
      statusObj.Set("Flags", Napi::Number::New(env, busError->Flags));
    } else {
      // 普通CAN状态信息
      CAN_STATUS* canStatus = (CAN_STATUS*)&context->statusData.canStatus;
      statusObj.Set("type", Napi::String::New(env, "CAN_STATUS")); 
      statusObj.Set("TSR", Napi::Number::New(env, canStatus->TSR));
      statusObj.Set("ESR", Napi::Number::New(env, canStatus->ESR));
      statusObj.Set("RECounter", Napi::Number::New(env, canStatus->RECounter));
      statusObj.Set("TECounter", Napi::Number::New(env, canStatus->TECounter));
      statusObj.Set("LECode", Napi::Number::New(env, canStatus->LECode));
      statusObj.Set("ErrFlag", Napi::Number::New(env, canStatus->ErrFlag));
    }

    jsCallback.Call( {statusObj} );
};

auto txCallback = [](Napi::Env env, Napi::Function jsCallback, TxResult* result) {
    if(!result) {
        jsCallback.Call({env.Null()});
        return;
    }

    // 创建返回对象
    Napi::Object resultObj = Napi::Object::New(env);
    resultObj.Set("id", Napi::Number::New(env, (double)result->id));
    resultObj.Set("timestamp", Napi::Number::New(env, (double)result->timestamp));
    resultObj.Set("result", Napi::Number::New(env, result->result));

    jsCallback.Call({resultObj});
    delete result;
};

// 3. 声明线程入口函数
void rxThreadEntry(TsfnContext *context);
void errorThreadEntry(TsfnContext *context);
void txThreadEntry(TsfnContext *context);


// Exported JavaScript function. Creates the thread-safe function and native
// thread. Promise is resolved in the thread-safe function's finalizer.
void CreateTSFN(const Napi::CallbackInfo &info) {
    Napi::Env env = info.Env();
    int DevHandle = info[0].As<Napi::Number>().Uint32Value();
    uint8_t CanIndex = info[1].As<Napi::Number>().Uint32Value();
    bool isCanFd = info[2].As<Napi::Boolean>().Value();
    Napi::String name = info[3].As<Napi::String>();
    
    // Construct context data
    auto testData = new TsfnContext();
    testData->closed = false;
    testData->DevHandle = DevHandle;
    testData->CanIndex = CanIndex;
    testData->isCanFd = isCanFd;
    testData->periods = NativePeriodChannel::bind(
        info, 9, name.Utf8Value(), [testData](const CanMessage&, NativePeriodChannel::Confirm confirm) {
            return std::make_unique<ToomossBus>(*testData, std::move(confirm));
        });

    // Create rx ThreadSafeFunction
    testData->tsfn = Napi::ThreadSafeFunction::New(
        env,                          // Environment
        info[4].As<Napi::Function>(), // JS function from caller
        name.Utf8Value().data(),      // Resource name
        0,                            // Max queue size (0 = unlimited)
        1,                            // Initial thread count
        testData                      // Context
    );

    // Create error ThreadSafeFunction  
    Napi::String nameError = info[5].As<Napi::String>();
    testData->tserror = Napi::ThreadSafeFunction::New(
        env,                          // Environment
        info[6].As<Napi::Function>(), // JS function from caller
        nameError.Utf8Value().data(), // Resource name
        0,                            // Max queue size
        1,                            // Initial thread count
        testData                      // Context
    );

    // Create tx ThreadSafeFunction
    Napi::String nameTx = info[7].As<Napi::String>();
    testData->txtsfn = Napi::ThreadSafeFunction::New(
        env,                          // Environment
        info[8].As<Napi::Function>(), // JS function from caller
        nameTx.Utf8Value().data(),    // Resource name
        0,                            // Max queue size
        1,                            // Initial thread count
        testData                      // Context
    );
    
    // Start thread after all ThreadSafeFunctions are initialized
    testData->rxThread = std::thread(rxThreadEntry, testData);
    testData->errorThread = std::thread(errorThreadEntry, testData);
    testData->txThread = std::thread(txThreadEntry, testData);
    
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
    context->closed=true;
    context->rxThread.join();
    context->errorThread.join();
    context->txThread.join();

    context->tsfn.Release();
    context->tserror.Release();
    context->txtsfn.Release();

    delete context;
    tsfnContextMap.erase(it);
  }
}

// 修改发送函数
void SendCANMsg(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    try {
        if (info.Length() < 6) {
            throw Napi::Error::New(env, "Wrong number of arguments");
        }

        // 获取上下文
        std::string id = info[3].As<Napi::String>().Utf8Value();  // 第4个参数是context id
        auto it = tsfnContextMap.find(id);
        if(it == tsfnContextMap.end()) {
            throw Napi::Error::New(env, "Context not found");
        }
        TsfnContext* context = it->second;
        uint32_t index=info[4].As<Napi::Number>().Uint32Value();
        
        // 创建消息
        TxMessage msg;
        msg.devHandle = info[0].As<Napi::Number>().Int32Value();
        msg.canIndex = info[1].As<Napi::Number>().Uint32Value();
        msg.isCanFd = info[2].As<Napi::Boolean>().Value();
        msg.cnt = info[4].As<Napi::Number>().Uint32Value();

        auto msgObj = info[5].As<Napi::Object>();
        if (!msg.isCanFd) {
            msg.canMsg.ID = msgObj.Get("ID").As<Napi::Number>().Uint32Value();
            msg.canMsg.RemoteFlag = msgObj.Get("RemoteFlag").As<Napi::Number>().Uint32Value();
            msg.canMsg.ExternFlag = msgObj.Get("ExternFlag").As<Napi::Number>().Uint32Value();
            msg.canMsg.DataLen = msgObj.Get("DataLen").As<Napi::Number>().Uint32Value();
            
            auto dataBuffer = msgObj.Get("Data").As<Napi::Buffer<uint8_t>>();
            memcpy(msg.canMsg.Data, dataBuffer.Data(), msg.canMsg.DataLen);
        } else {
            msg.canfdMsg.ID = msgObj.Get("ID").As<Napi::Number>().Uint32Value();
            msg.canfdMsg.DLC = msgObj.Get("DLC").As<Napi::Number>().Uint32Value();
            msg.canfdMsg.Flags = msgObj.Get("Flags").As<Napi::Number>().Uint32Value();
            
            auto dataBuffer = msgObj.Get("Data").As<Napi::Buffer<uint8_t>>();
            memcpy(msg.canfdMsg.Data, dataBuffer.Data(), dataBuffer.Length());
        }

        // 使用 enqueue 发送消息
        if (!context->txQueue.enqueue(msg)) {
            throw Napi::Error::New(env, "Failed to enqueue message - queue might be full");
        }

    } catch (const std::exception& e) {
        throw Napi::Error::New(env, e.what());
    }
}

// 接收线程入口函数
void rxThreadEntry(TsfnContext *context) {
    int ret = 0;
    
    while (!context->closed) {
        if(!context->isCanFd) {
            ret = CAN_GetMsgWithSize(context->DevHandle, context->CanIndex, &context->canMsg, 1);
            if(ret > 0 && ((context->canMsg.ExternFlag&0x80)==0)) {
                context->tsfn.NonBlockingCall(&context->canMsg, callback);
            }
        } else {
            ret = CANFD_GetMsg(context->DevHandle, context->CanIndex, &context->canfdMsg, 1);
            if(ret > 0) {
                context->tsfn.NonBlockingCall(&context->canfdMsg, callbackFd);
            }
        }
        std::this_thread::sleep_for(std::chrono::microseconds(100));
    }
}

// 错误监控线程入口函数
void errorThreadEntry(TsfnContext *context) {
    int ret = 0;
    
    while (!context->closed) {
        if(!context->isCanFd) {
            CAN_STATUS status;
            ret = CAN_GetStatus(context->DevHandle, context->CanIndex, &status);
            if(ret == 0) {
                memcpy(&context->statusData.canStatus, &status, sizeof(CAN_STATUS));
                if(status.ErrFlag != 0 || status.TECounter != 0 || status.RECounter != 0) {
                    context->tserror.NonBlockingCall(context, statusCallback);
                }
            }
        } else {
            CANFD_BUS_ERROR error;
            ret = CANFD_GetBusError(context->DevHandle, context->CanIndex, &error);
            if(ret == 0) {
                memcpy(&context->statusData.canfdError, &error, sizeof(CANFD_BUS_ERROR));
                if(error.Flags != 0 || error.REC != 0 || error.TEC != 0) {
                    context->tserror.NonBlockingCall(context, statusCallback);
                }
            }
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
}

// 修改发送线程入口函数
void txThreadEntry(TsfnContext *context) {
    TxMessage msg;
    while (!context->closed) {
        // 使用带超时的等待，每100ms检查一次closed标志
        if (context->txQueue.wait_dequeue_timed(msg, std::chrono::milliseconds(100))) {
            auto* result = new TxResult(transmit(*context, msg));
            if (context->txtsfn.NonBlockingCall(result, txCallback) != napi_ok) delete result;
        }
    }
}

