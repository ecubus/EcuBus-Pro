---
name: ecubus-script-coding
description: Write and debug EcuBus-Pro worker scripts — TypeScript automation for CAN/LIN/UDS testing (the CAPL equivalent). Use when creating or fixing .ts node/test/sequence scripts in an .ecb project, wiring UDS diagnostics, bus listeners, or HIL assertions. Covers the ECB module API, build pipeline, and common pitfalls.
license: Apache-2.0
metadata:
  author: EcuBus-Pro contributors
  version: "1.0"
---

# EcuBus-Pro Script Coding Skill

EcuBus-Pro scripts are **TypeScript** executed in a worker thread inside the EcuBus-Pro runtime
(Electron GUI, CLI, or MCP server). They play the role CAPL plays in CANoe: react to bus events,
send frames, run UDS diagnostics, assert test outcomes.

## Module system and globals

```ts
import { describe, test, CanMessage, DiagRequest, DiagResponse, output, setSignal } from 'ECB'
import assert from 'assert'
```

- **`ECB` is the only runtime module** for bus/diagnostic APIs — import named exports from it.
- **`Util` is a global object** (lifecycle + listeners) — do NOT import it, just use it:

```ts
Util.Init(async () => { /* wired to the runtime, safe to send */ })
Util.OnCan(0x7e8, (msg: CanMessage) => { /* every matching frame */ })
```

- Node built-ins usable in scripts include `assert`, `Buffer`, timers. Hardware access goes
  **only** through the ECB API — there is no direct driver access.

## Script kinds

| Kind | Where configured | Purpose |
|---|---|---|
| Node script | `nodes[].script` | background logic: listeners, simulation, panels |
| Test script | `nodes[]` with `isTest: true` | test suites with assertions |
| Sequence script | `tester.seqList[]` entries | ordered UDS diagnostic sequences |

## Build pipeline (the #1 surprise)

TypeScript scripts are compiled to `.ScriptBuild/<name>.js` **inside the project directory**:

- Test/MCP/CLI runs auto-build via `ensureScriptBuilt` — you rarely trigger this by hand.
- Manual build: `ecb_cli build <project.ecb> <script.ts>`.
- **Contributor rule**: any change under `src/main/worker/` or `src/main/plugin-sdk/` requires
  `npm run worker:js` to rebuild the runtime bundle — stale bundles cause confusing type/behavior
  drift. Scripts themselves never edit those directories.

## Test scripts

Structure mirrors familiar JS test runners, but runs against live hardware:

```ts
import { describe, test, beforeEach, afterEach } from 'ECB'
import assert from 'assert'

describe('UDS session suite', () => {
  beforeEach(async () => {
    // e.g. send TesterPresent, enter default session
  })

  test('session control 0x10 works', async () => {
    const resp = await someDiagRequest()
    assert.equal(resp.diagGetByte(0), 0x50) // positive response SID
  })
})
```

- `describe` / `test` / `before` / `after` / `beforeEach` / `afterEach` are exported from `ECB`.
- Assertion failures mark the test **failed** and land in `run_test`'s `failedTests[]`; an
  uncaught rejection fails the test too. Keep tests deterministic: always set timeouts when
  waiting for bus events.

## Core API map

| Need | API |
|---|---|
| Run once when wired | `Util.Init(fn)`, `Util.End(fn)` |
| CAN listeners | `Util.OnCan(id, cb)` / `OnCanOnce` / `OffCan` (`id` or `true` = any) |
| LIN listeners | `Util.OnLin` / `OnLinOnce` / `OffLin` |
| Signal listeners | `Util.OnSignal` / `OnSignalOnce` / `OffSignal` |
| Send a frame | `output(msg: CanMessage)` |
| Set signal / variable | `setSignal(...)`, `setVar(...)` |
| UDS request/response | `DiagRequest`, `DiagResponse`, `DiagJob`, `Util.Register(...)` for job hooks |
| Segmented transfer | `CanTpCreateConnection` / `CanTpSendData` / `CanTpRecvData` |
| Bus recording | `startLog(...)` / `stopLog(...)` (ASC/BLF) |
| SOME/IP | `someipRequest`, `someipNotify`, `someipSubscribe` |
| CRC / secure access | `CRC` class, `secureAccess` helpers |

Full signatures live in the generated script API docs
(https://app.whyengineer.com → Script API). **When unsure of a signature, check the docs or the
typed `.d.ts` in `resources/lib/js/` — never invent parameters.**

## Pitfalls

- **Timeouts**: waiting for a frame/response without a timeout hangs the test run. Wrap waits in
  a promise with `setTimeout` rejection (see `resources/examples/test_simple/test.ts`).
- **`Util.Init` ordering**: sending before the runtime is wired is a silent no-op or error —
  put startup sends inside `Init`.
- **Worker thread**: heavy synchronous loops block event callbacks (and thus bus reactivity).
- **Type-only imports** from deep paths (`src/main/...`) are for the codebase itself; user
  scripts should stay on the `ECB` surface so they keep working across versions.
- File name case matters on Linux — keep `script` paths in the project exactly matching disk.

## Where to look in the repo

- Examples: `resources/examples/` (start with `test_simple/`, `can/`, `uds_0x27/`)
- Worker API source (with TSDoc): `src/main/worker/` — `uds.ts` (Util/Diag*), `cantp.ts`,
  `someip.ts`, `log.ts`, `xcp.ts`
- Test fixtures showing script-to-project wiring: `test/worker/`
