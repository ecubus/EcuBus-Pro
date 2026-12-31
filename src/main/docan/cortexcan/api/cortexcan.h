#pragma once
#include <stdint.h>

#ifdef _WIN32
#  ifdef CORTEXCAN_BUILD_DLL
#    define CORTEXCAN_API __declspec(dllexport)
#  elif defined(CORTEXCAN_STATIC)
#    define CORTEXCAN_API
#  else
#    define CORTEXCAN_API __declspec(dllimport)
#  endif
#else
#  define CORTEXCAN_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

/*
 * CortexCAN host library - Windows user-mode driver for the CortexCAN USB-CAN FD
 * adapter. Talks to winusb.sys through the WinUSB API; the device is bound
 * automatically by Windows 10/11 from the firmware's MS OS 2.0 (WCID)
 * descriptors, so there is no driver package to install or sign.
 *
 * Wire protocol: see Src/cortexcan_usb.h in the firmware repository.
 */

#define CORTEXCAN_PROTO_VERSION      1u

#define CORTEXCAN_F_EXT              0x01u
#define CORTEXCAN_F_RTR              0x02u
#define CORTEXCAN_F_FD               0x04u
#define CORTEXCAN_F_BRS              0x08u
#define CORTEXCAN_F_ESI              0x10u

#define CORTEXCAN_START_LISTEN       0x0001u
#define CORTEXCAN_START_FD           0x0002u
#define CORTEXCAN_START_NONISO       0x0004u
#define CORTEXCAN_START_LOOPBACK     0x0008u

#define CORTEXCAN_STATE_WARNING      0x40u
#define CORTEXCAN_STATE_PASSIVE      0x20u
#define CORTEXCAN_STATE_BUS_OFF      0x80u

#define CORTEXCAN_OK                 0
#define CORTEXCAN_ERR_CMD            1
#define CORTEXCAN_ERR_CHANNEL        2
#define CORTEXCAN_ERR_ARG            3
#define CORTEXCAN_ERR_BUSY           4
#define CORTEXCAN_ERR_STATE          5
#define CORTEXCAN_ERR_RUNTIME        6
#define CORTEXCAN_ERR_PAYLOAD        7

#define CORTEXCAN_MAX_CHANNELS       2
#define CORTEXCAN_ASYNC_BATCH_MAX    8
#define CORTEXCAN_MAX_DATA           64
#define CORTEXCAN_PATH_MAX           512

#pragma pack(push, 1)
typedef struct
{
  uint8_t  proto_version;
  uint8_t  channels;
  uint8_t  max_payload;
  uint8_t  reserved0;
  uint32_t fw_date;
  uint32_t caps;
  uint8_t  fw_version[4];
  uint8_t  reserved[8];
} cortexcan_info_t;

typedef struct
{
  uint32_t nominal_bitrate;
  uint16_t nominal_sample_permille;
  uint16_t nominal_sjw_permille;
  uint32_t data_bitrate;
  uint16_t data_sample_permille;
  uint16_t data_sjw_permille;
} cortexcan_timing_t;

typedef struct
{
  uint8_t  state;
  uint8_t  tx_err;
  uint8_t  rx_err;
  uint8_t  lec;
  uint8_t  dlec;
  uint8_t  reserved0[3];
  uint32_t tx_msgs;
  uint32_t rx_msgs;
  uint32_t tx_errs;
  uint32_t rx_ovfs;
} cortexcan_status_t;

typedef struct
{
  uint32_t id;
  uint8_t  flags;            /* CORTEXCAN_F_* */
  uint8_t  len;              /* data bytes, 0..64 */
  uint8_t  channel;
  uint8_t  seq;              /* EVT_RX sequence or EVT_TX_DONE tag */
  uint64_t timestamp_us;
  uint8_t  data[CORTEXCAN_MAX_DATA];
} cortexcan_frame_t;

typedef struct
{
  uint8_t  type;             /* event type 0x81..0x86, see cortexcan_usb.h in firmware */
  uint8_t  channel;
  uint8_t  flags;
  uint8_t  seq;
  uint16_t arg;
  uint16_t len;
  uint8_t  data[80];
} cortexcan_event_t;

typedef struct
{
  char path[CORTEXCAN_PATH_MAX];
  char hardware_id[160];
} cortexcan_dev_info_t;
#pragma pack(pop)

/* event type values (mirror of firmware) */
#define CORTEXCAN_EVT_INFO           0x81u
#define CORTEXCAN_EVT_ACK            0x82u
#define CORTEXCAN_EVT_RX             0x83u
#define CORTEXCAN_EVT_STATUS         0x84u
#define CORTEXCAN_EVT_TX_DONE        0x85u
#define CORTEXCAN_EVT_ERROR          0x86u

