#include "adapter.h"
#include "boa.h"
#include <windows.h>
#include <winver.h>
#include <algorithm>
#include <array>
#include <cstring>
#include <filesystem>
#include <sstream>
#include <stdexcept>

namespace etas {
using namespace boa;
namespace {
namespace fs = std::filesystem;
constexpr wchar_t csiName[] = L"dll-csiBind.dll";
constexpr wchar_t ociName[] = L"dll-ocdProxy.dll";

fs::path frameworkPath(const std::string& directory) {
  auto path = fs::u8path(directory);
  if (!path.is_absolute()) throw std::runtime_error("ETAS BOA requires an absolute framework path");
  return path;
}

class Library {
  HMODULE module;
 public:
  explicit Library(const fs::path& path)
      : module(LoadLibraryExW(path.c_str(), nullptr,
                             LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32)) {
    if (!module) {
      const auto code = GetLastError();
      throw std::runtime_error("ETAS BOA x64: cannot load " + path.filename().string() +
          " (Win32 " + std::to_string(code) + "). " +
          (code == ERROR_BAD_EXE_FORMAT ? "Install the 64-bit version." :
                                          "Check the bundled ETAS files and the x64 Visual C++ runtime."));
    }
  }
  Library(const Library&) = delete;
  Library& operator=(const Library&) = delete;
  ~Library() { FreeLibrary(module); }

  template<class Function> Function resolve(const char* name) const {
    auto p = GetProcAddress(module, name);
    if (!p) throw std::runtime_error(std::string("Incompatible BOA x64: missing ") + name);
    return reinterpret_cast<Function>(p);
  }
};

void check(BOA_ResultCode code, const char* operation) {
  if (code == OCI_SUCCESS) return;
  std::ostringstream message;
  message << "BOA " << operation << " failed (0x" << std::hex << std::uppercase << code << ")";
  throw std::runtime_error(message.str());
}

// Keep the tree and its library alive until the last controller created from it
// is destroyed. Each LoadLibraryEx owns a separate reference, even on CAN 2.
struct Tree {
  Library csi;
  CSI_DestroyProtocolTreeFn destroy = csi.resolve<CSI_DestroyProtocolTreeFn>("CSI_DestroyProtocolTree");
  CSI_Tree* root = nullptr;

