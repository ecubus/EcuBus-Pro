#pragma once

#include <cstddef>
#include <cstdint>

// ETAS BOA 2.x, CSI and OCI-CAN 1.4, Windows x64. Only the ABI used by
// this adapter is declared here. Requesting newer OCI versions (notably
// 1.6 with CAN XL) requires checking for changes to these buffer layouts.
// References: ETAS BOA User Guide, chapters 3-5, and public ctypes bindings
// https://github.com/hardbyte/python-can/blob/main/can/interfaces/etas/boa.py
namespace boa {
using std::int32_t;
using std::int64_t;
using std::uint8_t;
using std::uint16_t;
using std::uint32_t;

static_assert(sizeof(void*) == 8, "ETAS BOA requires a 64-bit process");
#pragma pack(push, 8)

using BOA_ResultCode = uint32_t;
using BOA_Handle = int32_t;
using BOA_Time = int64_t;
constexpr BOA_Handle BOA_NO_HANDLE = -1;
constexpr BOA_Time BOA_NO_TIME = -1;
constexpr BOA_ResultCode BOA_WARN_PARAM_ADAPTED = 0x40004000;

struct BOA_Version {
    uint8_t majorVersion, minorVersion, bugfix, build;
};

struct BOA_UuidBin {
    uint8_t data[16];
};

struct BOA_UuidVersion {
    BOA_UuidBin uuid;
    BOA_Version version;
};

struct BOA_ServiceId {
    BOA_UuidVersion api, access;
};

struct BOA_ServiceIdParam {
    BOA_ServiceId id;
    uint32_t count;
    char accessParam[128];
};

// CSI returns a tree of URI components. The caller owns the root until
// CSI_DestroyProtocolTree, which also invalidates all children and siblings.
using CSI_NodeType = uint32_t;
constexpr CSI_NodeType CSI_NODE_MIN = 0;
constexpr CSI_NodeType CSI_NODE_MAX = 0x7fff;

struct CSI_NodeRange {
    CSI_NodeType min, max;
};

struct CSI_SubItem {
    BOA_ServiceIdParam server;
    CSI_NodeType nodeType;
    char uriName[128];
    char visibleName[4];
    BOA_Version version;
    char reserved2[88];
    BOA_UuidBin serverAffinity, requiredAffinity0;
    int32_t reserved[4];
    BOA_UuidBin requiredAffinity1;
    int32_t count;
    BOA_ServiceId requiredAPI[4];
};

struct CSI_Tree {
    CSI_SubItem item;
    CSI_Tree* sibling;
    CSI_Tree* child;
    int32_t childrenProbed;
};

static_assert(sizeof(BOA_Version) == 4 && sizeof(CSI_NodeRange) == 8);
static_assert(sizeof(CSI_SubItem) == 628 && offsetof(CSI_SubItem, uriName) == 176);
static_assert(offsetof(CSI_Tree, sibling) == 632 && offsetof(CSI_Tree, child) == 640);
static_assert(sizeof(CSI_Tree) == 656);

using OCI_Handle = BOA_Handle;
using OCI_ControllerHandle = OCI_Handle;
using OCI_QueueHandle = OCI_Handle;
using OCI_Time = BOA_Time;
using OCI_ErrorCode = BOA_ResultCode;
constexpr OCI_Handle OCI_NO_HANDLE = BOA_NO_HANDLE;
constexpr OCI_Time OCI_NO_TIME = BOA_NO_TIME;
constexpr OCI_ErrorCode OCI_SUCCESS = 0;
constexpr OCI_ErrorCode OCI_WARN_PARAM_ADAPTED = BOA_WARN_PARAM_ADAPTED;
constexpr OCI_ErrorCode OCI_ERR_UNSUPPORTED_PARAMETER = 0x80001004;
constexpr OCI_ErrorCode OCI_ERR_HW_NOT_PRESENT = 0x80002005;
constexpr OCI_ErrorCode OCI_ERR_QUEUE_IS_FULL = 0x80003002;
constexpr OCI_ErrorCode OCI_ERR_NOT_IMPLEMENTED = 0x80006006;

struct OCI_TimerCapabilities {
    char localClockID[40];
    uint32_t format, tickFrequency, ticksPerIncrement, localStratumLevel;
    uint32_t localReferenceScale;
    char localTimeOriginIso8601[40];
    uint32_t syncSlave, syncMaster;
};

static_assert(sizeof(OCI_TimerCapabilities) == 108);
static_assert(offsetof(OCI_TimerCapabilities, tickFrequency) == 44);

// Enum fields in the driver ABI occupy four bytes, including on x64.
using OCI_ControllerPropertiesMode = uint32_t;
constexpr OCI_ControllerPropertiesMode OCI_CONTROLLER_MODE_RUNNING = 0;
using OCI_SelfReceptionMode = uint32_t;
constexpr OCI_SelfReceptionMode OCI_SELF_RECEPTION_OFF = 0;
constexpr OCI_SelfReceptionMode OCI_SELF_RECEPTION_ON = 1;
using OCI_CANBusParticipationMode = uint32_t;
constexpr OCI_CANBusParticipationMode OCI_BUSMODE_PASSIVE = 1;
constexpr OCI_CANBusParticipationMode OCI_BUSMODE_ACTIVE = 2;
using OCI_CANBusTransmissionPolicies = uint32_t;
constexpr OCI_CANBusTransmissionPolicies OCI_CANTX_DONTCARE = 0;
constexpr OCI_CANBusTransmissionPolicies OCI_CANTX_FIFO = 1;
constexpr uint32_t OCI_CAN_ONE_SAMPLE_PER_BIT = 1;
constexpr uint32_t OCI_CAN_THREE_SAMPLES_PER_BIT = 2;
constexpr uint32_t OCI_CAN_SINGLE_SYNC_EDGE = 1;
constexpr uint32_t OCI_CAN_MEDIA_HIGH_SPEED = 1;

using OCI_CANRxMode = uint32_t;
using OCI_CANFDRxMode = uint32_t;
using OCI_CANFDTxConfig = uint32_t;
constexpr OCI_CANRxMode OCI_CAN_RXMODE_CAN_FRAMES_USING_CAN_MESSAGE = 2;
constexpr OCI_CANFDRxMode OCI_CANFDRXMODE_CANFD_FRAMES_USING_CANFD_MESSAGE = 4;
constexpr OCI_CANFDTxConfig OCI_CANFDTX_USE_CAN_AND_CANFD_FRAMES = 4;

struct OCI_CANFDRxConfig {
    OCI_CANRxMode canRxMode;
    OCI_CANFDRxMode canFdRxMode;
};

struct OCI_CANFDConfiguration {
    uint32_t dataBitRate, dataSamplePoint, dataBTL_Cycles, dataSJW;
    uint32_t flags, txSecondarySamplePointOffset;
    OCI_CANFDRxConfig canFdRxConfig;
    OCI_CANFDTxConfig canFdTxConfig;
    uint16_t txSecondarySamplePointFilterWindow, reserved;
};

struct OCI_CANConfiguration {
    uint32_t baudrate, samplePoint, samplesPerBit, BTL_Cycles, SJW;
    uint32_t syncEdge, physicalMedia;
    OCI_SelfReceptionMode selfReceptionMode;
    OCI_CANBusParticipationMode busParticipationMode;
    uint32_t canFDEnabled;
    OCI_CANFDConfiguration canFDConfig;
    OCI_CANBusTransmissionPolicies canTxPolicy;
};

struct OCI_CANControllerProperties {
    OCI_ControllerPropertiesMode mode;
};

struct OCI_CANControllerCapabilities {
    uint32_t samplesPerBit, syncEdge, physicalMedia, reserved;
    uint32_t busEvents, errorFrames, messageFlags;
    uint32_t canFDSupport, canFDMaxDataSize, canFDMaxQualifiedDataRate, canFDMaxDataRate;
    uint32_t canFDRxConfig_CANMode, canFDRxConfig_CANFDMode, canFDTxConfig_Mode;
    uint32_t canBusParticipationMode, canTxPolicies;
};

struct OCI_CANControllerStatus {
    uint32_t reserved, stateCode;
};

constexpr uint32_t OCI_CAN_STATE_ACTIVE = 0x01;
constexpr uint32_t OCI_CAN_STATE_PASSIVE = 0x02;
constexpr uint32_t OCI_CAN_STATE_ERRLIMIT = 0x04;
constexpr uint32_t OCI_CAN_STATE_BUSOFF = 0x08;

static_assert(sizeof(OCI_CANFDConfiguration) == 40 && sizeof(OCI_CANConfiguration) == 84);
static_assert(offsetof(OCI_CANConfiguration, canFDConfig) == 40);
static_assert(sizeof(OCI_CANControllerCapabilities) == 64);

struct OCI_CANRxFilterEx {
    uint32_t frameIDValue, frameIDMask, tag;
    uint16_t flagsValue, flagsMask;
};

constexpr uint32_t OCI_EVENT_DESTINATION_INBAND = 1;
constexpr uint32_t OCI_QUEUE_OVERFLOW = 6;
struct OCI_CANEventFilter {
    uint32_t eventCode, tag, destination;
};
struct OCI_CANErrorFrameFilter {
    uint32_t errorFrame, tag, destination;
};
struct OCI_QueueEventFilter {
    OCI_QueueHandle sourceQueue;
    uint32_t eventCode, tag, destination;
};

constexpr uint16_t OCI_CAN_MSG_FLAG_EXTENDED = 0x01;
constexpr uint16_t OCI_CAN_MSG_FLAG_REMOTE_FRAME = 0x02;
constexpr uint16_t OCI_CAN_MSG_FLAG_SELFRECEPTION = 0x04;
constexpr uint16_t OCI_CAN_MSG_FLAG_FD_DATA_BIT_RATE = 0x08;
constexpr uint16_t OCI_CAN_MSG_FLAG_FD_TRUNC_AND_PAD = 0x10;
constexpr uint16_t OCI_CAN_MSG_FLAG_FD_ERROR_PASSIVE = 0x20;
constexpr uint16_t OCI_CAN_MSG_FLAG_FD_DATA = 0x40;

using OCI_CANMessageDataType = uint32_t;
constexpr OCI_CANMessageDataType OCI_CAN_RX_MESSAGE = 1;
constexpr OCI_CANMessageDataType OCI_CAN_TX_MESSAGE = 2;
constexpr OCI_CANMessageDataType OCI_CAN_ERROR_FRAME = 3;
constexpr OCI_CANMessageDataType OCI_CAN_BUS_EVENT = 4;
constexpr OCI_CANMessageDataType OCI_CAN_INTERNAL_ERROR_EVENT = 5;
constexpr OCI_CANMessageDataType OCI_CAN_QUEUE_EVENT = 6;
constexpr OCI_CANMessageDataType OCI_CAN_TIMER_EVENT = 7;
constexpr OCI_CANMessageDataType OCI_CANFDRX_MESSAGE = 8;
constexpr OCI_CANMessageDataType OCI_CANFDTX_MESSAGE = 9;

struct OCI_CANTxMessage {
    uint32_t frameID;
    uint16_t flags;
    uint8_t res, dlc;
    uint8_t data[8];
};

struct OCI_CANRxMessage {
    OCI_Time timeStamp;
    uint32_t tag, frameID;
    uint16_t flags;
    uint8_t res, dlc, res1[4];
    uint8_t data[8];
};

// The FD size field is a byte count, not the four-bit DLC on the wire.
struct OCI_CANFDTxMessage {
    uint32_t frameID;
    uint16_t flags;
    uint8_t res, size;
    uint8_t data[64];
};

struct OCI_CANFDRxMessage {
    OCI_Time timeStamp;
    uint32_t tag, frameID;
    uint16_t flags;
    uint8_t res, size, res1[4];
    uint8_t data[64];
};

struct OCI_CANErrorFrameMessage {
    OCI_Time timeStamp;
    uint32_t tag, frameID;
    uint16_t flags;
    uint8_t res, dlc;
    uint32_t type, destination;
};

struct OCI_CANEventMessage {
    OCI_Time timeStamp;
    uint32_t tag, eventCode, destination;
};

struct OCI_InternalErrorEventMessage {
    OCI_Time timeStamp;
    uint32_t tag, eventCode;
    OCI_ErrorCode errorCode;
};

using OCI_TimerEventMessage = OCI_CANEventMessage;
using OCI_QueueEventMessage = OCI_CANEventMessage;

union OCI_CANMessageDataEx {
    OCI_CANRxMessage rxMessage;
    OCI_CANTxMessage txMessage;
    OCI_CANErrorFrameMessage errorFrameMessage;
    OCI_CANEventMessage canEventMessage;
    OCI_InternalErrorEventMessage internalErrorEventMessage;
    OCI_TimerEventMessage timerEventMessage;
    OCI_QueueEventMessage queueEventMessage;
    OCI_CANFDRxMessage canFDRxMessage;
    OCI_CANFDTxMessage canFDTxMessage;
};

struct OCI_CANMessageEx {
    OCI_CANMessageDataType type;
    uint32_t reserved;
    OCI_CANMessageDataEx data;
};

static_assert(sizeof(OCI_CANRxFilterEx) == 16);
static_assert(sizeof(OCI_CANRxMessage) == 32 && sizeof(OCI_CANTxMessage) == 16);
static_assert(sizeof(OCI_CANFDRxMessage) == 88 && sizeof(OCI_CANFDTxMessage) == 72);
static_assert(offsetof(OCI_CANFDRxMessage, data) == 24 && offsetof(OCI_CANFDTxMessage, data) == 8);
static_assert(sizeof(OCI_CANMessageEx) == 96 && offsetof(OCI_CANMessageEx, data) == 8);

struct OCI_CANMessage;
using OCI_CANRxCallbackFunctionSingleMsg = void (*)(void*, OCI_CANMessage*);
using OCI_CANRxCallbackFunctionSingleMsgEx = void (*)(void*, OCI_CANMessageEx*);

struct OCI_CANRxCallbackSingleMsg {
    union {
        OCI_CANRxCallbackFunctionSingleMsg function;
        OCI_CANRxCallbackFunctionSingleMsgEx functionEx;
    };
    void* userData;
};

struct OCI_CANRxQueueConfiguration {
    OCI_CANRxCallbackSingleMsg onFrame, onEvent;
    OCI_SelfReceptionMode selfReceptionMode;
};

struct OCI_CANTxQueueConfiguration {
    uint32_t reserved;
};

static_assert(sizeof(OCI_CANRxQueueConfiguration) == 40);
static_assert(offsetof(OCI_CANRxQueueConfiguration, selfReceptionMode) == 32);

#pragma pack(pop)

// Win64 uses one calling convention for both the CSI and OCI exports.
// CSI_NodeRange is passed by value. All Ex operations take arrays of
// pointers, even if just one filter or message is passed to the driver.
using CSI_CreateProtocolTreeFn = BOA_ResultCode (*)(const char*, CSI_NodeRange, CSI_Tree**);
using CSI_DestroyProtocolTreeFn = BOA_ResultCode (*)(CSI_Tree*);
using OCI_CreateCANControllerNoSearchFn = OCI_ErrorCode (*)(
    const char*, const BOA_Version*, CSI_Tree*, OCI_ControllerHandle*);
using OCI_OpenCANControllerFn = OCI_ErrorCode (*)(
    OCI_ControllerHandle, OCI_CANConfiguration*, OCI_CANControllerProperties*);
using OCI_GetCANConfigurationFn = OCI_ErrorCode (*)(OCI_ControllerHandle, OCI_CANConfiguration*);
using OCI_CloseCANControllerFn = OCI_ErrorCode (*)(OCI_ControllerHandle);
using OCI_DestroyCANControllerFn = OCI_ErrorCode (*)(OCI_ControllerHandle);
using OCI_GetCANControllerCapabilitiesFn = OCI_ErrorCode (*)(
    OCI_ControllerHandle, OCI_CANControllerCapabilities*);
using OCI_GetCANControllerStatusFn = OCI_ErrorCode (*)(OCI_ControllerHandle, OCI_CANControllerStatus*);
using OCI_GetTimerCapabilitiesFn = OCI_ErrorCode (*)(OCI_ControllerHandle, OCI_TimerCapabilities*);
using OCI_GetTimerValueFn = OCI_ErrorCode (*)(OCI_ControllerHandle, OCI_Time*);
using OCI_GetErrorFn = OCI_ErrorCode (*)(OCI_Handle, OCI_ErrorCode, char*, uint32_t);
using OCI_CreateCANRxQueueFn = OCI_ErrorCode (*)(
    OCI_ControllerHandle, OCI_CANRxQueueConfiguration*, OCI_QueueHandle*);
using OCI_CreateCANTxQueueFn = OCI_ErrorCode (*)(
    OCI_ControllerHandle, OCI_CANTxQueueConfiguration*, OCI_QueueHandle*);
using OCI_DestroyCANRxQueueFn = OCI_ErrorCode (*)(OCI_QueueHandle);
using OCI_DestroyCANTxQueueFn = OCI_ErrorCode (*)(OCI_QueueHandle);
using OCI_ResetQueueFn = OCI_ErrorCode (*)(OCI_QueueHandle);
using OCI_AddCANFrameFilterExFn = OCI_ErrorCode (*)(OCI_QueueHandle, OCI_CANRxFilterEx**, uint32_t);
using OCI_AddCANBusEventFilterFn = OCI_ErrorCode (*)(OCI_QueueHandle, OCI_CANEventFilter*, uint32_t);
using OCI_AddCANErrorFrameFilterFn = OCI_ErrorCode (*)(OCI_QueueHandle, OCI_CANErrorFrameFilter*, uint32_t);
using OCI_AddQueueEventFilterFn = OCI_ErrorCode (*)(OCI_QueueHandle, OCI_QueueEventFilter*, uint32_t);
using OCI_RemoveCANFrameFilterExFn = OCI_ErrorCode (*)(OCI_QueueHandle, OCI_CANRxFilterEx**, uint32_t);
using OCI_ReadCANDataExFn = OCI_ErrorCode (*)(
    OCI_QueueHandle, OCI_Time, OCI_CANMessageEx**, uint32_t, uint32_t*, uint32_t*);
using OCI_WriteCANDataExFn = OCI_ErrorCode (*)(
    OCI_QueueHandle, OCI_Time, OCI_CANMessageEx**, uint32_t, uint32_t*);
} // namespace boa
