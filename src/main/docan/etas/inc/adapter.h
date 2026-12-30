#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace etas {
// The SWIG surface only uses JS numbers and a Buffer. No BOA handles or
// pointers leave the native module.
std::string getVersion(const std::string& framework);
void send(unsigned channel, unsigned id, unsigned flags, const void* data, size_t length);
void close(unsigned channel);

struct Settings {
  std::string uri;
  unsigned bitrate, dataBitrate;
  unsigned samplePoint, dataSamplePoint; // per mille
  bool silent;
  std::string framework;
};

enum FrameFlags : unsigned {
  Extended = 1, Remote = 2, FD = 4, BRS = 8, ErrorFrame = 16, ESI = 32,
  BusEvent = 64, QueueEvent = 128, BusOff = 256
};

struct Frame {
  unsigned id, flags;
  double timestamp; // device microseconds
  std::vector<uint8_t> data;
};

std::vector<std::string> enumerate(const std::string& framework);

class Channel {
 public:
  explicit Channel(const Settings& settings);
  ~Channel();
  void write(unsigned id, unsigned flags, const void* data, size_t length);
  void read(std::vector<Frame>& frames);

 private:
  struct Impl;
  std::unique_ptr<Impl> impl;
};
} // namespace etas