  explicit Tree(const fs::path& dir) : csi(dir / csiName) {
    auto create = csi.resolve<CSI_CreateProtocolTreeFn>("CSI_CreateProtocolTree");
    auto result = create("", {CSI_NODE_MIN, CSI_NODE_MAX}, &root);
    if (result != OCI_ERR_HW_NOT_PRESENT) check(result, "CSI_CreateProtocolTree");
  }
  ~Tree() { if (root) destroy(root); }
};

void collect(const CSI_Tree* node, const std::string& prefix, std::vector<std::string>& uris) {
  for (; node; node = node->sibling) {
    const char* component = node->item.uriName;
    std::string name(component, strnlen(component, sizeof(node->item.uriName)));
    auto uri = prefix + "/" + name;
    if (name.compare(0, 4, "CAN:") == 0) uris.push_back(uri);
    else if (node->child) collect(node->child, uri, uris);
  }
}

OCI_CANConfiguration configuration(const Settings& settings) {
  OCI_CANConfiguration cfg{};
  cfg.baudrate = settings.bitrate;
  // OCI 1.4 uses integer percentages. The TS interface keeps tenths of a
  // percent until this boundary so sample points such as 87.5% survive edits.
  cfg.samplePoint = (settings.samplePoint + 5) / 10;
  cfg.samplesPerBit = OCI_CAN_THREE_SAMPLES_PER_BIT;
  cfg.BTL_Cycles = 10;
  cfg.SJW = 1;
  cfg.syncEdge = OCI_CAN_SINGLE_SYNC_EDGE;
  cfg.physicalMedia = OCI_CAN_MEDIA_HIGH_SPEED;
  cfg.selfReceptionMode = OCI_SELF_RECEPTION_OFF;
  cfg.busParticipationMode = settings.silent ? OCI_BUSMODE_PASSIVE : OCI_BUSMODE_ACTIVE;
  if (settings.dataBitrate) {
    cfg.canFDEnabled = 1;
    auto& fd = cfg.canFDConfig;
    fd.dataBitRate = settings.dataBitrate;
    fd.dataSamplePoint = (settings.dataSamplePoint + 5) / 10;
    fd.dataBTL_Cycles = 10;
    fd.dataSJW = 1;
    fd.canFdTxConfig = OCI_CANFDTX_USE_CAN_AND_CANFD_FRAMES;
    fd.canFdRxConfig.canRxMode = OCI_CAN_RXMODE_CAN_FRAMES_USING_CAN_MESSAGE;
    fd.canFdRxConfig.canFdRxMode = OCI_CANFDRXMODE_CANFD_FRAMES_USING_CANFD_MESSAGE;
  }
  return cfg;
}
} // namespace

std::string getVersion(const std::string& framework) {
  // The home screen queries every vendor. Read the file's resource without
  // running the BOA loader, opening USB, or setting a global DLL directory.
  auto dir = frameworkPath(framework);
  auto file = dir / ociName;
  if (GetFileAttributesW(file.c_str()) == INVALID_FILE_ATTRIBUTES ||
      GetFileAttributesW((dir / csiName).c_str()) == INVALID_FILE_ATTRIBUTES)
    return "Not installed";
  DWORD ignored;
  auto size = GetFileVersionInfoSizeW(file.c_str(), &ignored);
  std::vector<uint8_t> bytes(size);
  VS_FIXEDFILEINFO* info = nullptr;
  UINT length = 0;
  if (!size || !GetFileVersionInfoW(file.c_str(), 0, size, bytes.data()) ||
      !VerQueryValueW(bytes.data(), L"\\", reinterpret_cast<void**>(&info), &length) ||
      length < sizeof(VS_FIXEDFILEINFO)) return "BOA x64";
  return std::to_string(HIWORD(info->dwFileVersionMS)) + "." +
         std::to_string(LOWORD(info->dwFileVersionMS)) + "." +
         std::to_string(HIWORD(info->dwFileVersionLS)) + "." +
         std::to_string(LOWORD(info->dwFileVersionLS));
}

std::vector<std::string> enumerate(const std::string& framework) {
  Tree tree(frameworkPath(framework));
  std::vector<std::string> result;
  collect(tree.root, "ETAS:/", result);
  return result;
}

struct Channel::Impl {
  Tree tree;
  Library oci;
  explicit Impl(const fs::path& dir) : tree(dir), oci(dir / ociName) {}
  OCI_ControllerHandle controller = OCI_NO_HANDLE;
  OCI_QueueHandle rx = OCI_NO_HANDLE, tx = OCI_NO_HANDLE;
  bool running = false, fd = false, silent = false;
  uint32_t frequency = 0;

  // Resolve teardown functions before obtaining any handles. A partially
  // installed runtime must not leave resources behind or throw in a destructor.
  OCI_DestroyCANControllerFn destroy = oci.resolve<OCI_DestroyCANControllerFn>("OCI_DestroyCANController");
  OCI_CloseCANControllerFn stop = oci.resolve<OCI_CloseCANControllerFn>("OCI_CloseCANController");
  OCI_DestroyCANRxQueueFn destroyRx = oci.resolve<OCI_DestroyCANRxQueueFn>("OCI_DestroyCANRxQueue");
  OCI_DestroyCANTxQueueFn destroyTx = oci.resolve<OCI_DestroyCANTxQueueFn>("OCI_DestroyCANTxQueue");
  OCI_ReadCANDataExFn read = oci.resolve<OCI_ReadCANDataExFn>("OCI_ReadCANDataEx");
  OCI_WriteCANDataExFn write = oci.resolve<OCI_WriteCANDataExFn>("OCI_WriteCANDataEx");

  // BOA only delivers events explicitly subscribed to on the RX queue.
  // Unlike the Ex frame filter, these APIs take contiguous arrays of structs.
  void subscribe() {
    auto getCaps = oci.resolve<OCI_GetCANControllerCapabilitiesFn>("OCI_GetCANControllerCapabilities");
    OCI_CANControllerCapabilities caps{};
    check(getCaps(controller, &caps), "OCI_GetCANControllerCapabilities");
    const auto events = caps.busEvents & (OCI_CAN_STATE_PASSIVE | OCI_CAN_STATE_ERRLIMIT | OCI_CAN_STATE_BUSOFF);
    if (events) {
      OCI_CANEventFilter filter{events, 0, OCI_EVENT_DESTINATION_INBAND};
      auto add = oci.resolve<OCI_AddCANBusEventFilterFn>("OCI_AddCANBusEventFilter");
      check(add(rx, &filter, 1), "OCI_AddCANBusEventFilter");
    }
    if (caps.errorFrames) {
      OCI_CANErrorFrameFilter filter{caps.errorFrames, 0, OCI_EVENT_DESTINATION_INBAND};
      auto add = oci.resolve<OCI_AddCANErrorFrameFilterFn>("OCI_AddCANErrorFrameFilter");
      check(add(rx, &filter, 1), "OCI_AddCANErrorFrameFilter");
    }
    OCI_QueueEventFilter filter{rx, OCI_QUEUE_OVERFLOW, 0, OCI_EVENT_DESTINATION_INBAND};
    auto add = oci.resolve<OCI_AddQueueEventFilterFn>("OCI_AddQueueEventFilter");
    auto result = add(rx, &filter, 1);
    if (result != OCI_ERR_UNSUPPORTED_PARAMETER && result != OCI_ERR_NOT_IMPLEMENTED)
      check(result, "OCI_AddQueueEventFilter");
  }