typedef struct cortexcan_device cortexcan_device_t;

/* One exclusive handle per device. Commands are serialized internally.
 * Use one event consumer. Join all callers before closing the handle.
 * Channel indices start at zero. Command errors are negative CORTEXCAN_ERR_*
 * or -100 USB, -101 reply timeout, -102 protocol mismatch. A TX timeout
 * does not guarantee that the frame was not sent. Stop before restarting.
 * A successful START clears the channel's standard and extended filters.
 * Filter matches when ((rx_id ^ id) & mask) == 0 for its ID format. */
/* --- enumeration / lifecycle ------------------------------------- */
CORTEXCAN_API int  cortexcan_list(cortexcan_dev_info_t *devs, int max_devs);
CORTEXCAN_API cortexcan_device_t *cortexcan_open(int index);
CORTEXCAN_API void cortexcan_close(cortexcan_device_t *dev);

/* --- channel control --------------------------------------------- */
CORTEXCAN_API int cortexcan_get_info(cortexcan_device_t *dev, cortexcan_info_t *info, int timeout_ms);
CORTEXCAN_API int cortexcan_start(cortexcan_device_t *dev, uint8_t channel, uint16_t flags,
                          const cortexcan_timing_t *timing, int timeout_ms);
CORTEXCAN_API int cortexcan_stop(cortexcan_device_t *dev, uint8_t channel, int timeout_ms);
CORTEXCAN_API int cortexcan_set_filter(cortexcan_device_t *dev, uint8_t channel, int extended,
                               uint32_t id, uint32_t mask, int timeout_ms);
CORTEXCAN_API int cortexcan_get_status(cortexcan_device_t *dev, uint8_t channel,
                               cortexcan_status_t *status, int timeout_ms);

/* --- data path ---------------------------------------------------- */
/* Sends one frame and waits for its completion (EVT_TX_DONE) or an error
 * ACK. Returns 0 on success, -CORTEXCAN_ERR_* when the adapter rejected it,
 * -100 on transport failure, -101 on timeout. */
CORTEXCAN_API int cortexcan_send(cortexcan_device_t *dev, uint8_t channel, const cortexcan_frame_t *frame,
                         int timeout_ms);

/* Same as cortexcan_send, and stores the adapter timestamp captured in
 * EVT_TX_DONE (microseconds on the device clock) into *timestamp on success. */
CORTEXCAN_API int cortexcan_send_timestamp(cortexcan_device_t *dev, uint8_t channel,
                                   const cortexcan_frame_t *frame, uint64_t *timestamp,
                                   int timeout_ms);

/* Pops the next event (RX frame, TX_DONE, error ACK, status change, ...).
 * Returns 1 when an event was returned, 0 on timeout, -1 on disconnect,
 * -103 on queue overflow (events were lost). */
CORTEXCAN_API int cortexcan_wait_event(cortexcan_device_t *dev, cortexcan_event_t *ev, int timeout_ms);

/* Asynchronous transmit: queues one frame or a small batch in a single USB
 * write and returns without waiting for EVT_TX_DONE. The returned sequence
 * number (1..255) matches the later CORTEXCAN_EVT_TX_DONE event (or an error
 * CORTEXCAN_EVT_ACK) from cortexcan_wait_event(). Up to 8 frames per batch.
 * Returns the sequence number (>0) for cortexcan_send_async, 0 for
 * cortexcan_send_async_batch, or a negative error. */
CORTEXCAN_API int cortexcan_send_async(cortexcan_device_t *dev, uint8_t channel,
                               const cortexcan_frame_t *frame, int timeout_ms);
CORTEXCAN_API int cortexcan_send_async_batch(cortexcan_device_t *dev, const uint8_t *channels,
                                     const cortexcan_frame_t *frames, int count,
                                     uint8_t *seqs, int timeout_ms);

/* EcuBus: retire a tag only after matching its TX_DONE or error ACK.
 * On timeout, leave the tag reserved until the late reply or device close. */
CORTEXCAN_API void cortexcan_retire_tx(cortexcan_device_t *dev, uint8_t channel, uint8_t seq);

/* --- helpers ------------------------------------------------------ */
CORTEXCAN_API int  cortexcan_parse_rx(const cortexcan_event_t *ev, cortexcan_frame_t *frame);
CORTEXCAN_API int  cortexcan_parse_tx_done(const cortexcan_event_t *ev, uint64_t *timestamp);
CORTEXCAN_API int  cortexcan_bitrate_to_timing(uint32_t nominal, uint32_t data, int fd,
                                       cortexcan_timing_t *timing);
CORTEXCAN_API void cortexcan_flush(cortexcan_device_t *dev);

#ifdef __cplusplus
}
#endif
