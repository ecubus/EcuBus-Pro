---
name: ecubus-mcp-testing
description: Drive EcuBus-Pro ECU development and testing through the ecubus-pro MCP tools — open hardware devices, run UDS test suites, fetch reports and logs. Use when the user wants to run tests, inspect a project, debug a failure, or automate ECU workflows via AI. Includes safety rules for real hardware and session discipline.
license: Apache-2.0
metadata:
  author: EcuBus-Pro contributors
  version: "1.0"
---

# EcuBus-Pro MCP Testing Skill

You drive ECU testing through the `ecubus-pro` MCP tools. These tools wrap the same headless
engine as the EcuBus-Pro GUI/CLI, so what they execute is real: **test scripts send real UDS
requests to a real ECU**. The rules below keep that safe and verifiable.

## Tool catalog

| Tool | What it does | Session | Annotation |
|---|---|---|---|
| `list_devices` | List devices, testers, sequences, test items from a `.ecb` project | not needed | read-only |
| `get_test_tree` | Discover test cases of a test config without running them | not needed | read-only |
| `get_test_report` | Read a generated HTML report, extract failed-test labels | not needed | read-only |
| `read_logs` | Tail runtime logs (device errors, test progress) | not needed | read-only |
| `open_project` | Open project + start hardware (CAN/LIN/DoIP/serial) | creates session | **destructive** |
| `run_test` | Run a test config, returns pass/fail summary | requires session | **destructive** |
| `close_project` | Stop hardware, end session | ends session | state change |

## Standard workflow

```
list_devices → open_project → get_test_tree (optional) → run_test → read_logs → close_project
```

- Prefer **read-only tools first**: inspect the project and test tree before touching hardware.
- `run_test` supports `pattern` (regex over test names) and `report_path` (write HTML report).
- **Always `close_project` when done**, including after failures. If a tool call errors mid-flow,
  still close before retrying.

## Attach mode (shared GUI session)

`open_project` defaults to `mode=auto`: when the user already has the project running in the
EcuBus-Pro GUI, the tools **attach to that live session** as a guest — you see the same bus
state and run tests on the same hardware the GUI owns. Rules for guest mode:

- `open_project` also **starts the measurement if it is idle** (the GUI's own global-start
  flow) — so "open -> run_test" is the complete "start -> test" sequence, and everything the
  tests do is **visible live in the GUI** (test-tree progress, message log, trace traffic).
- `close_project` **only detaches** (releases your lease); it never stops the user's project
  or measurement. Never suggest "restart the project" to fix tool issues — that is the
  user's session.
- Results come from the user's live session: a failing test may be exactly what they were
  debugging. Report faithfully; do not silently re-run to "make it green" without asking.
- Multiple AI clients may observe at once; test execution is serialized. If `test.run` is slow,
  another client may be running — wait, don't stack retries.
- `mode=attach` forces attach (fails if no GUI session); `mode=standalone` forces the in-process
  mode (CI/servers). Standalone `close_project` DOES stop hardware opened by this process.

## Safety rules

1. **Destructive gate.** `open_project` and `run_test` may drive real ECU hardware or a live
   vehicle bus (UDS write/routine-control operations can brick an ECU). **Confirm with the user
   before executing them** — state which project and which tests will run. Never chain them
   silently from an ambiguous request.
2. **Session discipline.** Execution tools fail with `no project open, call open_project first`
   when no session exists — treat that as a workflow instruction, not a system error. If
   `open_project` fails with `hardware busy`, **another session already holds the device** (the
   message includes the holding PID): tell the user instead of retrying blindly.
3. **MCP availability gate.** If the `ecubus-pro` tools are not available in this session, or a
   probe call fails with a connection error, **stop and tell the user** — do not simulate results
   or answer from memory. Every claim about test results must be traceable to tool output.
4. **Freshness.** Tool names and arguments can change between versions. Verify against the live
   tool list before composing calls; never rely on examples from memory alone.

## Failure triage

| Symptom | Meaning | Action |
|---|---|---|
| `no project open, call open_project first` | execution tool called without session | `open_project`, then retry |
| `hardware busy: another MCP session (pid N...)` | mutex held by another client/session | report to user; wait for that session to close |
| `test config "X" not found` | name mismatch | `list_devices` to see actual test names |
| `script file not found` | script missing/failed to build | check the `script` field of the node; scripts auto-build on run |
| `device fatal error in current session` | hardware fault mid-session | `read_logs` for detail, then `close_project` |

## Interpreting results

- `run_test` returns `{total, passed, failed, skipped, failedTests[]}`. Report the numbers
  verbatim; list `failedTests` names exactly as returned — they map to labels in `get_test_tree`.
- For a failure deep-dive: `read_logs` with `level: "error"` and `contains` filters; ask for a
  rerun with `report_path` if the user wants an HTML report artifact.
- Tests execute TypeScript worker scripts; a "test" here is an assertion inside a `describe`
  block (see the `ecubus-script-coding` skill for how they are written).