  ~Impl() {
    if (tx != OCI_NO_HANDLE) destroyTx(tx);
    if (rx != OCI_NO_HANDLE) destroyRx(rx);
    if (running) stop(controller);
    if (controller != OCI_NO_HANDLE) destroy(controller);
  }
};

Channel::Channel(const Settings& settings)
    : impl(std::make_unique<Impl>(frameworkPath(settings.framework))) {
  auto& s = *impl;
  if (!s.tree.root) throw std::runtime_error("BOA did not find any devices");
  BOA_Version version{1, 4, 0, 0};
  auto create = s.oci.resolve<OCI_CreateCANControllerNoSearchFn>("OCI_CreateCANControllerNoSearch");
  check(create(settings.uri.c_str(), &version, s.tree.root, &s.controller),
        "OCI_CreateCANControllerNoSearch");
  auto cfg = configuration(settings);
  OCI_CANControllerProperties props{OCI_CONTROLLER_MODE_RUNNING};
  auto open = s.oci.resolve<OCI_OpenCANControllerFn>("OCI_OpenCANController");
  auto result = open(s.controller, &cfg, &props);
  if (result != OCI_WARN_PARAM_ADAPTED) check(result, "OCI_OpenCANController (check channel availability and timing)");
  s.running = true;
  s.fd = settings.dataBitrate != 0;
  s.silent = settings.silent;

  OCI_TimerCapabilities timer{};
  auto getTimer = s.oci.resolve<OCI_GetTimerCapabilitiesFn>("OCI_GetTimerCapabilities");
  check(getTimer(s.controller, &timer), "OCI_GetTimerCapabilities");
  if (!timer.tickFrequency) throw std::runtime_error("Invalid BOA timer frequency");
  s.frequency = timer.tickFrequency;

  OCI_CANRxQueueConfiguration rxConfig{};
  rxConfig.selfReceptionMode = OCI_SELF_RECEPTION_OFF;
  auto createRx = s.oci.resolve<OCI_CreateCANRxQueueFn>("OCI_CreateCANRxQueue");
  check(createRx(s.controller, &rxConfig, &s.rx), "OCI_CreateCANRxQueue");
  // An empty OCI filter list delivers no frames. Match all except our own
  // transmissions, which are recorded exactly once on successful enqueue.
  OCI_CANRxFilterEx filter{};
  filter.flagsMask = OCI_CAN_MSG_FLAG_SELFRECEPTION;
  auto ptr = &filter;
  auto add = s.oci.resolve<OCI_AddCANFrameFilterExFn>("OCI_AddCANFrameFilterEx");
  check(add(s.rx, &ptr, 1), "OCI_AddCANFrameFilterEx");
  s.subscribe();
  if (!s.silent) {
    OCI_CANTxQueueConfiguration txConfig{};
    auto createTx = s.oci.resolve<OCI_CreateCANTxQueueFn>("OCI_CreateCANTxQueue");
    check(createTx(s.controller, &txConfig, &s.tx), "OCI_CreateCANTxQueue");
  }
}

Channel::~Channel() = default;

void Channel::write(unsigned id, unsigned flags, const void* data, size_t length) {
  const bool fd = flags & FD;
  if (impl->silent) throw std::runtime_error("ETAS channel is listen-only");
  if (length > (fd ? 64u : 8u) || id > ((flags & Extended) ? 0x1fffffffu : 0x7ffu) ||
      (fd && (!impl->fd || (flags & Remote))) || (!fd && (flags & BRS)))
    throw std::runtime_error("Invalid ETAS CAN frame");
  OCI_CANMessageEx message{};
  auto fill = [&](auto& frame) {
    frame.frameID = id;
    if (flags & Extended) frame.flags |= OCI_CAN_MSG_FLAG_EXTENDED;
    if (flags & Remote) frame.flags |= OCI_CAN_MSG_FLAG_REMOTE_FRAME;
    if (length && !(flags & Remote)) std::memcpy(frame.data, data, length);
  };
  if (fd) {
    message.type = OCI_CANFDTX_MESSAGE;
    auto& frame = message.data.canFDTxMessage;
    frame.size = static_cast<uint8_t>(length);
    frame.flags = OCI_CAN_MSG_FLAG_FD_DATA;
    if (flags & BRS) frame.flags |= OCI_CAN_MSG_FLAG_FD_DATA_BIT_RATE;
    fill(frame);
  } else {
    message.type = OCI_CAN_TX_MESSAGE;
    auto& frame = message.data.txMessage;
    frame.dlc = static_cast<uint8_t>(length);
    fill(frame);
  }
  auto ptr = &message;
  // OCI_WriteCANDataEx returns the number of messages still to be queued.
  uint32_t remaining = 1;
  auto result = impl->write(impl->tx, 0, &ptr, 1, &remaining);
  if (result == OCI_ERR_QUEUE_IS_FULL) throw std::runtime_error("BOA transmit queue is full");
  check(result, "OCI_WriteCANDataEx");
  if (remaining) throw std::runtime_error("BOA did not queue the CAN frame");
}

void Channel::read(std::vector<Frame>& frames) {
  constexpr uint32_t limit = 64;
  std::array<OCI_CANMessageEx, limit> messages{};
  std::array<OCI_CANMessageEx*, limit> pointers;
  for (size_t i = 0; i < limit; ++i) pointers[i] = &messages[i];
  uint32_t count = 0;
  // Finite waits let close() stop the receiver even on an idle bus.
  const OCI_Time wait = std::max(1u, impl->frequency / 1000);
  check(impl->read(impl->rx, wait, pointers.data(), limit, &count, nullptr), "OCI_ReadCANDataEx");
  if (count > limit) throw std::runtime_error("Invalid BOA receive count");
  if (!count) return;
  frames.reserve(count);
  const auto micros = [this](OCI_Time time) { return time * 1e6 / impl->frequency; };
  auto receive = [&](const auto& src, size_t length, unsigned flags) {
    if (src.flags & OCI_CAN_MSG_FLAG_SELFRECEPTION) return;
    if (length > sizeof(src.data)) throw std::runtime_error("Invalid BOA frame length");
    if (src.flags & OCI_CAN_MSG_FLAG_EXTENDED) flags |= Extended;
    if (src.flags & OCI_CAN_MSG_FLAG_REMOTE_FRAME) flags |= Remote;
    if (src.flags & OCI_CAN_MSG_FLAG_FD_DATA_BIT_RATE) flags |= BRS;
    if (src.flags & OCI_CAN_MSG_FLAG_FD_ERROR_PASSIVE) flags |= ESI;
    frames.push_back({src.frameID, flags, micros(src.timeStamp), {src.data, src.data + length}});
  };
  for (uint32_t i = 0; i < count; ++i) {
    const auto& msg = *pointers[i];
    const auto& data = msg.data;
    switch (msg.type) {
      case OCI_CAN_RX_MESSAGE:
        // Classical CAN DLCs 9..15 all carry eight bytes.
        if (data.rxMessage.dlc > 15) throw std::runtime_error("Invalid BOA CAN DLC");
        receive(data.rxMessage, std::min<unsigned>(data.rxMessage.dlc, 8), 0);
        break;
      case OCI_CANFDRX_MESSAGE:
        receive(data.canFDRxMessage, data.canFDRxMessage.size, FD);
        break;
      case OCI_CAN_ERROR_FRAME:
        frames.push_back({data.errorFrameMessage.type, ErrorFrame, micros(data.errorFrameMessage.timeStamp), {}});
        break;
      case OCI_CAN_BUS_EVENT: {
        const auto& event = data.canEventMessage;
        const auto flag = (event.eventCode & OCI_CAN_STATE_BUSOFF) ? BusOff : BusEvent;
        frames.push_back({event.eventCode, flag, micros(event.timeStamp), {}});
        break;
      }
      case OCI_CAN_QUEUE_EVENT:
        frames.push_back({data.queueEventMessage.eventCode, QueueEvent, micros(data.queueEventMessage.timeStamp), {}});
        break;
      case OCI_CAN_INTERNAL_ERROR_EVENT:
        check(data.internalErrorEventMessage.errorCode, "CAN controller");
        break;
    }
  }
}
} // namespace etas
