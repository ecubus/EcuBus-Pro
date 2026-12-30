/*
 * CortexCAN host library - WinUSB user-mode driver for the CortexCAN USB-CAN FD
 * adapter. No kernel driver, no INF: Windows 10/11 binds winusb.sys from the
 * firmware's MS OS 2.0 descriptors (WCID), and this DLL talks to it through
 * the WinUSB API.
 */
#define WIN32_LEAN_AND_MEAN
#define _CRT_SECURE_NO_WARNINGS
#include <windows.h>
#include <setupapi.h>
#include <winusb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "cortexcan.h"

#define CORTEXCAN_Q_SIZE        512
#define CORTEXCAN_PARSE_SIZE    512
#define CORTEXCAN_PACKET        64

/* device interface GUID advertised by the firmware's MS OS 2.0 descriptors */
static const GUID cortexcan_iface_guid =
  { 0x2C4E6A10, 0x7B3D, 0x4F1E, { 0x9A, 0x55, 0x0D, 0x8C, 0x1B, 0x2E, 0x3F, 0x40 } };
/* command types (firmware Src/cortexcan_usb.h) */
#define CMD_GET_INFO     0x01
#define CMD_START        0x02
#define CMD_STOP         0x03
#define CMD_SET_FILTER   0x04
#define CMD_TX           0x10
#define CMD_GET_STATUS   0x11

struct cortexcan_device
{
  HANDLE file;
  WINUSB_INTERFACE_HANDLE winusb;
  UCHAR pipe_in;
  UCHAR pipe_out;
  HANDLE thread;
  HANDLE read_event;
  volatile LONG stop;
  CRITICAL_SECTION lock;
  HANDLE ev_avail;
  CRITICAL_SECTION command;
  HANDLE reply_ready;
  uint8_t waiting, channel, expected, active;
  cortexcan_event_t reply;
  cortexcan_event_t q[CORTEXCAN_Q_SIZE];
  int q_head, q_tail;
  uint8_t parse[CORTEXCAN_PARSE_SIZE];
  int parse_len;
  uint8_t seq, tx_seq;
  uint8_t tx_channel[256]; /* channel + 1 until the consumer retires the tag */
  uint32_t dropped, parse_errors, read_errors;
};

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

static void fill_hwid(const char *path, char *out, size_t outsz)
{
  const char *a = strchr(path, '#');
  const char *b;
  out[0] = 0;
  if (!a) return;
  b = strchr(a + 1, '#');
  if (!b) return;
  if ((size_t)(b - a - 1) >= outsz) return;
  memcpy(out, a + 1, (size_t)(b - a - 1));
  out[b - a - 1] = 0;
}

