# XCP + A2L 演示

本示例演示了 EcuBus-Pro 的 **XCP-on-CAN** 主站、**Rust N-API A2L 解析器**、**A2L 查看器**（`e-virt-table`）以及 **XCP/A2L Worker 脚本 API**，运行在模拟 CAN 总线（`SIMULATE_0`）上，无需物理硬件。

## 包含的文件

| 文件                    | 描述                                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `xcp.ecb`             | 包含 `SIMULATE_0`、两个 XCP 连接（`xcp_ecu` 和 `xcp_large_a2l`）、两个脚本节点以及预先布置好的 **A2L 查看器** + **Trace** 窗口的项目。                                                                                                   |
| `ASAP2_Demo_V161.a2l` | 标准 ASAM ASAP2 v1.61 演示文件（约 154 KB），包含完整的 `A2ML`、`IF_DATA XCP`（`XCP_ON_CAN` ID `0x51`/`0x50` 和 DAQ `EVENT` `5ms` / `extEvent`）、`GROUP` 层级结构、`COMPU_METHOD`，以及标量/数组/曲线/map/cuboid 定义。                    |
| `4520D30S.a2l`        | 来自 `pyA2L/examples` 的大型真实汽车 ECU A2L 文件（约 5.5 MB，**12,387 个符号**：6,844 个 `MEASUREMENT`、4,702 个 `CHARACTERISTIC`、841 个 `AXIS_PTS`、593 个 `COMPU_METHOD`），非常适合用于对 Rust N-API 解析和 `e-virt-table` 虚拟滚动进行基准测试。 |
| `xcp_slave.ts`        | 模拟的 XCP-on-CAN 从站，在 `0x51`（CMD）/ `0x50`（RESP）上响应，内存以 `ASAP2_Demo_V161.a2l` 中的地址为起始进行填充。                                                                                                                |
| `xcp_master.ts`       | 主站脚本，通过 `XcpGetA2lSummary`、`XcpGetA2lIfData`、`XcpGetA2lSymbol` 和 `XcpQueryA2lSymbols` 查询 A2L 元数据/符号，连接到 `xcp_ecu`，读取一个测量量，标定一个特性量，并查询大型 `4520D30S.a2l` 文件。                                             |

## 如何运行

1. 在 EcuBus-Pro 中打开 `xcp.ecb`。
2. **探索 A2L 查看器**（**诊断 → A2L 查看器**）：
   - **A2L 查看器** 下拉菜单列出了每个 XCP 连接（`xcp_ecu`、`xcp_large_a2l`），就像 **服务** 列出 UDS 测试仪一样。
   - 默认情况下，项目打开 **A2L 查看器 - xcp_large_a2l**（`4520D30S.a2l`，12,387 个符号通过 `e-virt-table` 流畅渲染）。尝试在搜索框中输入内容（例如 `TCO`）、按 **测量 / 特性 / 轴** 过滤、对结果进行分页，或单击任意行以查看完整的符号详细信息和 `COMPU_METHOD` 参数。
   - 打开 **诊断 → A2L 查看器 → xcp_ecu**（`ASAP2_Demo_V161.a2l`）并单击 **信息** 以查看解析后的 `IF_DATA XCP` CAN 参数、DAQ 事件和 `GROUP` 过滤。
3. **配置 / 检查 XCP**（**诊断 → XCP**）：
   - 选择 `xcp_ecu` 以查看其 `a2lFile` 设置（`ASAP2_Demo_V161.a2l`），单击 **解析** 以预览摘要/事件，或单击 **查看** 直接跳转到 A2L 查看器。
4. **运行仿真**：
   - 单击顶部工具栏中的 **开始**。
   - `xcp_slave.ts` 启动模拟的 XCP 从站，`xcp_master.ts` 连接、从 A2L 解析 `ASAM.M.SCALAR.UBYTE.IDENTICAL`（`0x13A00`）和 `ASAM.C.SCALAR.UWORD.IDENTICAL`（`0x810002`），读取/写入 ECU 内存，并查询 `4520D30S.a2l`。
   - 在 **Trace** 窗口和 **消息** 窗口的日志中观察解码后的 XCP 命令/响应（`xcp_ecu.CONNECT`、`xcp_ecu.SHORT_UPLOAD`、`xcp_ecu.SET_MTA`、`xcp_ecu.DOWNLOAD` 等）在 **Trace** 窗口和 **消息** 窗口的日志中。
