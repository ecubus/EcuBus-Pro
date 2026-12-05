# EcuBus-Pro AI Skills

Prompt-asset skills that teach AI assistants how to use EcuBus-Pro correctly: running ECU tests
through the [MCP server](../docs/en/um/mcp/mcp.md), writing worker scripts, and authoring `.ecb`
projects. The skills are plain Markdown — no code, no network, safe to install anywhere.

## What's inside

| Skill | Covers |
|---|---|
| [`ecubus-mcp-testing`](./ecubus-mcp-testing/SKILL.md) | Driving ECU tests via the `ecubus-pro` MCP tools; hardware-safety and session rules |
| [`ecubus-script-coding`](./ecubus-script-coding/SKILL.md) | TypeScript worker scripts (the CAPL equivalent): ECB API, build pipeline, pitfalls |
| [`ecubus-project-config`](./ecubus-project-config/SKILL.md) | `.ecb` project model: devices, testers, UDS addressing, vendor support matrix |

## Design notes

Modeled on the governance patterns of modern agentic tooling:

- **MCP availability gate** — if tools are unreachable, the skill tells the AI to stop and report
  instead of answering from memory;
- **Destructive-operation confirmation** — `open_project` / `run_test` may drive real ECU
  hardware or a live vehicle bus; the skill requires user confirmation first;
- **Evidence traceability** — every claim about test results must come from tool output;
- **Freshness** — re-scan the live tool/skill inventory each run instead of trusting stale names.

## Install

Copy the skill folders into your AI client's skills directory and restart the client:

| Client | Location |
|---|---|
| Qoder (user-level) | `~/.qoder-cn/skills/<skill-name>/SKILL.md` |
| Claude Code (project) | `.claude/skills/<skill-name>/SKILL.md` |
| Claude Code (user) | `~/.claude/skills/<skill-name>/SKILL.md` |
| GitHub Copilot (project) | `.github/skills/<skill-name>/SKILL.md` |

Install only what you need — each folder is self-contained. For MCP-driven workflows also
configure the `ecubus-pro` MCP server (see the [MCP documentation](../docs/en/um/mcp/mcp.md));
the skills assume its tools are present and say so explicitly when they are not.

## License

Apache-2.0, same as the repository. Content is maintained by the community — corrections and
new skills (protocol deep-dives, hardware guides, ...) are welcome as pull requests.
