# EcuBus-Pro MCP

EcuBus-Pro 提供了一个 [MCP（Model Context Protocol）](https://modelcontextprotocol.io/) 服务器，让 AI 助手（如 Claude、Qoder 等）能够直接驱动 ECU 开发与测试：读取项目、打开硬件设备、运行测试、获取报告。您只需用自然语言描述需求，AI 即可自动完成操作。

## 架构

MCP server 是一个独立的 Node.js 进程，通过 stdio 与 AI 客户端通信，内部复用与 GUI/CLI 相同的无头执行引擎（`ProjectRuntime`）：

```
AI 客户端 (Claude/Qoder/...)  ──stdio──►  MCP Server  ──►  ProjectRuntime  ──►  CAN/LIN/DoIP 硬件
```

- **与 CLI 一致的能力面**：脚本执行、UDS 测试、设备管理均与命令行版本相同
- **显式会话管理**：执行类工具需要先 `open_project` 打开设备，用完 `close_project` 关闭
- **免硬件工具**：`list_devices` 与 `get_test_tree` 不需要打开任何设备即可使用

## Attach 模式（接入运行中的 GUI 会话）

`open_project` 默认（`mode=auto`）会尝试**接入**已在 EcuBus-Pro GUI 中打开同一项目的运行实例：

- **共享会话**：AI 看到的是 GUI 的实时状态，测试在 GUI 的设备映射上执行（与 Test 窗口同一路径），**用例进度、消息日志、跟踪报文在 GUI 窗口里全程可见**——和手点"运行"完全一样
- **"启动→测试"一键流程**：`open_project` 发现测量未启动时会自动走 GUI 自己的全局启动流程（界面上可见设备启动），随后 `run_test` 即可执行；AI **永远不主动停止**你的测量
- **客人语义**：硬件所有权始终属于 GUI；`close_project` 只断开连接（释放租约），**绝不关闭你的会话**
- **租约模型**：多个 AI 客户端可同时只读旁观，测试执行自动串行化
- **自动发现**：GUI 项目启动后在实例记录（用户数据目录 `instances/`）中发布本地 JSON-RPC 端点（仅 127.0.0.1，token 鉴权），MCP 据此自动发现
- **自动回落**：找不到运行中的 GUI 实例时回落 standalone 模式（本进程开硬件，适合 CI/服务器）；`mode=attach` 强制要求 GUI 存在，`mode=standalone` 强制独立模式

## 构建

MCP server 从源码构建：

```bash
npm run mcp:build
```

产物为 `mcp/out/ecb_mcp.js`。

## 接入 AI 客户端

在 MCP 客户端配置中添加 stdio server。以 Claude Desktop 为例（`claude_desktop_config.json`）：

```json
{
  "mcpServers": {
    "ecubus-pro": {
      "command": "node",
      "args": ["${EcuBus-Pro源码目录}/mcp/out/ecb_mcp.js"]
    }
  }
}
```

配置完成后，AI 助手即可使用下列工具。

## AI 技能包

仓库 [`skills/`](https://github.com/ecubus/EcuBus-Pro/tree/master/skills) 目录附带配套的提示词技能包，教会 AI 助手安全地使用这些工具（硬件操作确认规则、会话纪律、ECU 测试知识），安装方法见该目录的 README（支持 Qoder / Claude Code / GitHub Copilot）。

## 工具一览

| 工具 | 说明 | 需要会话 |
|------|------|----------|
| `list_devices` | 读取项目文件，列出设备、Tester、序列与测试项 | 否 |
| `open_project` | 打开项目并启动硬件设备（CAN/LIN/DoIP/串口） | — |
| `close_project` | 停止所有硬件设备并关闭会话 | 是 |
| `get_test_tree` | 发现测试结构，不执行测试、不需要硬件 | 否 |
| `run_test` | 运行指定测试配置，返回 pass/fail 摘要 | 是 |
| `get_test_report` | 读取已生成的 HTML 测试报告 | 否 |
| `read_logs` | 读取运行日志（设备错误、测试进度等） | 否 |

### 典型工作流

```
open_project  →  run_test  →  read_logs(可选)  →  close_project
```

自然语言示例：

> "打开 xxx.ecb 项目，跑一遍 SmokeTest 测试，然后把结果告诉我"

AI 将自动依次调用 `open_project`、`run_test`、`close_project` 并汇总结果。

### run_test 返回示例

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

支持 `pattern` 参数按正则筛选用例，`report_path` 参数生成 HTML 测试报告。

## 注意事项

- 修改 `src/mcp/` 下的源码后需要重新执行 `npm run mcp:build`，并在客户端中重启 MCP 连接以加载新版本
- **构建前请先断开 MCP 客户端连接**：运行中的 MCP server 会锁定 `mcp/out` 下的原生模块文件，导致构建失败（Windows 下尤其明显）
- **单会话硬件互斥**：同一时刻只允许一个 MCP 会话打开硬件设备。多个 AI 客户端各自启动独立的 server 进程，第二个会话调用 `open_project` 会返回 `hardware busy` 错误（含占用进程的 PID）；关闭占用会话后即可重试。进程异常退出时锁会自动清理
- **MCP 客户端配置请使用绝对路径**：部分客户端（如 Qoder）不会展开 MCP 配置中的环境变量，`args` 中的路径必须写绝对路径
- 工具带有 `readOnlyHint`/`destructiveHint` 注解：`open_project` 与 `run_test` 标注为破坏性操作（可能触及真实 ECU 硬件或整车总线），规范的 AI 客户端会在执行前请求用户确认
- 所有日志输出到 stderr，不会污染 MCP 协议流
- `run_test` 等执行类工具在未调用 `open_project` 时会返回明确错误，避免误操作硬件
