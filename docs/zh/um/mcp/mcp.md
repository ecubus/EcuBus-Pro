# EcuBus-Pro MCP

EcuBus-Pro 附带一个 [MCP（模型上下文协议）](https://modelcontextprotocol.io/) 服务器，可让 AI 助手（Claude、Qoder 等）直接驱动 ECU 开发与测试：读取项目、打开硬件设备、运行测试并获取报告。用自然语言描述你的需求，AI 即可完成其余工作。

## 架构

MCP 服务器是一个独立的 Node.js 进程。它与 AI 客户端通过 stdio 通信，并复用与 GUI 和 CLI 相同的无头执行引擎（`ProjectRuntime`）：

```
AI Client (Claude/Qoder/...)  ──stdio──►  MCP Server  ──►  ProjectRuntime  ──►  CAN/LIN/DoIP hardware
```

- **与 CLI 相同的能力范围**：脚本执行、UDS 测试、设备管理
- **显式会话管理**：执行类工具需要先调用 `open_project`，完成后调用 `close_project`
- **无需硬件的工具**：`list_devices` 和 `get_test_tree` 无需打开任何设备即可工作

## 附加模式（加入正在运行的 GUI 会话）

默认情况下（`mode=auto`），`open_project` 会尝试**附加**到已经打开了同一项目的正在运行的 EcuBus-Pro GUI 实例：

- **共享会话**：AI 看到 GUI 的实时状态，测试在 GUI 的设备映射上执行
  （与测试窗口相同的路径）——**用例进度、消息日志和 trace 流量会在 GUI 窗口中实时可见**，
  就如同您自己点击运行一样
- **一次性的“启动 -> 测试”流程**：当测量处于空闲状态时，`open_project` 会
  通过 GUI 自身的全局启动流程启动它（设备启动在屏幕上可见），然后
  `run_test` 执行；AI **绝不会**自行停止您的测量
- **来宾语义**：硬件所有权始终归 GUI 所有；`close_project` 只会
  断开连接（释放租约）并且**绝不会关闭您的会话**
- **租约模型**：多个 AI 客户端可以并发进行只读观察；测试执行会自动
  串行化
- **自动发现**：项目启动时，GUI 会在实例记录中发布一个 localhost JSON-RPC 端点
  （仅限 127.0.0.1，经过令牌认证）（用户数据目录下的 `instances/`），
  MCP 服务器会自动发现它
- **自动回退**：当未找到正在运行的 GUI 实例时，服务器会回退到
  独立模式（硬件在进程内打开，适用于 CI/服务器）；`mode=attach` 强制要求
  存在 GUI 会话，`mode=standalone` 强制使用进程内模式

## 构建

从源码构建 MCP 服务器：

```bash
npm run mcp:build
```

输出文件为 `mcp/out/ecb_mcp.js`。

## 连接 AI 客户端

将 stdio 服务器添加到你的 MCP 客户端配置中。例如在 Claude Desktop 中（`claude_desktop_config.json`）：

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

配置完成后，AI 助手即可使用以下工具。

## AI 技能

配套的提示词资产技能会教 AI 助手如何安全地使用这些工具（硬件确认规则、会话纪律、ECU 测试知识），这些技能随仓库提供，位于 [`skills/`](https://github.com/ecubus/EcuBus-Pro/tree/master/skills) 目录下——有关安装到 Qoder / Claude Code / GitHub Copilot 的方法，请参阅其 README。

## 工具参考

| 工具                | 描述                            | 需要会话 |
| ----------------- | ----------------------------- | ---- |
| `list_devices`    | 读取项目文件并列出设备、测试器、序列、测试项        | 否    |
| `open_project`    | 打开项目并启动其硬件设备（CAN/LIN/DoIP/串口） | —    |
| `close_project`   | 停止所有硬件设备并关闭会话                 | 是    |
| `get_test_tree`   | 无需运行即可发现测试结构，无需硬件             | 否    |
| `run_test`        | 运行测试配置并返回通过/失败摘要              | 是    |
| `get_test_report` | 读取先前生成的 HTML 测试报告             | 否    |
| `read_logs`       | 读取运行时日志（设备错误、测试进度等）           | 否    |

### 典型工作流程

```
open_project  →  run_test  →  read_logs（可选）  →  close_project
```

自然语言示例：

> "打开 xxx.ecb，运行 SmokeTest 套件，并汇总结果"

AI 将按顺序调用 `open_project`、`run_test`、`close_project` 并报告结果。

### run_test 响应示例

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

使用 `pattern` 参数按正则表达式筛选测试用例，使用 `report_path` 写入 HTML 测试报告。

## 注意事项

- 修改 `src/mcp/` 下的源代码后，重新运行 `npm run mcp:build` 并在客户端中重启 MCP 连接以加载新版本
- **构建前请断开 MCP 客户端**：正在运行的 MCP 服务器会锁定 `mcp/out` 下的原生模块文件，从而导致构建失败（尤其是在 Windows 上）
- **单会话硬件互斥**：同一时间只能有一个 MCP 会话打开硬件设备。每个 AI 客户端都会启动自己的服务器进程，因此第二个会话调用 `open_project` 时会收到 `hardware busy` 错误（其中包含持有锁的 PID）；请关闭持有锁的会话后重试。如果进程崩溃，锁会被自动清理
- **在 MCP 客户端配置中使用绝对路径**：某些客户端（例如 Qoder）不会展开 MCP 配置中的环境变量，因此 `args` 中的路径必须为绝对路径
- 工具带有 `readOnlyHint`/`destructiveHint` 注解：`open_project` 和 `run_test` 被标记为破坏性操作（它们可能会接触真实的 ECU 硬件或正在运行的车辆总线）；行为规范的 AI 客户端会在执行它们之前请求用户确认
- 所有日志都输出到 stderr，以保持 MCP 协议流干净
- 当没有打开的项目时，`run_test` 等执行类工具会返回明确的错误，防止意外访问硬件
