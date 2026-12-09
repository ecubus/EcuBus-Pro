# XCP

EcuBus-Pro 包含一个 ASAM MCD-1 XCP 主站，用于通过 **CAN / CAN-FD**、**UDP** 和 **TCP** 连接到 XCP 从站，并内置基于 Rust N-API 的 **ASAM MCD-2 MC（A2L）** 解析引擎和高性能 **A2L 查看窗口**。您可以在 GUI 中配置连接与 A2L 文件路径、流畅浏览数万条观测量与标定量、在 Trace 窗口中监控解码后的 XCP 流量，并通过 TypeScript 脚本自动化测量、标定和编程。

## XCP 配置窗口

通过菜单栏中的 **诊断 → XCP** 打开 XCP 配置窗口。

1. 在连接树中点击 **添加** 以创建新的 XCP 连接。
2. 为连接指定唯一的 **名称**（该名称可通过 `XcpCreateConnection('name')` 及 `XcpGetA2lSymbol('name', ...)` 从用户脚本中直接引用）。
3. 选择 **传输层** 并填写传输参数。
4. 可在 **A2L** 区域关联 A2L 文件：
   - 点击 **Browse** 选择 `.a2l` 文件（工程已保存时自动转为相对路径）。
   - 点击 **Parse** 调用 Rust N-API 解析器预览工程/模块符号统计与警告，并自动将 `IF_DATA XCP` 中的 DAQ 事件合并到 **DAQ event** 下拉列表。
   - 点击 **View** 可直接在 **A2L Viewer** 窗口中打开该文件。
5. 使用 **连接并读取事件** 发送 `CONNECT`、读取从站属性（`MAX_CTO`、`MAX_DTO`、字节序、地址粒度、资源），并查询实时 DAQ 事件通道（`GET_DAQ_EVENT_INFO`）。

![XCP 配置与 A2L 预览](../../../media/um/xcp/xcp-config-a2l.png)

## A2L 查看窗口（A2L Viewer）

与 **Services** 按 UDS Tester 展开下拉类似，点击顶部 **诊断 → A2L Viewer** 下拉菜单即可选择任意 XCP 实例打开对应的 A2L 查看窗口（也可以在 XCP 配置页直接点击 **View**）。

- **高性能架构**：A2L 解析结果常驻主进程 Rust 侧并按文件修改时间缓存，表格采用 `e-virt-table` Canvas 虚拟渲染，关键字搜索、类型过滤、分组过滤与分页均在 Rust 侧完成，上万条符号也能流畅滚动。
- **按 XCP 实例独立窗口**：每个 XCP 实例拥有独立的 `A2L Viewer` 窗口并自动绑定其配置的 `a2lFile`，修改 A2L 路径或重命名连接时窗口会自动同步。
- **多维检索**：支持切换 **Module**、按类型（`Measurement` / `Characteristic` / `Axis`）筛选、按 **Group** 筛选及名称/描述模糊搜索。
- **符号详情与 IF_DATA 信息**：点击表格任意行即可在底部面板查看地址、地址扩展、数据类型、字节序、BitMask、数组维度、上下限与 `COMPU_METHOD` 详情（支持一键复制符号名与十六进制地址）；点击 **Info** 可查看 `IF_DATA XCP` 的 CAN/UDP/TCP 参数、DAQ 事件表与解析警告。

![A2L 查看器渲染 12,387 个符号](../../../media/um/xcp/a2l-viewer.png)

![A2L 文件与 XCP IF_DATA 信息](../../../media/um/xcp/a2l-viewer-info.png)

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

脚本可直接调用由 Rust N-API 驱动的 A2L 查询接口，无需手动解析文本。所有 A2L 辅助函数的 `target` 参数都支持三种形式：
- `XcpCreateConnection(...)` 返回的已打开 XCP 连接句柄（自动使用该连接配置的 `a2lFile`）；
- **诊断 → XCP** 中保存的连接名称；
- 直接传入 `.a2l` 文件路径（相对工程目录或绝对路径）。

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
  // 获取 A2L 摘要并按名称查询单个符号
  const summary = await XcpGetA2lSummary('xcp_ecu')
  console.log('A2L project:', summary.projectName, summary.modules[0])

  const sym = await XcpGetA2lSymbol('xcp_ecu', 'ASAM.M.SCALAR.UBYTE.IDENTICAL')
  const matches = await XcpQueryA2lSymbols('xcp_ecu', {
    query: 'SCALAR',
    kind: 'measurement',
    limit: 10
  })
  console.log('Matched measurements:', matches.total)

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

> **性能提示**：主进程会按文件路径与修改时间缓存已解析的 A2L 文档。面对数 MB、上万符号的大型 A2L 文件，建议优先使用 `XcpGetA2lSummary`、`XcpQueryA2lSymbols` 和 `XcpGetA2lSymbol` 按需查询，避免用 `XcpGetA2l` 一次性跨线程序列化全部符号。

### 可用的 Worker 辅助函数

- **会话与识别**：`XcpCreateConnection`、`XcpCloseConnection`、`XcpConnect`、`XcpDisconnect`、`XcpGetStatus`、`XcpSynch`、`XcpGetCommModeInfo`、`XcpGetVersion`、`XcpGetId`、`XcpReadId`、`XcpSetRequest`、`XcpGetSeed`、`XcpUnlock`
- **内存传输与标定**：`XcpSetMta`、`XcpUpload`、`XcpUploadBytes`、`XcpShortUpload`、`XcpBuildChecksum`、`XcpDownload`、`XcpDownloadNext`、`XcpShortDownload`、`XcpModifyBits`、`XcpSetCalPage`、`XcpGetCalPage`、`XcpCopyCalPage`、`XcpGetPagProcessorInfo`
- **DAQ**：`XcpGetDaqProcessorInfo`、`XcpGetDaqResolutionInfo`、`XcpGetDaqEventInfo`、`XcpGetDaqClock`、`XcpFreeDaq`、`XcpAllocDaq`、`XcpAllocOdt`、`XcpAllocOdtEntry`、`XcpClearDaqList`、`XcpSetDaqPtr`、`XcpWriteDaq`、`XcpSetDaqListMode`、`XcpStartStopDaqList`、`XcpStartStopSynch`、`XcpReadIndication`
- **编程（PGM）**：`XcpProgramStart`、`XcpProgramClear`、`XcpProgram`、`XcpProgramNext`、`XcpProgramReset`、`XcpProgramVerify`
- **A2L**：`XcpGetA2l`、`XcpGetA2lSummary`、`XcpGetA2lSymbol`、`XcpQueryA2lSymbols`、`XcpGetA2lIfData`

## 示例工程

内置示例 **XCP + A2L 示例**（`resources/examples/xcp/`）包含零硬件可运行的仿真 XCP-on-CAN 从站（`SIMULATE_0`）、标准 `ASAP2_Demo_V161.a2l` 以及包含 12,387 个符号的大型车规 ECU A2L（`4520D30S.a2l`），开箱即可体验 XCP 通信与 A2L 查看器。

![XCP + A2L 示例运行效果](../../../media/um/xcp/xcp-demo-run.png)
