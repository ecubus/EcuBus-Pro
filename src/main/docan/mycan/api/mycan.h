#pragma once
#include <stdint.h>

#ifdef _WIN32
#  ifdef MYCAN_BUILD_DLL
#    define MYCAN_API __declspec(dllexport)
#  elif defined(MYCAN_STATIC)
#    define MYCAN_API
#  else
#    define MYCAN_API __declspec(dllimport)
#  endif
#else
#  define MYCAN_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

/*
 * MYCAN host library - Windows user-mode driver for the MYCAN USB-CAN FD
 * adapter. Talks to winusb.sys through the WinUSB API; the device is bound
 * automatically by Windows 10/11 from the firmware's MS OS 2.0 (WCID)
 * descriptors, so there is no driver package to install or sign.
 *
 * Wire protocol: see Src/mycan_usb.h in the firmware repository.
 */

#define MYCAN_PROTO_VERSION      1u

#define MYCAN_F_EXT              0x01u
#define MYCAN_F_RTR              0x02u
#define MYCAN_F_FD               0x04u
#define MYCAN_F_BRS              0x08u
#define MYCAN_F_ESI              0x10u

#define MYCAN_START_LISTEN       0x0001u
#define MYCAN_START_FD           0x0002u
#define MYCAN_START_NONISO       0x0004u
#define MYCAN_START_LOOPBACK     0x0008u

#define MYCAN_STATE_WARNING      0x40u
#define MYCAN_STATE_PASSIVE      0x20u
#define MYCAN_STATE_BUS_OFF      0x80u

#define MYCAN_OK                 0
#define MYCAN_ERR_CMD            1
#define MYCAN_ERR_CHANNEL        2
#define MYCAN_ERR_ARG            3
#define MYCAN_ERR_BUSY           4
#define MYCAN_ERR_STATE          5
#define MYCAN_ERR_RUNTIME        6
#define MYCAN_ERR_PAYLOAD        7

#define MYCAN_MAX_CHANNELS       2
#define MYCAN_ASYNC_BATCH_MAX    8
#define MYCAN_MAX_DATA           64
#define MYCAN_PATH_MAX           512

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
} mycan_info_t;

typedef struct
{
  uint32_t nominal_bitrate;
  uint16_t nominal_sample_permille;
  uint16_t nominal_sjw_permille;
  uint32_t data_bitrate;
  uint16_t data_sample_permille;
  uint16_t data_sjw_permille;
} mycan_timing_t;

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
} mycan_status_t;

typedef struct
{
  uint32_t id;
  uint8_t  flags;            /* MYCAN_F_* */
  uint8_t  len;              /* data bytes, 0..64 */
  uint8_t  channel;
  uint8_t  seq;              /* EVT_RX sequence or EVT_TX_DONE tag */
  uint64_t timestamp_us;
  uint8_t  data[MYCAN_MAX_DATA];
} mycan_frame_t;

typedef struct
{
  uint8_t  type;             /* event type 0x81..0x86, see mycan_usb.h in firmware */
  uint8_t  channel;
  uint8_t  flags;
  uint8_t  seq;
  uint16_t arg;
  uint16_t len;
  uint8_t  data[80];
} mycan_event_t;

typedef struct
{
  char path[MYCAN_PATH_MAX];
  char hardware_id[160];
} mycan_dev_info_t;
#pragma pack(pop)

/* event type values (mirror of firmware) */
#define MYCAN_EVT_INFO           0x81u
#define MYCAN_EVT_ACK            0x82u
#define MYCAN_EVT_RX             0x83u
#define MYCAN_EVT_STATUS         0x84u
#define MYCAN_EVT_TX_DONE        0x85u
#define MYCAN_EVT_ERROR          0x86u

typedef struct mycan_device mycan_device_t;

