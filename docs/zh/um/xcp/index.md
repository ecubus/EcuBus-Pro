# XCP

EcuBus-Pro 包含一个 ASAM MCD-1 XCP 主站，可通过 **CAN / CAN-FD**、**UDP** 和 **TCP** 连接到 XCP 从站，并配有原生 Rust N-API **ASAM MCD-2 MC (A2L)** 解析器和虚拟化 **A2L 查看器**。您可以在 GUI 中配置连接和 A2L 文件，流畅地查看数万条测量量和特性，在跟踪窗口中监控解码后的 XCP 流量，并通过 TypeScript 脚本自动化测量、标定和编程。

## XCP 配置窗口

通过菜单栏中的 **诊断 → XCP** 打开 XCP 配置窗口。

1. 在连接树中点击 **添加** 以创建新的 XCP 连接。
2. 为连接指定唯一的 **名称**（该名称可直接在用户脚本中通过 `XcpCreateConnection('name')` 以及 `XcpGetA2lSymbol('name', ...)` 等 A2L 辅助函数引用）。
3. 选择 **传输方式** 并填写传输参数。
4. （可选）在 **A2L** 区域配置一个 **A2L 文件**：
   - 点击 **浏览** 选择一个 `.a2l` 文件（尽可能相对于项目文件夹存储）。
   - 点击 **解析** 通过 Rust N-API 插件解析该文件，预览项目/模块符号数量和警告，并自动将 `IF_DATA XCP` 中的 XCP DAQ 事件合并到 **DAQ 事件** 下拉列表中。
   - 点击 **查看** 直接在 **A2L 查看器** 中打开该文件。
5. 使用 **连接并读取事件** 发送 `CONNECT`，读取从站属性（`MAX_CTO`、`MAX_DTO`、字节序、地址粒度、资源），并查询实时 DAQ 事件通道（`GET_DAQ_EVENT_INFO`）。

![XCP 配置及 A2L](../../../media/um/xcp/xcp-config-a2l.png)

## A2L 查看器

在 **诊断 → A2L 查看器** 下拉菜单中选择任意已配置的 XCP 连接来打开 A2L 查看器（就像 **服务** 列出 UDS 测试仪一样），或从 XCP 连接中点击 **查看**。

- **高性能渲染**：解析后的 A2L AST 缓存在主进程（Rust N-API `a2lfile`）中，而符号表则在 `e-virt-table` Canvas 虚拟网格上渲染，并支持 Rust 端过滤和分页——可流畅处理包含 10,000+ 个符号的 ECU A2L 文件。
- **按实例窗口**：每个 XCP 连接都会打开其自己的 `A2L Viewer` 窗口，并与其配置的 `a2lFile` 关联，当文件路径更改或连接重命名时会自动更新。
- **搜索与过滤**：按 **模块**、符号 **类型**（`Measurement`、`Characteristic`、`Axis`）、**组** 进行过滤，并在名称和描述中进行子字符串搜索。
- **符号详情与 IF_DATA 信息**：点击任意行可查看其地址、扩展、数据类型、字节序、位掩码、维度、限制以及 `COMPU_METHOD` 详细信息（可一键复制符号名称和十六进制地址）。点击 **信息** 可查看 `IF_DATA XCP` 的 CAN/UDP/TCP 参数、DAQ 事件以及非致命解析器警告。

![A2L 查看器渲染 12,387 个符号](../../../media/um/xcp/a2l-viewer.png)

![A2L 文件和 XCP IF_DATA 信息](../../../media/um/xcp/a2l-viewer-info.png)

## 在 Data、Graph、Gauge 和 Panel 中显示 A2L 信号

1. 给已保存的 XCP 连接配置 A2L 文件。在 **Data**、**Graph** 或 **Gauge** 中打开 **添加信号 → A2L**，选择连接、模块和类型，按名称或描述搜索符号。
2. 在 **Panel** 编辑器的 **数据源 → A2L** 中双击符号创建显示控件，或将它拖到已有控件。也可以从控件的 **信号 → A2L** 绑定。数值和显示控件可选择物理值或原始值。
3. 启动测量。绑定只负责显示，界面不会自动连接或发起读取。只有脚本通过对应的已保存 XCP 连接成功读取到符号所在的字节，或收到可按已配置 ODT 解码的 DAQ 报文，才会更新数值和时间戳。没有新数据时，图表不会追加采样点。

