#pragma once

#include <array>
#include <atomic>
#include <string>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <thread>

#include <napi.h>
#include "cortexcan.h"

// One FIFO per physical adapter. Only the writer submits CAN frames;
// it does not wait for bus acknowledgement. The existing event reader matches
// confirmations, including negative ACKs, by channel and reserved wire tag.
class CortexCanTx {
  using Clock = std::chrono::steady_clock;
  struct Request {
    napi_deferred promise = nullptr;
    uint8_t channel = 0;
    Clock::time_point deadline;
  };
  struct Entry {
    Request request;
    cortexcan_frame_t frame;
  };
  static constexpr size_t kLimit = 64;
  static constexpr int kTimeoutMs = 2000;

 public:
  void Start(cortexcan_device_t* dev, Napi::ThreadSafeFunction notify) {
    dev_ = dev;
    notify_ = notify;
    writer_ = std::thread([this] { WriteLoop(); });
  }

  Napi::Value Send(Napi::Env env, uint8_t channel, const cortexcan_frame_t& frame) {
    napi_deferred deferred;
    napi_value promise;
    if (napi_create_promise(env, &deferred, &promise) != napi_ok)
      throw Napi::Error::New(env, "Cannot allocate CortexCAN send promise");
    int error = 0;
    {
      std::lock_guard<std::mutex> lock(queueMutex_);
      if (closed_ || stopping_[channel]) error = -100;
      else if (outstanding_ >= kLimit) error = -CORTEXCAN_ERR_BUSY;
      else {
        queue_.push_back({{deferred, channel, Clock::now() + std::chrono::milliseconds(kTimeoutMs)}, frame});
        ++outstanding_;
      }
    }
    if (error) Settle(env, deferred, error, 0);
    else wake_.notify_one();
    return Napi::Value(env, promise);
  }

  // Called on the JS thread before scheduling STOP. No new writes for this
  // channel can be accepted while STOP is outstanding.
  void SetStopped(uint8_t channel, bool stopped) {
    std::lock_guard<std::mutex> lock(queueMutex_);
    stopping_[channel] = stopped;
    if (!stopped) return;
    for (auto it = queue_.begin(); it != queue_.end();) {
      if (it->request.channel == channel) {
        Complete(it->request, -100);
        it = queue_.erase(it);
      } else ++it;
    }
  }

  // Runs on the stop worker. Fence the current write without blocking JS or
  // holding the queue lock across USB I/O. Never recycle cancelled tags here.
  void Cancel(uint8_t channel) {
    std::lock_guard<std::mutex> lock(pendingMutex_);
    for (auto& item : pending_)
      if (item.promise && item.channel == channel) Complete(item, -100);
  }

  void Confirm(const cortexcan_event_t& ev) {
    std::lock_guard<std::mutex> lock(pendingMutex_);
    auto& item = pending_[ev.seq];
    if (item.promise && item.channel == ev.channel) {
      uint64_t timestamp = 0;
      const int rc = ev.type == CORTEXCAN_EVT_ACK ? -static_cast<int>(ev.arg)
                       : cortexcan_parse_tx_done(&ev, &timestamp) == 0 ? 0 : -102;
      Complete(item, rc, timestamp);
    }
    // Includes late replies for expired/cancelled requests.
    cortexcan_retire_tx(dev_, ev.channel, ev.seq);
  }

  void Expire() {
    const auto now = Clock::now();
    if (now < nextCheck_) return;
    nextCheck_ = now + std::chrono::milliseconds(50);
    std::lock_guard<std::mutex> lock(pendingMutex_);
    for (auto& item : pending_)
      if (item.promise && now >= item.deadline) Complete(item, -101);
  }

  void BeginClose(int code) {
    {
      std::lock_guard<std::mutex> lock(queueMutex_);
      closed_ = true;
      for (auto& entry : queue_) Complete(entry.request, code);
      queue_.clear();
    }
    wake_.notify_one();
  }

  void Shutdown(int code) {
    BeginClose(code);
    if (writer_.joinable()) writer_.join();
    std::lock_guard<std::mutex> lock(pendingMutex_);
    for (auto& item : pending_) if (item.promise) Complete(item, code);
  }

 private:
  static void Settle(Napi::Env env, napi_deferred promise, int rc, uint64_t timestamp) {
    if (rc == 0) {
      napi_resolve_deferred(env, promise, Napi::Number::New(env, static_cast<double>(timestamp)));
    } else {
      auto error = Napi::Error::New(env, "CortexCAN send failed (" + std::to_string(rc) + ")");
      error.Value().Set("code", rc);
      napi_reject_deferred(env, promise, error.Value());
    }
  }

  void Complete(Request& item, int rc, uint64_t timestamp = 0) {
    const auto promise = item.promise;
    item.promise = nullptr;
    --outstanding_;
    notify_.NonBlockingCall([promise, rc, timestamp](Napi::Env env, Napi::Function) {
      if (env) Settle(env, promise, rc, timestamp);
    });
  }

  void WriteLoop() {
    for (;;) {
      std::unique_lock<std::mutex> queued(queueMutex_);
      wake_.wait(queued, [this] { return closed_ || !queue_.empty(); });
      if (closed_) return;
      queued.unlock();
      // Register the whole batch before the reader can consume an early ACK.
      std::lock_guard<std::mutex> pending(pendingMutex_);
      queued.lock();
      Request requests[CORTEXCAN_ASYNC_BATCH_MAX];
      cortexcan_frame_t frames[CORTEXCAN_ASYNC_BATCH_MAX];
      uint8_t channels[CORTEXCAN_ASYNC_BATCH_MAX], tags[CORTEXCAN_ASYNC_BATCH_MAX];
      int n = 0;
      while (n < CORTEXCAN_ASYNC_BATCH_MAX && !queue_.empty()) {
        auto& entry = queue_.front();
        if (Clock::now() >= entry.request.deadline) Complete(entry.request, -101);
        else {
          requests[n] = entry.request;
          channels[n] = entry.request.channel;
          frames[n++] = entry.frame;
        }
        queue_.pop_front();
      }
      queued.unlock();
      if (!n) continue;
      const int rc = cortexcan_send_async_batch(dev_, channels, frames, n, tags, kTimeoutMs);
      for (int i = 0; i < n; ++i) {
        if (rc) Complete(requests[i], rc);
        else pending_[tags[i]] = requests[i];
      }
    }
  }

  cortexcan_device_t* dev_ = nullptr;
  Napi::ThreadSafeFunction notify_;
  std::thread writer_;
  std::atomic<size_t> outstanding_{0};
  std::mutex queueMutex_, pendingMutex_;
  std::condition_variable wake_;
  bool closed_ = false;
  bool stopping_[CORTEXCAN_MAX_CHANNELS] = {true, true};
  std::deque<Entry> queue_;
  std::array<Request, 256> pending_{};
  Clock::time_point nextCheck_{};
};
