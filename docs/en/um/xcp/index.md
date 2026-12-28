# XCP

EcuBus-Pro includes an ASAM MCD-1 XCP master for connecting to XCP slaves over **CAN / CAN-FD**, **UDP**, and **TCP**, together with a native Rust N-API **ASAM MCD-2 MC (A2L)** parser and a virtualized **A2L Viewer**. You can configure connections and A2L files in the GUI, inspect tens of thousands of measurements and characteristics smoothly, monitor decoded XCP traffic in the Trace window, and automate measurement, calibration, and programming from TypeScript scripts.

## XCP Configuration Window

Open the XCP configuration window from the menu bar via **Diagnostics → XCP**.

1. Click **Add** in the connection tree to create a new XCP connection.
2. Give the connection a unique **Name** (this name can be referenced directly from user scripts via `XcpCreateConnection('name')` and A2L helpers such as `XcpGetA2lSymbol('name', ...)`).
3. Choose the **Transport** and fill in the transport parameters.
4. Optionally configure an **A2L file** in the **A2L** section:
   - Click **Browse** to select a `.a2l` file (stored relative to the project folder when possible).
   - Click **Parse** to parse the file via the Rust N-API addon, preview project/module symbol counts and warnings, and automatically merge XCP DAQ events from `IF_DATA XCP` into the **DAQ event** dropdown.
   - Click **View** to open the file directly in **A2L Viewer**.
5. Use **Connect & Read Events** to send `CONNECT`, read slave properties (`MAX_CTO`, `MAX_DTO`, byte order, address granularity, resources), and query live DAQ event channels (`GET_DAQ_EVENT_INFO`).

![XCP Configuration with A2L](../../../media/um/xcp/xcp-config-a2l.png)

## A2L Viewer

Open the A2L viewer from the **Diagnostics → A2L Viewer** dropdown by selecting any configured XCP connection (just like **Services** lists UDS testers), or click **View** from an XCP connection.

- **High-Performance Rendering**: Parsed A2L ASTs stay cached in the main process (Rust N-API `a2lfile`), while the symbol table renders on an `e-virt-table` Canvas virtual grid with Rust-side filtering and pagination—handling 10,000+ symbol ECU A2L files smoothly.
- **Per-Instance Windows**: Each XCP connection opens its own `A2L Viewer` window tied to its configured `a2lFile`, automatically updating when the file path changes or when the connection is renamed.
- **Search & Filter**: Filter by **Module**, symbol **Kind** (`Measurement`, `Characteristic`, `Axis`), **Group**, and substring search across names and descriptions.
- **Symbol Detail & IF_DATA Info**: Click any row to inspect its address, extension, data type, byte order, bit mask, dimensions, limits, and `COMPU_METHOD` details (with one-click copy for symbol name and hex address). Click **Info** to inspect `IF_DATA XCP` CAN/UDP/TCP parameters, DAQ events, and non-fatal parser warnings.

![A2L Viewer Rendering 12,387 Symbols](../../../media/um/xcp/a2l-viewer.png)

![A2L File and XCP IF_DATA Info](../../../media/um/xcp/a2l-viewer-info.png)

## Display A2L signals in Data, Graph, Gauge and Panel

1. Configure an A2L file on a saved XCP connection. In **Data**, **Graph** or **Gauge**, open **Add Signal → A2L**. Choose a connection, module and symbol type, then search by name or description.
2. In the **Panel** editor, open **Sources → A2L**. Double-click a symbol to create a display or drag it onto an existing control. You can also use **Signal → A2L** in the control properties. Number and display controls can show physical or raw values.
3. Start measurement. Binding a symbol never opens a connection or requests data. Values and timestamps update only when a script reads the corresponding bytes through the saved XCP connection or a DAQ packet arrives with a known ODT mapping. Graphs add no points between samples.

Bindings support scalar measurements with ECU addresses and directly stored `VALUE` characteristics. The project stores references and resolves addresses from the A2L file at each start. Arrays, curves, maps, formulas and quadratic rational conversions are unsupported. Check the system log and Trace for lookup or read errors.

## Supported Transports

| Transport | Key Settings | Notes |
| --- | --- | --- |
| **CAN / CAN-FD** | CAN device, `canIdCmd` (Master → Slave), `canIdResp` (Slave → Master), 11-bit/29-bit extended ID, CAN-FD / BRS, padding byte & DLC | Supports classic CAN (up to 8 bytes) and CAN-FD (up to 64 bytes) with optional frame padding. |
| **UDP** | Remote IP / hostname, remote port, timeout | Uses standard 4-byte XCP-on-Ethernet framing (`LEN` + `CTR`). |
| **TCP** | Remote IP / hostname, remote port, timeout | Uses standard 4-byte XCP-on-Ethernet framing over a persistent TCP stream. |

## Network View

