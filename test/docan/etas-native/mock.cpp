// In-memory BOA test double. No vendor libraries, drivers or USB access.
#include "../../../src/main/docan/etas/inc/boa.h"
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <mutex>

using namespace boa;
#define API extern "C" __declspec(dllexport) BOA_ResultCode
constexpr BOA_ResultCode invalid = 0x80000001;
constexpr uint32_t frequency = 4000000;

API CSI_CreateProtocolTree(const char* prefix, CSI_NodeRange range, CSI_Tree** tree) {
    if (*prefix || range.min != CSI_NODE_MIN || range.max != CSI_NODE_MAX) return invalid;
    auto nodes = new CSI_Tree[4]{};
    strcpy_s(nodes[0].item.uriName, "USB");
    strcpy_s(nodes[1].item.uriName, "ES582.1:12345678");
    strcpy_s(nodes[2].item.uriName, "CAN:1");
    strcpy_s(nodes[3].item.uriName, "CAN:2");
    nodes[0].child = nodes + 1;
    nodes[1].child = nodes + 2;
    nodes[2].sibling = nodes + 3;
    *tree = nodes;
    return OCI_SUCCESS;
}

API CSI_DestroyProtocolTree(CSI_Tree* tree) {
    delete[] tree;
    return OCI_SUCCESS;
}

// Controller handles 1 and 2 share a bus. Each has an RX handle (11,12)
// and a TX handle (21,22). Tests exchange one frame at a time.
struct Port {
    bool created, open, fd, rx, tx, filter, busEvents, errorFrames, queueEvents;
    OCI_CANConfiguration config;
    OCI_CANMessageEx pending;
};
static Port ports[3]{};
static std::mutex lock;
static std::condition_variable ready;

API OCI_CreateCANControllerNoSearch(const char* uri, const BOA_Version* v, CSI_Tree* tree,
                                    OCI_ControllerHandle* handle) {
    if (!tree || v->majorVersion != 1 || v->minorVersion != 4) return invalid;
    if (!strcmp(uri, "ETAS://USB/ES582.1:12345678/CAN:1")) *handle = 1;
    else if (!strcmp(uri, "ETAS://USB/ES582.1:12345678/CAN:2")) *handle = 2;
    else return invalid;
    auto& p = ports[*handle];
    if (p.created) return invalid;
    p.created = true;
    return OCI_SUCCESS;
}

API OCI_OpenCANController(OCI_ControllerHandle id, OCI_CANConfiguration* cfg,
                          OCI_CANControllerProperties* props) {
    bool classic1M = !cfg->canFDEnabled && cfg->baudrate == 1000000 && cfg->samplePoint == 70;
    if ((!classic1M && (cfg->baudrate != 500000 || cfg->samplePoint != 80)) ||
        cfg->BTL_Cycles != 10 || cfg->SJW != (classic1M ? 2u : 1u) ||
        props->mode != OCI_CONTROLLER_MODE_RUNNING || !ports[id].created) return invalid;
    const auto& fd = cfg->canFDConfig;
    if (cfg->canFDEnabled && (fd.dataBitRate != 2000000 || fd.dataSamplePoint != 75 ||
        fd.canFdTxConfig != OCI_CANFDTX_USE_CAN_AND_CANFD_FRAMES ||
        fd.canFdRxConfig.canFdRxMode != OCI_CANFDRXMODE_CANFD_FRAMES_USING_CANFD_MESSAGE))
        return invalid;
    ports[id].open = true;
    ports[id].fd = cfg->canFDEnabled != 0;
    ports[id].config = *cfg;
    if (classic1M) {
        ports[id].config.samplesPerBit = OCI_CAN_ONE_SAMPLE_PER_BIT;
        return OCI_WARN_PARAM_ADAPTED;
    }
    return OCI_SUCCESS;
}

API OCI_GetCANConfiguration(OCI_ControllerHandle id, OCI_CANConfiguration* cfg) {
    if (!ports[id].open) return invalid;
    if (ports[id].config.busParticipationMode == OCI_BUSMODE_PASSIVE)
        return OCI_ERR_NOT_IMPLEMENTED;
    *cfg = ports[id].config;
    return OCI_SUCCESS;
}