static int collect(const GUID *guid,
                   cortexcan_dev_info_t *out, int max, int count)
{
  HDEVINFO set = SetupDiGetClassDevsA(guid, NULL, NULL,
                                      DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
  DWORD idx;

  if (set == INVALID_HANDLE_VALUE)
    return count;

  for (idx = 0; count < max; ++idx)
  {
    SP_DEVICE_INTERFACE_DATA did;
    DWORD need = 0;
    SP_DEVICE_INTERFACE_DETAIL_DATA_A *det;

    did.cbSize = sizeof(did);
    if (!SetupDiEnumDeviceInterfaces(set, NULL, guid, idx, &did))
      break;
    (void)SetupDiGetDeviceInterfaceDetailA(set, &did, NULL, 0, &need, NULL);
    if (need == 0)
      continue;
    det = (SP_DEVICE_INTERFACE_DETAIL_DATA_A *)malloc(need);
    if (!det)
      break;
    det->cbSize = sizeof(SP_DEVICE_INTERFACE_DETAIL_DATA_A);
    if (SetupDiGetDeviceInterfaceDetailA(set, &did, det, need, NULL, NULL))
    {
      if (strlen(det->DevicePath) < CORTEXCAN_PATH_MAX)
      {
        int k, dup = 0;
        for (k = 0; k < count; ++k)
          if (_stricmp(out[k].path, det->DevicePath) == 0)
            dup = 1;
        if (!dup)
        {
          strncpy(out[count].path, det->DevicePath, CORTEXCAN_PATH_MAX - 1);
          out[count].path[CORTEXCAN_PATH_MAX - 1] = 0;
          fill_hwid(out[count].path, out[count].hardware_id, sizeof(out[count].hardware_id));
          ++count;
        }
      }
    }
    free(det);
  }
  SetupDiDestroyDeviceInfoList(set);
  return count;
}

int cortexcan_list(cortexcan_dev_info_t *devs, int max_devs)
{
  if (!devs || max_devs <= 0) return 0;
  return collect(&cortexcan_iface_guid, devs, max_devs, 0);
}

/* ------------------------------------------------------------------ */
/* overlapped pipe I/O                                                 */
/* ------------------------------------------------------------------ */

/* Keep the read pending across idle periods. Cancelling a read every 50 ms
 * can lose the packet that completes at the timeout boundary. */
static int pipe_read(cortexcan_device_t *d, uint8_t *buf, DWORD *got)
{
  OVERLAPPED ov = {0};
  ov.hEvent = d->read_event;
  ResetEvent(ov.hEvent);
  if (WinUsb_ReadPipe(d->winusb, d->pipe_in, buf, CORTEXCAN_PACKET, got, &ov)) return 0;
  if (GetLastError() != ERROR_IO_PENDING) return -1;
  if (InterlockedCompareExchange(&d->stop, 0, 0)) CancelIoEx(d->file, &ov);
  return WinUsb_GetOverlappedResult(d->winusb, &ov, got, TRUE) ? 0 : -1;
}

static int pipe_write(HANDLE file, WINUSB_INTERFACE_HANDLE w, UCHAR pipe,
                      const uint8_t *buf, DWORD len, DWORD timeout)
{
  OVERLAPPED ov;
  HANDLE ev;
  BOOL ok;
  DWORD e, w8, written = 0;
  int rc = 0;

  ev = CreateEventA(NULL, TRUE, FALSE, NULL);
  if (!ev)
    return -1;
  memset(&ov, 0, sizeof(ov));
  ov.hEvent = ev;
  ok = WinUsb_WritePipe(w, pipe, (PUCHAR)buf, len, &written, &ov);
  if (ok)
  {
    rc = (written == len) ? 0 : -1;
  }
  else if ((e = GetLastError()) == ERROR_IO_PENDING)
  {
    w8 = WaitForSingleObject(ev, timeout);
    if (w8 != WAIT_OBJECT_0)
    {
      CancelIoEx(file, &ov);
      (void)WinUsb_GetOverlappedResult(w, &ov, &written, TRUE);
      rc = -1;
    }
    else if (WinUsb_GetOverlappedResult(w, &ov, &written, FALSE) && written == len)
    {
      rc = 0;
    }
    else
    {
      rc = -1;
    }
  }
  else
  {
    rc = -1;
  }
  CloseHandle(ev);
  return rc;
}

/* ------------------------------------------------------------------ */
/* event queue                                                         */
/* ------------------------------------------------------------------ */

static void q_push(struct cortexcan_device *d, const cortexcan_event_t *ev)
{
  EnterCriticalSection(&d->lock);
  /* RX has its own sequence space. Never let a reader consume a command reply. */
  if (d->waiting && ev->seq == d->waiting && ev->channel == d->channel &&
      (ev->type == d->expected || ev->type == CORTEXCAN_EVT_ACK)) {
    d->reply = *ev;
    d->waiting = 0;
    SetEvent(d->reply_ready);
  } else if (ev->type == CORTEXCAN_EVT_RX || ev->type == CORTEXCAN_EVT_TX_DONE ||
             (ev->type == CORTEXCAN_EVT_ACK && ev->arg) ||
             (ev->type == CORTEXCAN_EVT_STATUS && !ev->seq) ||
             ev->type == CORTEXCAN_EVT_ERROR) {
    int next = (d->q_head + 1) % CORTEXCAN_Q_SIZE;
    if (next == d->q_tail) {
      ++d->dropped;
      d->q_tail = (d->q_tail + 1) % CORTEXCAN_Q_SIZE;
    }
    d->q[d->q_head] = *ev;
    d->q_head = next;
    SetEvent(d->ev_avail);
  }
  LeaveCriticalSection(&d->lock);
}

static void parse_feed(struct cortexcan_device *d, const uint8_t *data, int len)
{
  while (len > 0)
  {
    int room = (int)sizeof(d->parse) - d->parse_len;
    int n = (len < room) ? len : room;
    memcpy(d->parse + d->parse_len, data, (size_t)n);
    d->parse_len += n;
    data += n;
    len -= n;

    for (;;)
    {
      uint16_t plen;
      cortexcan_event_t ev;
      int used;

      if (d->parse_len < 8)
        break;
      memcpy(&plen, d->parse + 4, 2);
      if (plen > sizeof(ev.data))
      {
        ++d->parse_errors;
        d->parse_len = 0;
        break;
      }
      if (d->parse_len < 8 + (int)plen)
        break;
      memset(&ev, 0, sizeof(ev));
      ev.type = d->parse[0];
      ev.channel = d->parse[1];
      ev.flags = d->parse[2];
      ev.seq = d->parse[3];
      memcpy(&ev.arg, d->parse + 6, 2);
      ev.len = plen;
      if (plen)
        memcpy(ev.data, d->parse + 8, plen);
      used = 8 + (int)plen;
      d->parse_len -= used;
      if (d->parse_len)
        memmove(d->parse, d->parse + used, (size_t)d->parse_len);
      q_push(d, &ev);
      if (d->parse_len < 8)
        break;
    }
  }
}

static DWORD WINAPI reader_proc(LPVOID arg)
{
  struct cortexcan_device *d = (struct cortexcan_device *)arg;
  uint8_t buf[CORTEXCAN_PACKET];

  while (!InterlockedCompareExchange(&d->stop, 0, 0))
  {
    DWORD got = 0;
    if (pipe_read(d, buf, &got) < 0) {
      ++d->read_errors;
      InterlockedExchange(&d->stop, 1);
      SetEvent(d->ev_avail);
      SetEvent(d->reply_ready);
      break;
    }
    if (got)
      parse_feed(d, buf, (int)got);
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* open / close                                                        */
/* ------------------------------------------------------------------ */

void cortexcan_close(cortexcan_device_t *d)
{
  if (!d)
    return;
  for (uint8_t ch = 0; ch < CORTEXCAN_MAX_CHANNELS; ch++)
    if (d->active & (1u << ch)) (void)cortexcan_stop(d, ch, 300);
  InterlockedExchange(&d->stop, 1);
  if (d->ev_avail) SetEvent(d->ev_avail);
  if (d->file)
    CancelIoEx(d->file, NULL);
  if (d->winusb && d->pipe_in)
    WinUsb_AbortPipe(d->winusb, d->pipe_in);
  if (d->thread)
  {
    WaitForSingleObject(d->thread, INFINITE);
    CloseHandle(d->thread);
  }
  if (d->winusb)
  {
    WinUsb_Free(d->winusb);
    d->winusb = NULL;
  }
  if (d->file)
  {
    CloseHandle(d->file);
    d->file = NULL;
  }
  if (d->read_event) CloseHandle(d->read_event);
  if (d->ev_avail)   CloseHandle(d->ev_avail);
  if (d->reply_ready) CloseHandle(d->reply_ready);
  DeleteCriticalSection(&d->command);
  DeleteCriticalSection(&d->lock);
  free(d);
}

cortexcan_device_t *cortexcan_open(int index)
{
  cortexcan_dev_info_t devs[16];
  cortexcan_device_t *d;
  int n, i;
  USB_INTERFACE_DESCRIPTOR ifd;
  UCHAR pipe_id;

  n = cortexcan_list(devs, 16);
  if (index < 0 || index >= n)
    return NULL;

  d = (cortexcan_device_t *)calloc(1, sizeof(*d));
  if (!d)
    return NULL;
  InitializeCriticalSection(&d->lock);
  InitializeCriticalSection(&d->command);
  d->read_event = CreateEventA(NULL, TRUE, FALSE, NULL);
  d->ev_avail = CreateEventA(NULL, FALSE, FALSE, NULL);
  d->reply_ready = CreateEventA(NULL, FALSE, FALSE, NULL);
  if (!d->read_event || !d->ev_avail || !d->reply_ready)
  {
    cortexcan_close(d);
    return NULL;
  }

  d->file = CreateFileA(devs[index].path, GENERIC_READ | GENERIC_WRITE,
                        0, NULL, OPEN_EXISTING,
                        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OVERLAPPED, NULL);
  if (d->file == INVALID_HANDLE_VALUE)
  {
    d->file = NULL;
    cortexcan_close(d);
    return NULL;
  }
  if (!WinUsb_Initialize(d->file, &d->winusb))
  {
    d->winusb = NULL;
    cortexcan_close(d);
    return NULL;
  }
  memset(&ifd, 0, sizeof(ifd));
  if (!WinUsb_QueryInterfaceSettings(d->winusb, 0, &ifd))
  {
    cortexcan_close(d);
    return NULL;
  }
  for (i = 0; i < ifd.bNumEndpoints; ++i)
  {
    WINUSB_PIPE_INFORMATION pipe;
    memset(&pipe, 0, sizeof(pipe));
    if (!WinUsb_QueryPipe(d->winusb, 0, (UCHAR)i, &pipe))
      continue;
    if (pipe.PipeType != UsbdPipeTypeBulk)
      continue;
    pipe_id = pipe.PipeId;
    if (pipe_id & 0x80)
      d->pipe_in = pipe_id;
    else
      d->pipe_out = pipe_id;
  }
  if (ifd.bInterfaceClass != 0xff || d->pipe_in != 0x81 || d->pipe_out != 1)
  {
    cortexcan_close(d);
    return NULL;
  }
  d->thread = CreateThread(NULL, 0, reader_proc, d, 0, NULL);
  if (!d->thread)
  {
    cortexcan_close(d);
    return NULL;
  }
  return d;
}

/* ------------------------------------------------------------------ */
/* protocol                                                            */
/* ------------------------------------------------------------------ */

/* d->command serializes allocation across control requests and both channels.
 * A delayed TX_DONE (or negative ACK) must never complete a newer operation. */
static uint8_t next_tx_seq(cortexcan_device_t *d)
{
  /* Reserve 241..255 for control/STOP, even after missing confirmations. */
  for (int i = 0; i < 240; ++i) {
    if (++d->tx_seq > 240) d->tx_seq = 1;
    if (!d->tx_channel[d->tx_seq]) return d->tx_seq;
  }
  return 0;
}

void cortexcan_retire_tx(cortexcan_device_t *d, uint8_t ch, uint8_t seq)
{
  EnterCriticalSection(&d->command);
  if (d->tx_channel[seq] == ch + 1) d->tx_channel[seq] = 0;
  LeaveCriticalSection(&d->command);
}

static int request(cortexcan_device_t *d, uint8_t op, uint8_t ch, uint16_t arg,
                   const void *payload, uint16_t len, uint8_t expected,
                   void *out, uint16_t size, int timeout_ms)
{
  uint8_t buf[88] = {0};
  ULONGLONG start;
  DWORD budget = timeout_ms < 0 ? INFINITE : (DWORD)timeout_ms;
  int result = -100;
  if (ch >= CORTEXCAN_MAX_CHANNELS) return -CORTEXCAN_ERR_CHANNEL;
  if (!d || len > 80 || (len && !payload) || (size && !out)) return -CORTEXCAN_ERR_ARG;
  EnterCriticalSection(&d->command);
  if (++d->seq < 241) d->seq = 241;
  start = GetTickCount64();
  /* Even if START's ACK is lost, attempt STOP at close. */
  if (op == CMD_START) d->active |= (uint8_t)(1u << ch);
  EnterCriticalSection(&d->lock);
  d->waiting = d->seq;
  d->channel = ch;
  d->expected = expected;
  ResetEvent(d->reply_ready);
  LeaveCriticalSection(&d->lock);
  buf[0] = op;
  buf[1] = ch;
  buf[3] = d->seq;
  memcpy(buf + 4, &len, 2);
  memcpy(buf + 6, &arg, 2);
  if (len) memcpy(buf + 8, payload, len);
  if (!InterlockedCompareExchange(&d->stop, 0, 0) &&
      pipe_write(d->file, d->winusb, d->pipe_out, buf, 8u + len, budget) == 0) {
    ULONGLONG elapsed = GetTickCount64() - start;
    if (budget != INFINITE) budget = elapsed >= budget ? 0 : budget - (DWORD)elapsed;
    DWORD wait = WaitForSingleObject(d->reply_ready, budget);
    if (wait == WAIT_TIMEOUT) result = -101;
    else if (wait == WAIT_OBJECT_0 && !InterlockedCompareExchange(&d->stop, 0, 0)) {
      const cortexcan_event_t *ev = &d->reply;
      if (ev->type == CORTEXCAN_EVT_ACK && ev->arg) result = -(int)ev->arg;
      else if (ev->type != expected || ev->len != size || ev->arg) result = -102;
      else {
        if (size) memcpy(out, ev->data, size);
        result = 0;
      }
    }
  }
  EnterCriticalSection(&d->lock);
  d->waiting = 0;
  LeaveCriticalSection(&d->lock);
  if (op == CMD_STOP && result == 0) d->active &= (uint8_t)~(1u << ch);
  LeaveCriticalSection(&d->command);
  return result;
}

int cortexcan_wait_event(cortexcan_device_t *d, cortexcan_event_t *ev, int timeout_ms)
{
  ULONGLONG start = GetTickCount64();
  if (!d || !ev) return -1;
  for (;;) {
    int result = 0;
    EnterCriticalSection(&d->lock);
    if (d->dropped) {
      d->dropped = 0;
      result = -103;
    } else if (d->q_head != d->q_tail) {
      *ev = d->q[d->q_tail];
      d->q_tail = (d->q_tail + 1) % CORTEXCAN_Q_SIZE;
      result = 1;
    }
    LeaveCriticalSection(&d->lock);
    if (result) return result;
    if (InterlockedCompareExchange(&d->stop, 0, 0)) return -1;
    ULONGLONG elapsed = GetTickCount64() - start;
    if (timeout_ms >= 0 && elapsed >= (DWORD)timeout_ms) return 0;
    DWORD wait = timeout_ms < 0 ? INFINITE : (DWORD)timeout_ms - (DWORD)elapsed;
    if (WaitForSingleObject(d->ev_avail, wait) == WAIT_FAILED) return -1;
  }
}

void cortexcan_flush(cortexcan_device_t *d)
{
  if (!d) return;
  EnterCriticalSection(&d->lock);
  d->q_tail = d->q_head;
  d->dropped = 0;
  LeaveCriticalSection(&d->lock);
}

int cortexcan_get_info(cortexcan_device_t *d, cortexcan_info_t *info, int timeout_ms)
{
  int r = request(d, CMD_GET_INFO, 0, 0, NULL, 0, CORTEXCAN_EVT_INFO, info, sizeof(*info), timeout_ms);
  if (!r && (info->proto_version != CORTEXCAN_PROTO_VERSION || !info->channels ||
      info->channels > CORTEXCAN_MAX_CHANNELS || info->max_payload != CORTEXCAN_MAX_DATA)) return -102;
  return r;
}

int cortexcan_start(cortexcan_device_t *d, uint8_t ch, uint16_t flags, const cortexcan_timing_t *t, int ms)
{
  return request(d, CMD_START, ch, flags, t, sizeof(*t), CORTEXCAN_EVT_ACK, NULL, 0, ms);
}

int cortexcan_stop(cortexcan_device_t *d, uint8_t ch, int ms)
{
  return request(d, CMD_STOP, ch, 0, NULL, 0, CORTEXCAN_EVT_ACK, NULL, 0, ms);
}

int cortexcan_set_filter(cortexcan_device_t *d, uint8_t ch, int ext, uint32_t id, uint32_t mask, int ms)
{
  uint32_t pair[2] = {id, mask};
  return request(d, CMD_SET_FILTER, ch, ext ? 1 : 0, pair, sizeof(pair), CORTEXCAN_EVT_ACK, NULL, 0, ms);
}

int cortexcan_get_status(cortexcan_device_t *d, uint8_t ch, cortexcan_status_t *status, int ms)
{
  return request(d, CMD_GET_STATUS, ch, 0, NULL, 0, CORTEXCAN_EVT_STATUS, status, sizeof(*status), ms);
}

int cortexcan_send_timestamp(cortexcan_device_t *d, uint8_t ch, const cortexcan_frame_t *frame,
                         uint64_t *timestamp, int ms)
{
  uint8_t payload[72] = {0};
  uint64_t ts = 0;
  int r;
  if (!frame || frame->len > CORTEXCAN_MAX_DATA) return -CORTEXCAN_ERR_ARG;
  memcpy(payload, &frame->id, 4);
  payload[4] = frame->flags;
  payload[5] = frame->len;
  if (!(frame->flags & CORTEXCAN_F_RTR)) memcpy(payload + 8, frame->data, frame->len);
  r = request(d, CMD_TX, ch, 0, payload, (uint16_t)(8 + frame->len),
              CORTEXCAN_EVT_TX_DONE, &ts, sizeof(ts), ms);
  if (!r && timestamp) *timestamp = ts;
  return r;
}

int cortexcan_send(cortexcan_device_t *d, uint8_t ch, const cortexcan_frame_t *frame, int ms)
{
  return cortexcan_send_timestamp(d, ch, frame, NULL, ms);
}

/* Encode one CMD_TX record (8-byte header + 8-byte frame header + data). */
static int encode_tx_record(uint8_t *buf, uint8_t seq, uint8_t ch,
                            const cortexcan_frame_t *frame)
{
  uint16_t len;
  if (!buf || ch >= CORTEXCAN_MAX_CHANNELS || !frame || frame->len > CORTEXCAN_MAX_DATA)
    return -CORTEXCAN_ERR_ARG;
  len = (uint16_t)(8u + frame->len);
  memset(buf, 0, 8u + len);
  buf[0] = CMD_TX;
  buf[1] = ch;
  buf[3] = seq;
  memcpy(buf + 4, &len, 2);
  memcpy(buf + 8, &frame->id, 4);
  buf[12] = frame->flags;
  buf[13] = frame->len;
  if (!(frame->flags & CORTEXCAN_F_RTR) && frame->len)
    memcpy(buf + 16, frame->data, frame->len);
  return (int)(8u + len);
}

int cortexcan_send_async_batch(cortexcan_device_t *d, const uint8_t *channels,
                           const cortexcan_frame_t *frames, int count,
                           uint8_t *seqs, int timeout_ms)
{
  uint8_t buf[CORTEXCAN_ASYNC_BATCH_MAX * 80];
  int i, off = 0;
  uint8_t tags[CORTEXCAN_ASYNC_BATCH_MAX];
  int rc;

  if (!d || !channels || !frames || count <= 0 || count > CORTEXCAN_ASYNC_BATCH_MAX)
    return -CORTEXCAN_ERR_ARG;
  for (i = 0; i < count; ++i)
    if (channels[i] >= CORTEXCAN_MAX_CHANNELS || frames[i].len > CORTEXCAN_MAX_DATA)
      return -CORTEXCAN_ERR_ARG;

  EnterCriticalSection(&d->command);
  if (InterlockedCompareExchange(&d->stop, 0, 0)) {
    LeaveCriticalSection(&d->command);
    return -100;
  }
  for (i = 0; i < count; ++i) {
    int n;
    tags[i] = next_tx_seq(d);
    n = tags[i] ? encode_tx_record(buf + off, tags[i], channels[i], &frames[i])
                : -CORTEXCAN_ERR_BUSY;
    if (n < 0) {
      while (i > 0) d->tx_channel[tags[--i]] = 0;
      LeaveCriticalSection(&d->command);
      return n;
    }
    d->tx_channel[tags[i]] = channels[i] + 1;
    if (seqs) seqs[i] = tags[i];
    off += n;
  }
  /* A failed/partial USB write may still produce replies. Do not reuse tags. */
  rc = pipe_write(d->file, d->winusb, d->pipe_out, buf, (DWORD)off,
                  timeout_ms < 0 ? INFINITE : (DWORD)timeout_ms);
  LeaveCriticalSection(&d->command);
  return rc == 0 ? 0 : -100;
}

int cortexcan_send_async(cortexcan_device_t *d, uint8_t channel,
                     const cortexcan_frame_t *frame, int timeout_ms)
{
  uint8_t seq = 0;
  int r = cortexcan_send_async_batch(d, &channel, frame, 1, &seq, timeout_ms);
  return r == 0 ? (int)seq : r;
}

int cortexcan_parse_tx_done(const cortexcan_event_t *ev, uint64_t *timestamp)
{
  uint64_t ts;
  if (!ev || !timestamp || ev->type != CORTEXCAN_EVT_TX_DONE ||
      ev->arg != 0 || ev->len != 8u)
    return -1;
  memcpy(&ts, ev->data, 8);
  *timestamp = ts;
  return 0;
}

int cortexcan_parse_rx(const cortexcan_event_t *ev, cortexcan_frame_t *frame)
{
  if (!ev || !frame || ev->type != CORTEXCAN_EVT_RX || ev->len < 16)
    return -1;
  memset(frame, 0, sizeof(*frame));
  memcpy(&frame->id, ev->data, 4);
  frame->flags = ev->data[4];
  frame->len = ev->data[5];
  memcpy(&frame->timestamp_us, ev->data + 8, 8);
  frame->channel = ev->channel;
  frame->seq = ev->seq;
  if (frame->len > CORTEXCAN_MAX_DATA || (uint16_t)(16u + frame->len) != ev->len)
    return -1;
  memcpy(frame->data, ev->data + 16, frame->len);
  return 0;
}

int cortexcan_bitrate_to_timing(uint32_t nominal, uint32_t data, int fd, cortexcan_timing_t *timing)
{
  if (!timing || nominal == 0)
    return -1;
  if (fd && data == 0)
    return -1;
  memset(timing, 0, sizeof(*timing));
  timing->nominal_bitrate = nominal;
  timing->nominal_sample_permille = 875;
  timing->nominal_sjw_permille = 100;
  if (fd)
  {
    timing->data_bitrate = data;
    timing->data_sample_permille = (data > 2000000u) ? 750u : 800u;
    timing->data_sjw_permille = 100;
  }
  return 0;
}
