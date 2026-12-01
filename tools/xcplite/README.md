# XCPlite integration

[XCPlite](https://github.com/vectorgrp/XCPlite) (Vector, MIT) is an XCP slave used to test
EcuBus-Pro's XCP master. It speaks **XCP-on-Ethernet only** (UDP or TCP); `XcpUdpTransport`
and `XcpTcpTransport` drive the stock examples, tests, and the dedicated `ecubus_slave`
harness.

XCPlite's transport layer is not patched (it has no CAN transport). The only local patch is
`patches/c_demo-server-status.patch`, which `build.sh` applies idempotently after fetching
the pinned commit to avoid a startup race where `examples/c_demo` checks
`XcpEthServerStatus()` before its transmit thread marks itself running.

Addresses for the suite come from `test/xcp/a2lParse.ts`. That reader is test-only.
The application does not parse A2L files or load a seed & key DLL. `XcpGetSeed` and
`XcpUnlock` remain as plain protocol commands.

Sources are fetched by `tools/xcplite/build.sh` (pinned commit, see the script) into
`tools/xcplite/upstream/`, which is gitignored. Neither `tools/` nor `test/` is packaged
into the Electron app (`electron-builder.yml`). The MIT notice is
`tools/xcplite/UPSTREAM_LICENSE`.

## Platform support

This harness is **Linux/macOS-only**. Building requires `bash`, `git`, `cmake`, a C/C++
toolchain with libstdc++ (`g++` or `libstdc++-dev` on Linux; Xcode CLT on macOS), and
`libatomic` on Linux.

## Build and test

```bash
npm run xcplite:build          # or: bash tools/xcplite/build.sh
ECUBUS_RUN_XCPLITE=1 npm run test -- --run test/xcp/xcpXcplite.test.ts
```

- `ECUBUS_RUN_XCPLITE=1` is required to enable `test/xcp/xcpXcplite.test.ts`. Without it,
  the suite is skipped so Windows, offline, and CI test runs do not require native builds.
- `test/xcp/xcpXcplite.test.ts` never invokes `build.sh` or fetches from the network; run
  `npm run xcplite:build` beforehand.
- Set `XCPLITE_REPORT_DIR=/path/to/dir` if you want the suite to write
  `xcplite-report.json` and `xcplite-report.md` after the run.

`PROGRAM_START` is rejected by XCPlite (programming and seed/key are compiled out). The
suite records that as unsupported.