Saved XCP connections appear in the **Network** view linked to their configured CAN or Ethernet hardware node. While a user script holds an XCP connection open, the Network view displays its live open status.

## Trace Window

All XCP packets transmitted and received by EcuBus-Pro are logged to the **Trace** window with decoded symbols prefixed by the connection name:

- **Commands (Master → Slave)**: `<conn>.CONNECT`, `<conn>.SHORT_UPLOAD`, `<conn>.DOWNLOAD`, `<conn>.GET_VERSION`, etc.
- **Responses & Errors (Slave → Master)**: `<conn>.RES`, `<conn>.ERR_ACCESS_LOCKED`, `<conn>.ERR_OUT_OF_RANGE`, etc.
- **Events & Service Requests**: `<conn>.EV_DAQ_OVERLOAD`, `<conn>.EV_CMD_PENDING`, `<conn>.SERV_TEXT`, etc.
- **DAQ / STIM DTOs**: `<conn>.DAQ<list>.ODT<odt>` (decoded according to the slave's `DAQ_KEY_BYTE` identification field and byte order).

Use the Trace filter to isolate XCP traffic (`xcpSent`, `xcpRecv`, `xcpErr`, `xcpEvent`, `xcpDaq`).

## Script API

User scripts import XCP helpers from `'ECB'`. You can open either a saved connection by name or an inline CAN / UDP / TCP address. Any unclosed handles are automatically cleaned up when the project stops.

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

### Reading A2L Content in Scripts

Scripts can query A2L files parsed by the Rust N-API engine without manually parsing text. Every A2L helper accepts a `target` that can be:
- An open XCP connection handle from `XcpCreateConnection(...)` (uses its configured `a2lFile`),
- A saved XCP connection name from **Diagnostics → XCP**, or
- A direct `.a2l` file path (relative to the project directory or absolute).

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
  // Inspect metadata and look up a symbol by name
  const summary = await XcpGetA2lSummary('xcp_ecu')
  console.log('A2L project:', summary.projectName, summary.modules[0])

  const sym = await XcpGetA2lSymbol('xcp_ecu', 'ASAM.M.SCALAR.UBYTE.IDENTICAL')
  const matches = await XcpQueryA2lSymbols('xcp_ecu', { query: 'SCALAR', kind: 'measurement', limit: 10 })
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

> **Performance tip**: Parsed A2L documents are cached in the main process by file path and modification timestamp. For large multi-megabyte A2L files (10,000+ symbols), prefer `XcpGetA2lSummary`, `XcpQueryA2lSymbols`, and `XcpGetA2lSymbol` instead of transferring the full module object with `XcpGetA2l`.

### Available Worker Helpers

- **Session & Identification**: `XcpCreateConnection`, `XcpCloseConnection`, `XcpConnect`, `XcpDisconnect`, `XcpGetStatus`, `XcpSynch`, `XcpGetCommModeInfo`, `XcpGetVersion`, `XcpGetId`, `XcpReadId`, `XcpSetRequest`, `XcpGetSeed`, `XcpUnlock`
- **Memory Transfer & Calibration**: `XcpSetMta`, `XcpUpload`, `XcpUploadBytes`, `XcpShortUpload`, `XcpBuildChecksum`, `XcpDownload`, `XcpDownloadNext`, `XcpShortDownload`, `XcpModifyBits`, `XcpSetCalPage`, `XcpGetCalPage`, `XcpCopyCalPage`, `XcpGetPagProcessorInfo`
- **DAQ**: `XcpGetDaqProcessorInfo`, `XcpGetDaqResolutionInfo`, `XcpGetDaqEventInfo`, `XcpGetDaqClock`, `XcpFreeDaq`, `XcpAllocDaq`, `XcpAllocOdt`, `XcpAllocOdtEntry`, `XcpClearDaqList`, `XcpSetDaqPtr`, `XcpWriteDaq`, `XcpSetDaqListMode`, `XcpStartStopDaqList`, `XcpStartStopSynch`, `XcpReadIndication`
- **Programming (PGM)**: `XcpProgramStart`, `XcpProgramClear`, `XcpProgram`, `XcpProgramNext`, `XcpProgramReset`, `XcpProgramVerify`
- **A2L**: `XcpGetA2l`, `XcpGetA2lSummary`, `XcpGetA2lSymbol`, `XcpQueryA2lSymbols`, `XcpGetA2lIfData`

## Example Project

See the built-in **XCP + A2L Demo** example (`resources/examples/xcp/`) for a complete runnable project using a simulated XCP-on-CAN slave (`SIMULATE_0`), `ASAP2_Demo_V161.a2l`, and a 12,387-symbol ECU A2L file (`4520D30S.a2l`).

![XCP + A2L Demo Execution in Trace and Message](../../../media/um/xcp/xcp-demo-run.png)
