# XCP + A2L Demo

This example demonstrates EcuBus-Pro's **XCP-on-CAN** master, **Rust N-API A2L parser**, **A2L Viewer** (`e-virt-table`), and **XCP/A2L Worker Script API** on a simulated CAN bus (`SIMULATE_0`) with no physical hardware required.

## Included Files

| File | Description |
| --- | --- |
| `xcp.ecb` | Project with `SIMULATE_0`, two XCP connections (`xcp_ecu` and `xcp_large_a2l`), two script nodes, and pre-arranged **A2L Viewer** + **Trace** windows. |
| `ASAP2_Demo_V161.a2l` | Standard ASAM ASAP2 v1.61 demo file (~154 KB) containing full `A2ML`, `IF_DATA XCP` (`XCP_ON_CAN` IDs `0x51`/`0x50` and DAQ `EVENT`s `5ms` / `extEvent`), `GROUP` hierarchy, `COMPU_METHOD`s, and scalar/array/curve/map/cuboid definitions. |
| `4520D30S.a2l` | Large real-world automotive ECU A2L file (~5.5 MB, **12,387 symbols**: 6,844 `MEASUREMENT`, 4,702 `CHARACTERISTIC`, 841 `AXIS_PTS`, 593 `COMPU_METHOD`) sourced from `pyA2L/examples`, ideal for benchmarking Rust N-API parsing and `e-virt-table` virtual scrolling. |
| `xcp_slave.ts` | Simulated XCP-on-CAN slave responding on `0x51` (CMD) / `0x50` (RESP) with memory seeded at addresses from `ASAP2_Demo_V161.a2l`. |
| `xcp_master.ts` | Master script that queries A2L metadata/symbols via `XcpGetA2lSummary`, `XcpGetA2lIfData`, `XcpGetA2lSymbol`, and `XcpQueryA2lSymbols`, connects to `xcp_ecu`, reads a measurement, calibrates a characteristic, and queries the large `4520D30S.a2l` file. |

## How to Run

1. Open `xcp.ecb` in EcuBus-Pro.
2. **Explore the A2L Viewer** (**Diagnostics → A2L Viewer**):
   - The **A2L Viewer** dropdown lists every XCP connection (`xcp_ecu`, `xcp_large_a2l`), just like **Services** lists UDS testers.
   - By default the project opens **A2L Viewer - xcp_large_a2l** (`4520D30S.a2l`, 12,387 symbols rendered smoothly with `e-virt-table`). Try typing in the search box (e.g. `TCO`), filtering by **Measurement / Characteristic / Axis**, paging through results, or clicking any row to inspect full symbol details and `COMPU_METHOD` parameters.
   - Open **Diagnostics → A2L Viewer → xcp_ecu** (`ASAP2_Demo_V161.a2l`) and click **Info** to view parsed `IF_DATA XCP` CAN parameters, DAQ Events, and `GROUP` filtering.
3. **Configure / Inspect XCP** (**Diagnostics → XCP**):
   - Select `xcp_ecu` to see its `a2lFile` setting (`ASAP2_Demo_V161.a2l`), click **Parse** to preview summary/events, or click **View** to jump directly into the A2L Viewer.
4. **Run the Simulation**:
   - Click **Start** in the top toolbar.
   - `xcp_slave.ts` starts the simulated XCP slave and `xcp_master.ts` connects, resolves `ASAM.M.SCALAR.UBYTE.IDENTICAL` (`0x13A00`) and `ASAM.C.SCALAR.UWORD.IDENTICAL` (`0x810002`) from A2L, reads/writes ECU memory, and queries `4520D30S.a2l`.
   - Observe decoded XCP commands/responses (`xcp_ecu.CONNECT`, `xcp_ecu.SHORT_UPLOAD`, `xcp_ecu.SET_MTA`, `xcp_ecu.DOWNLOAD`, etc.) in the **Trace** window and logs in the **Message** window.