API OCI_CloseCANController(OCI_ControllerHandle id) {
    if (ports[id].tx || ports[id].rx) return invalid;
    ports[id].open = false;
    return OCI_SUCCESS;
}

API OCI_DestroyCANController(OCI_ControllerHandle id) {
    if (ports[id].open) return invalid;
    ports[id] = {};
    return OCI_SUCCESS;
}

API OCI_GetTimerCapabilities(OCI_ControllerHandle, OCI_TimerCapabilities* timer) {
    timer->tickFrequency = frequency;
    return OCI_SUCCESS;
}

API OCI_GetCANControllerCapabilities(OCI_ControllerHandle, OCI_CANControllerCapabilities* caps) {
    caps->busEvents = OCI_CAN_STATE_ACTIVE | OCI_CAN_STATE_BUSOFF;
    caps->errorFrames = 4 | 16; // ACK, CRC
    return OCI_SUCCESS;
}

API OCI_CreateCANRxQueue(OCI_ControllerHandle id, OCI_CANRxQueueConfiguration* cfg,
                         OCI_QueueHandle* queue) {
    if (!ports[id].open || cfg->selfReceptionMode != OCI_SELF_RECEPTION_OFF) return invalid;
    *queue = id + 10;
    ports[id].rx = true;
    return OCI_SUCCESS;
}

API OCI_CreateCANTxQueue(OCI_ControllerHandle id, OCI_CANTxQueueConfiguration*, OCI_QueueHandle* queue) {
    if (!ports[id].open) return invalid;
    *queue = id + 20;
    ports[id].tx = true;
    return OCI_SUCCESS;
}

API OCI_DestroyCANRxQueue(OCI_QueueHandle queue) {
    if (queue != 11 && queue != 12) return invalid;
    ports[queue - 10].rx = false;
    return OCI_SUCCESS;
}

API OCI_DestroyCANTxQueue(OCI_QueueHandle queue) {
    if (queue != 21 && queue != 22) return invalid;
    ports[queue - 20].tx = false;
    return OCI_SUCCESS;
}

API OCI_AddCANFrameFilterEx(OCI_QueueHandle queue, OCI_CANRxFilterEx** filters, uint32_t count) {
    if ((queue != 11 && queue != 12) || count != 1 || filters[0]->frameIDMask ||
        filters[0]->flagsMask != OCI_CAN_MSG_FLAG_SELFRECEPTION) return invalid;
    ports[queue - 10].filter = true;
    return OCI_SUCCESS;
}

API OCI_AddCANBusEventFilter(OCI_QueueHandle queue, OCI_CANEventFilter* filter, uint32_t count) {
    if (count != 1 || filter->destination != 1 || filter->eventCode != OCI_CAN_STATE_BUSOFF)
        return invalid;
    ports[queue - 10].busEvents = true;
    return OCI_SUCCESS;
}

API OCI_AddCANErrorFrameFilter(OCI_QueueHandle queue, OCI_CANErrorFrameFilter* filter, uint32_t count) {
    if (count != 1 || filter->destination != 1 || filter->errorFrame != (4 | 16)) return invalid;
    ports[queue - 10].errorFrames = true;
    return OCI_SUCCESS;
}

API OCI_AddQueueEventFilter(OCI_QueueHandle queue, OCI_QueueEventFilter* filter, uint32_t count) {
    if (count != 1 || filter->destination != 1 || filter->eventCode != OCI_QUEUE_OVERFLOW ||
        filter->sourceQueue != queue) return invalid;
    ports[queue - 10].queueEvents = true;
    return OCI_SUCCESS;
}

