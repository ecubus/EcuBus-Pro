# XCP + A2L 示例

本示例在内置仿真 CAN 总线（`SIMULATE_0`）上完整演示 EcuBus-Pro 的 **XCP-on-CAN** 主站、**Rust N-API A2L 解析引擎**、基于 **`e-virt-table`** 的高性能 **A2L 查看窗口**，以及 **XCP / A2L Worker 脚本 API**，无需任何物理硬件即可直接运行。

## 包含文件

| 文件 | 说明 |
| --- | --- |
| `xcp.ecb` | 示例工程文件，包含 `SIMULATE_0` 仿真设备、两个 XCP 连接（`xcp_ecu` 与 `xcp_large_a2l`）、主从两个脚本节点，以及预置的 **A2L Viewer** 和 **Trace** 窗口。 |
| `ASAP2_Demo_V161.a2l` | 标准 ASAM ASAP2 v1.61 演示文件（约 154 KB），包含完整 `A2ML`、`IF_DATA XCP`（`XCP_ON_CAN` ID `0x51`/`0x50` 与 DAQ 事件 `5ms` / `extEvent`）、`GROUP` 分组层级、`COMPU_METHOD` 及标量/数组/曲线/Map 等对象。 |
| `4520D30S.a2l` | 真实车规 ECU 大型 A2L 文件（约 5.5 MB，共 **12,387 个符号**：6,844 个 `MEASUREMENT`、4,702 个 `CHARACTERISTIC`、841 个 `AXIS_PTS`、593 个 `COMPU_METHOD`，源自开源 `pyA2L/examples`），用于体验 Rust 毫秒级解析与 `e-virt-table` 虚拟滚动性能。 |
| `xcp_slave.ts` | 仿真 XCP-on-CAN 从站脚本，监听 `0x51`（CMD）并在 `0x50`（RESP）回复，内存初始化地址与 `ASAP2_Demo_V161.a2l` 对齐。 |
| `xcp_master.ts` | 主站脚本，演示通过 `XcpGetA2lSummary`、`XcpGetA2lIfData`、`XcpGetA2lSymbol`、`XcpQueryA2lSymbols` 解析 A2L 内容，连接 `xcp_ecu` 按 A2L 地址读写观测量与标定量，并在脚本中高速检索大型 `4520D30S.a2l`。 |

## 运行步骤

1. 在 EcuBus-Pro 中打开 `xcp.ecb`。
2. **体验 A2L 查看窗口**（**诊断 → A2L Viewer**）：
   - 顶部 **A2L Viewer** 下拉菜单会列出当前工程中的所有 XCP 实例（`xcp_ecu`、`xcp_large_a2l`），与 **Services** 交互一致。
   - 工程默认打开 **A2L Viewer - xcp_large_a2l**（`4520D30S.a2l`，12,387 个符号由 `e-virt-table` Canvas 虚拟表格渲染），可在搜索框输入关键字（如 `TCO`）、按 **Measurement / Characteristic / Axis** 类型筛选、翻页浏览，点击任意行查看底部完整详情与 `COMPU_METHOD` 参数。
   - 通过 **诊断 → A2L Viewer → xcp_ecu** 打开 `ASAP2_Demo_V161.a2l`，可体验按 `GROUP` 过滤，并点击 **Info** 查看解析出的 `IF_DATA XCP` CAN 参数与 DAQ Event 列表。
3. **查看 XCP 配置**（**诊断 → XCP**）：
   - 选中 `xcp_ecu`，可查看/修改 `A2L file` 路径，点击 **Parse** 预览摘要并同步 DAQ Events，或点击 **View** 直接跳转到 A2L Viewer。
4. **运行仿真脚本**：
   - 点击顶部工具栏的 **Start**。
   - `xcp_slave.ts` 启动仿真从站，`xcp_master.ts` 自动从 A2L 解析 `ASAM.M.SCALAR.UBYTE.IDENTICAL`（`0x13A00`）和 `ASAM.C.SCALAR.UWORD.IDENTICAL`（`0x810002`）的地址，执行连接、读取观测量、写入并回读校验标定量，同时演示查询大型 `4520D30S.a2l`。
   - 可在 **Trace** 窗口观察解码后的 XCP 报文（`xcp_ecu.CONNECT`、`xcp_ecu.SHORT_UPLOAD`、`xcp_ecu.SET_MTA`、`xcp_ecu.DOWNLOAD` 等），在 **Message** 窗口查看脚本输出日志。
