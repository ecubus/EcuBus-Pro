# MYCAN adapter (native WinUSB addon)

This directory adds native **MYCAN USB-CAN FD** support to EcuBus-Pro. The adapter
runs in-process through a Node-API addon built by `src/main/docan/binding.gyp`,
following the same native-addon pattern as the `candle` / `peak` backends.

## Layout

- `index.ts` – `MYCAN_CAN` adapter (`CanBase` implementation): device list, channel
  start/stop, classic CAN + CAN FD transmit/receive, timestamps, status/error logs.
- `native.ts` – shared native device manager and Promise wrapper around the addon.
- `native/mycan_addon.cxx` – Node-API binding: device enumeration/open, async
  start/stop/send/status/filter workers, and a reader thread that forwards adapter
  events to JavaScript through a `ThreadSafeFunction`.
- `timing.ts` – conversion and validation of EcuBus bit-timing fields to the
  MYCAN START request (120 MHz FDCAN clock, bitrate, sample point, SJW).
- `api/mycan.c`, `api/mycan.h` – vendored MYCAN host library (WinUSB transport)
  compiled directly into the addon. Keep them in sync with the MYCAN repository
  `host/mycan/` sources.

## Build

The addon is built together with the other native CAN backends:

```bash
npm run docan
```

On Windows this compiles `native/mycan_addon.cxx` and `api/mycan.c` with MSVC and
links `winusb.lib` and `setupapi.lib`. Linux and macOS build the shared stub used by
the other Windows-only backends, so cross-platform application builds keep working.
The packaged Electron app loads the built `mycan.node` the same way as `candle.node`.

## Native API

The addon exports `listDevices()` and `MycanDevice(path, onEvent)`:

- `listDevices()` → `[{ path, hardwareId }]` (WinUSB interface paths).
- `MycanDevice` methods (all blocking work runs on libuv worker threads):
  `start(channel, flags, timing)`, `stop(channel)`,
  `send(channel, id, flags, data) → timestamp`, `status(channel)`,
  `filter(channel, extended, id, mask)`, `close()`.
- Events delivered to `onEvent`: `RX`, `STATUS`, `ERROR`, `DISCONNECT`.
- One native device handle and reader thread is shared by CH0 and CH1 of the same
  board (reference-counted in `native.ts`).

## UI

Vendor `mycan` is listed on `win32` in `package.json → ecubusPro.vendor`. The hardware
panel builds a MYCAN tree, and the CAN node form uses the fixed 120 MHz FDCAN clock
with nominal/data bit-timing rows. Editing the nominal or data frequency auto-picks a
timing that divides 120 MHz; the adapter sends bitrate, sample point (‰) and SJW (‰)
to the firmware, which solves its own prescaler/TSEG on the device.

## Tests

- Unit: `npx vitest run test/docan/mycan.test.ts` (timing conversion).
- Hardware (board on WinUSB): `MYCAN_HW=1 npx vitest run test/docan/mycan.hardware.test.ts`
  exercises classic CAN, extended IDs, CAN FD 64-byte and 12-byte frames, listen-only
  mode and controller statistics between CH0 and CH1.
