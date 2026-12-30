# CortexCAN adapter (native WinUSB addon)

This directory adds native **CortexCAN USB-CAN FD** support to EcuBus-Pro. The adapter
runs in-process through a Node-API addon built by `src/main/docan/binding.gyp`,
following the same native-addon pattern as the `candle` / `peak` backends.

## Layout

- `index.ts` – `CORTEXCAN_CAN` adapter (`CanBase` implementation): device list, channel
  start/stop, classic CAN + CAN FD transmit/receive, timestamps, status/error logs.
- `native.ts` – shared native device manager and Promise wrapper around the addon.
- `native/cortexcan_addon.cxx` – Node-API binding: device enumeration/open, async
  start/stop/status/filter workers, and a reader thread that forwards adapter
  events to JavaScript through a `ThreadSafeFunction`.
- `native/tx.hpp` – shared, bounded transmit FIFO and writer thread. The reader
  matches TX confirmations and error ACKs to pending promises.
- `timing.ts` – conversion and validation of EcuBus bit-timing fields to the
  CortexCAN START request (120 MHz FDCAN clock, bitrate, sample point, SJW).
- `api/cortexcan.c`, `api/cortexcan.h` – vendored CortexCAN host library (WinUSB transport)
  compiled directly into the addon. Keep them in sync with the CortexCAN repository
  `host/cortexcan/` sources.

## Build

The addon is built together with the other native CAN backends:

```bash
npm run docan
```

On Windows this compiles `native/cortexcan_addon.cxx` and `api/cortexcan.c` with MSVC and
links `winusb.lib` and `setupapi.lib`. Linux and macOS build the shared stub used by
the other Windows-only backends, so cross-platform application builds keep working.
The packaged Electron app loads the built `cortexcan.node` the same way as `candle.node`.

## Native API

The addon exports `listDevices()` and `CortexCanDevice(path, onEvent)`:

- `listDevices()` → `[{ path, hardwareId }]` (WinUSB interface paths).
- `CortexCanDevice` methods (control commands use libuv workers; TX uses its own writer):
  `start(channel, flags, timing)`, `stop(channel)`,
  `send(channel, id, flags, data) → timestamp`, `status(channel)`,
  `filter(channel, extended, id, mask)`, `close()`.
- Events delivered to `onEvent`: `RX`, `STATUS`, `ERROR`, `DISCONNECT`.
- CH0 and CH1 share a native device handle, event reader and TX writer
  (reference-counted in `native.ts`). The writer submits up to eight already
  queued frames per USB write without waiting to fill a batch. The limit is
  64 queued plus in-flight frames per board; excess submissions reject with
  `-CORTEXCAN_ERR_BUSY`. A successful write is not a confirmation: `send` resolves
  only with the matching TX_DONE device timestamp. Timeouts do not imply that
  the frame was never transmitted; no automatic retransmission is performed.
- This vendored API reserves tags 1–240 for async sends and 241–255 for
  synchronous commands. Only retire an asynchronous tag on its matching
  completion, including late replies. Tags with missing replies remain reserved
  until the board handle is closed. If exhausted after repeated losses, close
  both channels and reopen. Preserve these differences when syncing host code.

## UI

Vendor `cortexcan` is listed on `win32` in `package.json → ecubusPro.vendor`. The hardware
panel displays `CortexCAN` (keeping the `cortexcan` key for existing projects).
The CAN node form uses the fixed 120 MHz FDCAN clock
with nominal/data bit-timing rows. Editing the nominal or data frequency auto-picks a
timing that divides 120 MHz; the adapter sends bitrate, sample point (‰) and SJW (‰)
to the firmware, which solves its own prescaler/TSEG on the device.

## Tests

- Unit: `npx vitest run test/docan/cortexcan.test.ts` (timing conversion).
- Hardware (board on WinUSB): `CORTEXCAN_HW=1 npx vitest run test/docan/cortexcan.hardware.test.ts`
  exercises classic CAN, extended IDs, CAN FD 64-byte and 12-byte frames, listen-only
  mode and controller statistics between CH0 and CH1.
