# EcuBus-Pro MCP

EcuBus-Pro ships an [MCP (Model Context Protocol)](https://modelcontextprotocol.io/) server that lets AI assistants (Claude, Qoder, etc.) drive ECU development and testing directly: read projects, open hardware devices, run tests, and fetch reports. Describe what you need in natural language and the AI does the rest.

## Architecture

The MCP server is a standalone Node.js process. It speaks stdio with the AI client and reuses the same headless execution engine (`ProjectRuntime`) as the GUI and CLI:

```
AI Client (Claude/Qoder/...)  ──stdio──►  MCP Server  ──►  ProjectRuntime  ──►  CAN/LIN/DoIP hardware
```

- **Same capability surface as the CLI**: script execution, UDS testing, device management
- **Explicit session management**: execution tools require `open_project` first, `close_project` when done
- **Hardware-free tools**: `list_devices` and `get_test_tree` work without opening any device

## Attach mode (join a running GUI session)

By default (`mode=auto`) `open_project` tries to **attach** to a running EcuBus-Pro GUI instance
that already has the same project open:

- **Shared session**: the AI sees the GUI's live state and tests execute on the GUI's device maps
  (same path as the Test window) — **case progress, message log and trace traffic are visible
  live in the GUI windows**, exactly like clicking Run yourself
- **One-shot "start -> test" flow**: when the measurement is idle, `open_project` starts it
  through the GUI's own global-start flow (device startup is visible on screen), then
  `run_test` executes; the AI **never stops** your measurement on its own
- **Guest semantics**: hardware ownership always stays with the GUI; `close_project` only
  disconnects (releases the lease) and **never closes your session**
- **Lease model**: multiple AI clients may observe read-only concurrently; test execution is
  serialized automatically
- **Auto-discovery**: on project start the GUI publishes a localhost JSON-RPC endpoint
  (127.0.0.1 only, token-authenticated) in the instance records (`instances/` under the user data
  dir), which the MCP server discovers automatically
- **Automatic fallback**: when no running GUI instance is found, the server falls back to
  standalone mode (hardware opened in-process, suited for CI/servers); `mode=attach` forces a
  GUI session to be present, `mode=standalone` forces the in-process mode

## Build

Build the MCP server from source:

```bash
npm run mcp:build
```

The output is `mcp/out/ecb_mcp.js`.

## Connect an AI client

Add a stdio server to your MCP client configuration. For example in Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "ecubus-pro": {
      "command": "node",
      "args": ["${EcuBus-Pro source dir}/mcp/out/ecb_mcp.js"]
    }
  }
}
```

Once configured, the AI assistant can use the tools below.

## AI skills

Companion prompt-asset skills that teach AI assistants how to use these tools safely (hardware
confirmation rules, session discipline, ECU test know-how) ship in the repository under
[`skills/`](https://github.com/ecubus/EcuBus-Pro/tree/master/skills) — see its README for
installation into Qoder / Claude Code / GitHub Copilot.

## Tool reference

| Tool | Description | Session required |
|------|-------------|------------------|
| `list_devices` | Read a project file and list devices, testers, sequences, test items | No |
| `open_project` | Open a project and start its hardware devices (CAN/LIN/DoIP/serial) | — |
| `close_project` | Stop all hardware devices and close the session | Yes |
| `get_test_tree` | Discover the test structure without running it, no hardware needed | No |
| `run_test` | Run a test config and return a pass/fail summary | Yes |
| `get_test_report` | Read a previously generated HTML test report | No |
| `read_logs` | Read runtime logs (device errors, test progress, ...) | No |

### Typical workflow

```
open_project  →  run_test  →  read_logs (optional)  →  close_project
```

Natural-language example:

> "Open xxx.ecb, run the SmokeTest suite, and summarize the results"

The AI will call `open_project`, `run_test`, `close_project` in order and report the outcome.

### run_test response example

```json
{
  "name": "SmokeTest",
  "total": 3,
  "passed": 3,
  "failed": 0,
  "skipped": 0,
  "failedTests": []
}
```

Use the `pattern` argument to filter test cases by regex, and `report_path` to write an HTML test report.

## Notes

- After changing sources under `src/mcp/`, re-run `npm run mcp:build` and restart the MCP connection in your client to load the new version
- **Disconnect the MCP client before building**: a running MCP server locks native module files under `mcp/out`, which makes the build fail (especially on Windows)
- **Single-session hardware mutex**: only one MCP session may open hardware devices at a time. Each AI client spawns its own server process, so a second session calling `open_project` gets a `hardware busy` error (including the holding PID); close the holding session and retry. The lock is cleaned up automatically if a process crashes
- **Use absolute paths in MCP client config**: some clients (e.g. Qoder) do not expand environment variables in MCP configuration, so paths in `args` must be absolute
- Tools carry `readOnlyHint`/`destructiveHint` annotations: `open_project` and `run_test` are marked destructive (they may touch real ECU hardware or a live vehicle bus); well-behaved AI clients will ask the user for confirmation before executing them
- All logs go to stderr so the MCP protocol stream stays clean
- Execution tools such as `run_test` return a clear error when no project is open, preventing accidental hardware access
