---
name: ecubus-project-config
description: Understand and author EcuBus-Pro .ecb project files — devices, testers, UDS addressing, test nodes, hardware vendor support. Use when creating a project, configuring CAN/LIN/DoIP hardware, setting up UDS testers/sequences, or debugging project loading problems.
license: Apache-2.0
metadata:
  author: EcuBus-Pro contributors
  version: "1.0"
---

# EcuBus-Pro Project Configuration Skill

An `.ecb` project file is **JSON**: a `data` payload (the DataSet) plus `project` window-layout
metadata. Everything the GUI edits — hardware, testers, scripts, tests, logs — lives in `data`.

## DataSet anatomy

```
{ "data": {
    "devices":  Record<uuid, UdsDevice>,      // hardware channels
    "tester":   Record<uuid, TesterInfo>,     // UDS testers + sequences
    "nodes":    Record<uuid, NodeItem>,       // script nodes and test configs
    "vars":     Record<uuid, VarItem>,        // user variables
    "database": { can, lin, orti },           // DBC / LDF / ORTI files
    "panels", "graphs", "guages", "datas",    // UI widgets
    "logs", "traces", "replays",              // recording / analysis
    "ia", "subFunction", "pluginData"         // interactions, UDS sub-functions, plugins
  },
  "project": { "wins": {...} }                // window layout only, safe to minimize
}
```

Missing sections are auto-filled with defaults when the project loads (`parseProject` /
`prepareProjectVars`) — a minimal project only needs `devices`, `tester`, `nodes`.

## Devices

Keyed by uuid (referenced by testers and nodes via `channel` / `targetDeviceId`). Each device is
typed: `can` (`canDevice`), `lin` (`linDevice`), `eth` (`ethDevice`), `serial` (`serialDevice`),
`pwm` (`pwmDevice`). Common fields: `id`, `name`, `vendor`, `handle`, plus type-specific ones
(baud rates, CAN-FD flags...).

### Vendor support matrix (from package.json `ecubusPro.vendor`)

| Vendor | Windows | Linux | macOS | Buses |
|---|---|---|---|---|
| `simulate` | ✓ | ✓ | ✓ | CAN (virtual) |
| `renode` | ✓ | ✓ | ✓ | virtual |
| `slcan` | ✓ | ✓ | ✓ | CAN/CAN-FD |
| `cansub` | ✓ | ✓ | ✓ | CAN/CAN-FD |
| `peak`, `kvaser`, `vector`, `zlg`, `toomoss`, `candle`, `ecubus` | ✓ | — | — | CAN/CAN-FD/LIN (varies) |
| `cortexcan` | ✓ | — | — | CAN/CAN-FD (CortexCAN USB-CAN FD, WinUSB) |

**Prefer `simulate` for development, CI and demos** — it needs no hardware and works on every
platform. Hardware vendors need their vendor SDK/DLLs present on Windows.

## Testers (UDS)

`TesterInfo` essentials:

```json
{
  "id": "tester_1", "name": "ECU_Tester", "type": "can",
  "targetDeviceId": "can_sim",
  "udsTime": { "pTime": 2000, "pExtTime": 5000, "s3Time": 2000,
               "testerPresentEnable": true, "testerPresentAddrIndex": 0 },
  "seqList": [ { "name": "seq name", ... } ],
  "address": [ { "type": "can", "name": "funcAddr", "id": "addr_1", "canAddr": { ... } } ],
  "allServiceList": {}
}
```

### CAN UDS address (`canAddr`)

| Field | Meaning |
|---|---|
| `SA` / `TA` / `AE` | source / target / address-extension bytes (hex strings, e.g. `"F1"`) |
| `canIdTx` / `canIdRx` | request / response CAN IDs (hex strings like `"0x7DF"`) |
| `nAs`/`nAr`/`nBs`/`nCr` | ISO-TP timeouts (ms) |
| `stMin` / `bs` | ISO-TP flow-control: min separation, block size |
| `dlc` / `padding` / `paddingValue` | frame padding policy |

Functional addressing (`0x7DF`/`0x7E8`) and physical addressing differ in `canIdTx/Rx` and in
sequence behavior (functional has no flow control) — pick per diagnostic scenario.

## Nodes and tests

```json
{ "id": "test_smoke", "name": "SmokeTest", "channel": ["can_sim"],
  "script": "test.ts", "isTest": true, "disabled": false }
```

- `channel` lists device uuids the node may use.
- `script` is a path relative to the project directory (see `ecubus-script-coding` skill).
- `isTest: true` makes the node a test config — runnable via `ecb_cli test`, GUI Test window, or
  the `run_test` MCP tool. `disabled: true` blocks execution.

## CLI access to project features

```bash
ecb_cli seq  <project.ecb> <testerName> [-sn seqName] [-c cycles]   # run UDS sequence
ecb_cli test <project.ecb> <name> [-r report.html] [-t pattern] [-v] # run/view tests
ecb_cli build <project.ecb> <script.ts>                             # compile one script
```

`-v` shows the test tree without hardware — same discovery used by the MCP `get_test_tree`.

## Gotchas

- **uuid keys must match references**: `tester.targetDeviceId`, `node.channel[]` and `logs.channel[]`
  must point at existing device keys — silent mismatches look like "device not found" at runtime.
- **Hex fields are strings**: CAN IDs, SA/TA are written as `"0x7DF"` / `"F1"`, not JSON numbers.
- **Project file paths**: `script` and log `path` resolve against the project directory; use
  absolute paths when driving tools (MCP, CLI) from other working directories.
- **Case sensitivity**: file paths inside the project must match disk case on Linux.
- **Older projects**: unknown/missing fields fall back to defaults on load; re-saving in the GUI
  normalizes the file (review diffs after re-saving in version control).