支持有 ECU 地址的标量测量量和直接存储的 `VALUE` 标定量。项目保存连接和符号引用，每次启动重新从 A2L 解析地址。数组、曲线、MAP、公式和二次有理换算暂不支持。可通过系统日志和 Trace 检查解析结果及实际通信。

## 支持的传输层

| 传输层              | 关键设置                                                                                  | 备注                                             |
| ---------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------- |
| **CAN / CAN-FD** | CAN 设备、`canIdCmd`（主站 → 从站）、`canIdResp`（从站 → 主站）、11 位/29 位扩展 ID、CAN-FD / BRS、填充字节和 DLC | 支持经典 CAN（最多 8 字节）和 CAN-FD（最多 64 字节），可选帧填充。     |
| **UDP**          | 远程 IP / 主机名、远程端口、超时                                                                   | 使用标准的 4 字节 XCP-on-Ethernet 帧格式（`LEN` + `CTR`）。 |
| **TCP**          | 远程 IP / 主机名、远程端口、超时                                                                   | 在持久 TCP 流上使用标准的 4 字节 XCP-on-Ethernet 帧格式。      |

## 网络视图

已保存的 XCP 连接会显示在 **网络** 视图中，并链接到其配置的 CAN 或以太网硬件节点。当用户脚本保持 XCP 连接打开时，Network 视图会显示其实时打开状态。

## 跟踪窗口

EcuBus-Pro 发送和接收的所有 XCP 数据包都会记录到 **Trace** 窗口中，并带有以连接名称为前缀的解码符号：

- **命令（主站 → 从站）**：`<conn>.CONNECT`、`<conn>.SHORT_UPLOAD`、`<conn>.DOWNLOAD`、`<conn>.GET_VERSION` 等。
- **响应与错误（从站 → 主站）**：`<conn>.RES`、`<conn>.ERR_ACCESS_LOCKED`、`<conn>.ERR_OUT_OF_RANGE` 等。
- **事件与服务请求**：`<conn>.EV_DAQ_OVERLOAD`、`<conn>.EV_CMD_PENDING`、`<conn>.SERV_TEXT` 等。
- **DAQ / STIM DTO**：`<conn>.DAQ<list>.ODT<odt>`（根据从站的 `DAQ_KEY_BYTE` 标识字段和字节序进行解码）。

使用 Trace 过滤器来隔离 XCP 流量（`xcpSent`、`xcpRecv`、`xcpErr`、`xcpEvent`、`xcpDaq`）。

## 脚本 API

用户脚本从 `'ECB'` 导入 XCP 辅助函数。您可以按名称打开已保存的连接，或使用内联的 CAN / UDP / TCP 地址。项目停止时，任何未关闭的句柄都会被自动清理。

```ts
import {
  Util,
  XcpCreateConnection,
  XcpCloseConnection,
  XcpConnect,
  XcpDisconnect,
  XcpSetMta,
  XcpUploadBytes,
  XcpShortUpload,
  XcpDownload
} from 'ECB'

Util.Init(async () => {
  // Open a connection saved in Diagnostics -> XCP (or pass an inline CAN/UDP/TCP object)
  const handle = await XcpCreateConnection('ecu')
  // Inline UDP example:
  // const handle = await XcpCreateConnection({ transport: 'udp', ip: '127.0.0.1', port: 5555 })

  try {
    const info = await XcpConnect(handle)
    console.log(
      `Connected: MAX_CTO=${info.maxCto}, MAX_DTO=${info.maxDto}, byteOrder=${info.commModeBasic.byteOrder}`
    )

    // Read 4 bytes directly with SHORT_UPLOAD
    const sample = await XcpShortUpload(handle, 4, 0x1000)
    console.log('SHORT_UPLOAD:', sample)

    // Read a larger block automatically split across MAX_CTO chunks
    await XcpSetMta(handle, 0x1000)
    const block = await XcpUploadBytes(handle, 32)
    console.log('UPLOAD_BYTES:', block.length)

    // Write calibration bytes (accepts number[], Uint8Array, or Buffer)
    await XcpSetMta(handle, 0x2000)
    await XcpDownload(handle, Buffer.from([0x01, 0x02, 0x03, 0x04]))

    await XcpDisconnect(handle)
  } finally {
    await XcpCloseConnection(handle)
  }
})
```

### 在脚本中读取 A2L 内容