API OCI_WriteCANDataEx(OCI_QueueHandle queue, OCI_Time, OCI_CANMessageEx** messages,
                       uint32_t count, uint32_t* remaining) {
    if ((queue != 21 && queue != 22) || count != 1) return invalid;
    std::lock_guard<std::mutex> guard(lock);
    const auto& src = ports[queue - 20];
    auto& dst = ports[3 - (queue - 20)];
    if (remaining) *remaining = count;
    if (!src.tx || !dst.rx || !dst.filter) return invalid;
    if (dst.pending.type) return OCI_ERR_QUEUE_IS_FULL;
    // A real flow control frame must be newer than the first frame it acknowledges.
    using Clock = std::chrono::steady_clock;
    static const auto epoch = Clock::now();
    const auto elapsed = std::chrono::duration_cast<std::chrono::microseconds>(Clock::now() - epoch);
    auto copy = [&](auto& rx, const auto& tx, uint8_t size) {
        rx.frameID = tx.frameID;
        rx.flags = tx.flags;
        rx.timeStamp = frequency / 4 + elapsed.count() * (frequency / 1000000);
        memcpy(rx.data, tx.data, size);
    };
    const auto& msg = *messages[0];
    auto& out = dst.pending;
    if (msg.type == OCI_CAN_TX_MESSAGE) {
        const auto& tx = msg.data.txMessage;
        if (tx.dlc > 8) return invalid;
        if (!tx.dlc && tx.frameID == 0x703) return OCI_ERR_QUEUE_IS_FULL;
        out.type = OCI_CAN_RX_MESSAGE;
        // Exercise a raw classical CAN DLC above 8 on the receiving side.
        out.data.rxMessage.dlc = tx.dlc == 8 ? 15 : tx.dlc;
        copy(out.data.rxMessage, tx, tx.dlc);
        // Zero-length test commands inject events only if the driver subscribed.
        if (!tx.dlc && tx.frameID >= 0x700 && tx.frameID <= 0x702) {
            const auto stamp = out.data.rxMessage.timeStamp;
            if (tx.frameID == 0x700 && dst.busEvents) {
                out.type = OCI_CAN_BUS_EVENT;
                out.data.canEventMessage = {stamp, 0, OCI_CAN_STATE_BUSOFF, 1};
            } else if (tx.frameID == 0x701 && dst.queueEvents) {
                out.type = OCI_CAN_QUEUE_EVENT;
                out.data.queueEventMessage = {stamp, 0, OCI_QUEUE_OVERFLOW, 1};
            } else if (tx.frameID == 0x702 && dst.errorFrames) {
                out.type = OCI_CAN_ERROR_FRAME;
                // Vary the error with the test channel configuration.
                const bool crc = dst.config.baudrate == 1000000;
                out.data.errorFrameMessage = {stamp, 0, crc ? 0u : 0xffffffffu, 0, 0, 0, crc ? 16u : 4u, 1};
            }
        }
    } else if (msg.type == OCI_CANFDTX_MESSAGE) {
        const auto& tx = msg.data.canFDTxMessage;
        if (!src.fd || !dst.fd || tx.size > 64 || !(tx.flags & OCI_CAN_MSG_FLAG_FD_DATA))
            return invalid;
        out.type = OCI_CANFDRX_MESSAGE;
        out.data.canFDRxMessage.size = tx.size;
        copy(out.data.canFDRxMessage, tx, tx.size);
    } else return invalid;
    if (remaining) *remaining = 0;
    ready.notify_all();
    return OCI_SUCCESS;
}

API OCI_ReadCANDataEx(OCI_QueueHandle queue, OCI_Time, OCI_CANMessageEx** messages,
                      uint32_t capacity, uint32_t* count, uint32_t* remaining) {
    if ((queue != 11 && queue != 12) || !capacity || !remaining) return invalid;
    std::unique_lock<std::mutex> guard(lock);
    auto& slot = ports[queue - 10].pending;
    ready.wait_for(guard, std::chrono::milliseconds(5), [&] { return slot.type != 0; });
    *count = slot.type ? 1 : 0;
    *remaining = 0;
    if (*count) {
        if (slot.type == OCI_CAN_RX_MESSAGE && !slot.data.rxMessage.dlc &&
            slot.data.rxMessage.frameID == 0x705)
            messages[0] = nullptr;
        else
            *messages[0] = slot;
        slot = {};
    }
    return OCI_SUCCESS;
}