/* One exclusive handle per device. Commands are serialized internally.
 * Use one event consumer. Join all callers before closing the handle.
 * Channel indices start at zero. Command errors are negative MYCAN_ERR_*
 * or -100 USB, -101 reply timeout, -102 protocol mismatch. A TX timeout
 * does not guarantee that the frame was not sent. Stop before restarting.
 * A successful START clears the channel's standard and extended filters.
 * Filter matches when ((rx_id ^ id) & mask) == 0 for its ID format. */
/* --- enumeration / lifecycle ------------------------------------- */
MYCAN_API int  mycan_list(mycan_dev_info_t *devs, int max_devs);
MYCAN_API mycan_device_t *mycan_open(int index);
MYCAN_API void mycan_close(mycan_device_t *dev);

/* --- channel control --------------------------------------------- */
MYCAN_API int mycan_get_info(mycan_device_t *dev, mycan_info_t *info, int timeout_ms);
MYCAN_API int mycan_start(mycan_device_t *dev, uint8_t channel, uint16_t flags,
                          const mycan_timing_t *timing, int timeout_ms);
MYCAN_API int mycan_stop(mycan_device_t *dev, uint8_t channel, int timeout_ms);
MYCAN_API int mycan_set_filter(mycan_device_t *dev, uint8_t channel, int extended,
                               uint32_t id, uint32_t mask, int timeout_ms);
MYCAN_API int mycan_get_status(mycan_device_t *dev, uint8_t channel,
                               mycan_status_t *status, int timeout_ms);

/* --- data path ---------------------------------------------------- */
/* Sends one frame and waits for its completion (EVT_TX_DONE) or an error
 * ACK. Returns 0 on success, -MYCAN_ERR_* when the adapter rejected it,
 * -100 on transport failure, -101 on timeout. */
MYCAN_API int mycan_send(mycan_device_t *dev, uint8_t channel, const mycan_frame_t *frame,
                         int timeout_ms);

/* Same as mycan_send, and stores the adapter timestamp captured in
 * EVT_TX_DONE (microseconds on the device clock) into *timestamp on success. */
MYCAN_API int mycan_send_timestamp(mycan_device_t *dev, uint8_t channel,
                                   const mycan_frame_t *frame, uint64_t *timestamp,
                                   int timeout_ms);

/* Pops the next event (RX frame, TX_DONE, error ACK, status change, ...).
 * Returns 1 when an event was returned, 0 on timeout, -1 on disconnect,
 * -103 on queue overflow (events were lost). */
MYCAN_API int mycan_wait_event(mycan_device_t *dev, mycan_event_t *ev, int timeout_ms);

/* Asynchronous transmit: queues one frame or a small batch in a single USB
 * write and returns without waiting for EVT_TX_DONE. The returned sequence
 * number (1..255) matches the later MYCAN_EVT_TX_DONE event (or an error
 * MYCAN_EVT_ACK) from mycan_wait_event(). Up to 8 frames per batch.
 * Returns the sequence number (>0) for mycan_send_async, 0 for
 * mycan_send_async_batch, or a negative error. */
MYCAN_API int mycan_send_async(mycan_device_t *dev, uint8_t channel,
                               const mycan_frame_t *frame, int timeout_ms);
MYCAN_API int mycan_send_async_batch(mycan_device_t *dev, const uint8_t *channels,
                                     const mycan_frame_t *frames, int count,
                                     uint8_t *seqs, int timeout_ms);

/* EcuBus: retire a tag only after matching its TX_DONE or error ACK.
 * On timeout, leave the tag reserved until the late reply or device close. */
MYCAN_API void mycan_retire_tx(mycan_device_t *dev, uint8_t channel, uint8_t seq);

/* --- helpers ------------------------------------------------------ */
MYCAN_API int  mycan_parse_rx(const mycan_event_t *ev, mycan_frame_t *frame);
MYCAN_API int  mycan_parse_tx_done(const mycan_event_t *ev, uint64_t *timestamp);
MYCAN_API int  mycan_bitrate_to_timing(uint32_t nominal, uint32_t data, int fd,
                                       mycan_timing_t *timing);
MYCAN_API void mycan_flush(mycan_device_t *dev);

#ifdef __cplusplus
}
#endif