脚本可以查询由 Rust N-API 引擎解析的 A2L 文件，而无需手动解析文本。每个 A2L 辅助函数都接受一个 `target`，它可以是：
- 来自 `XcpCreateConnection(...)` 的已打开 XCP 连接句柄（使用其配置的 `a2lFile`），
- 来自 **Diagnostics → XCP** 的已保存 XCP 连接名称，或
- 直接的 `.a2l` 文件路径（相对于项目目录或绝对路径）。

```ts
import {
  XcpCreateConnection,
  XcpCloseConnection,
  XcpConnect,
  XcpDisconnect,
  XcpGetA2lSummary,
  XcpGetA2lSymbol,
  XcpQueryA2lSymbols,
  XcpShortUpload
} from 'ECB'

Util.Init(async () => {
  // 检查元数据并按名称查找符号
  const summary = await XcpGetA2lSummary('xcp_ecu')
  console.log('A2L 项目：', summary.projectName, summary.modules[0])

  const sym = await XcpGetA2lSymbol('xcp_ecu', 'ASAM.M.SCALAR.UBYTE.IDENTICAL')
  const matches = await XcpQueryA2lSymbols('xcp_ecu', { query: 'SCALAR', kind: 'measurement', limit: 10 })
  console.log('匹配的测量量：', matches.total)

  const handle = await XcpCreateConnection('xcp_ecu')
  try {
    await XcpConnect(handle)
    if (sym?.address != null && sym.size) {
      const bytes = await XcpShortUpload(handle, sym.size, sym.address, sym.ecuAddressExtension)
      console.log(sym.name, bytes)
    }
    await XcpDisconnect(handle)
  } finally {
    await XcpCloseConnection(handle)
  }
})
```

> **性能提示**：解析后的 A2L 文档会按文件路径和修改时间戳缓存于主进程。对于大型多兆字节的 A2L 文件（10,000+ 个符号），请优先使用 `XcpGetA2lSummary`、`XcpQueryA2lSymbols` 和 `XcpGetA2lSymbol`，而不是使用 `XcpGetA2l` 传输完整模块对象。

### 可用的 Worker 辅助函数

- **会话与识别**：`XcpCreateConnection`、`XcpCloseConnection`、`XcpConnect`、`XcpDisconnect`、`XcpGetStatus`、`XcpSynch`、`XcpGetCommModeInfo`、`XcpGetVersion`、`XcpGetId`、`XcpReadId`、`XcpSetRequest`、`XcpGetSeed`、`XcpUnlock`
- **内存传输与标定**：`XcpSetMta`、`XcpUpload`、`XcpUploadBytes`、`XcpShortUpload`、`XcpBuildChecksum`、`XcpDownload`、`XcpDownloadNext`、`XcpShortDownload`、`XcpModifyBits`、`XcpSetCalPage`、`XcpGetCalPage`、`XcpCopyCalPage`、`XcpGetPagProcessorInfo`
- **DAQ**：`XcpGetDaqProcessorInfo`、`XcpGetDaqResolutionInfo`、`XcpGetDaqEventInfo`、`XcpGetDaqClock`、`XcpFreeDaq`、`XcpAllocDaq`、`XcpAllocOdt`、`XcpAllocOdtEntry`、`XcpClearDaqList`、`XcpSetDaqPtr`、`XcpWriteDaq`、`XcpSetDaqListMode`、`XcpStartStopDaqList`、`XcpStartStopSynch`、`XcpReadIndication`
- **编程（PGM）**：`XcpProgramStart`、`XcpProgramClear`、`XcpProgram`、`XcpProgramNext`、`XcpProgramReset`、`XcpProgramVerify`
- **A2L**：`XcpGetA2l`、`XcpGetA2lSummary`、`XcpGetA2lSymbol`、`XcpQueryA2lSymbols`、`XcpGetA2lIfData`

## 示例项目

请参阅内置的 **XCP + A2L Demo** 示例（`resources/examples/xcp/`），其中包含一个使用模拟 XCP-on-CAN 从站（`SIMULATE_0`）、`ASAP2_Demo_V161.a2l` 以及包含 12,387 个符号的 ECU A2L 文件（`4520D30S.a2l`）的完整可运行项目。

![XCP + A2L 演示在 Trace 与报文中的执行情况](../../../media/um/xcp/xcp-demo-run.png)
