/**
 * **EcuBus-Pro worker script API** — modules re-exported here are bundled into `resources/lib/js/index.js`
 * and loaded inside a Node.js `worker_thread` for diagnostics, panels, and automation scripts.
 *
 * @remarks
 * ### Architecture
 * - **Worker thread**: user TypeScript/JavaScript runs here with a restricted API surface.
 * - **Main process**: hardware (CAN, LIN, DoIP, SOME/IP via vSomeIP, etc.) and IPC handlers live here.
 * - **Bridge**: RPC (`postMessage` with `type: 'rpc'`) and events (`type: 'event'`) connect the worker to
 *   `UdsTester` (`src/main/workerClient.ts`), which dispatches to `NodeClass` (`src/main/nodeItem.ts`).
 *
 * ### Primary entry points
 * | Export | Role |
 * |--------|------|
 * | {@link Util} / `UtilClass` | Lifecycle, variables, CAN/LIN/SOME/IP **listeners**, diagnostics hooks |
 * | `output`, `setSignal`, `setVar`, … | Send frames / signals / variables to the main side |
 * | {@link startPeriodicCan} | Schedule a CAN frame and update or stop it from the script |
 * | {@link someipRequest}, {@link someipNotify}, {@link someipSubscribe} | SOME/IP operations (RPC to vSomeIP client) |
 * | {@link startLog}, {@link stopLog}, {@link stopAllLogs} | Main-process ASC / BLF bus log recording |
 * | {@link XcpCreateConnection}, {@link XcpConnect}, … | XCP master over CAN / UDP / TCP |
 * | {@link canopen} namespace | CANopen helpers (separate submodule) |
 *
 * ### Documentation tags
 * Throughout this folder, public APIs use **TSDoc** conventions (`@param`, `@returns`, `@throws`, `@example`,
 * `@remarks`, `@category`, `@module`) so they render cleanly in TypeDoc and IDE hovers.
 *
 * @packageDocumentation
 * @module worker
 *
 * @example Basic script shape
 * ```typescript
 * import { Util } from 'ecubus-worker' // bundled path depends on your project template
 *
 * Util.Init(async () => {
 *   // runs after worker is wired to the main process
 * })
 * ```
 */

export * from './uds'
export * from './someip'
export * from './cantp'
export * from './periodicCan'
export * from './log'
export * from './xcp'
export * from './secureAccess'
export * from './crc'
export * from './cryptoExt'
export * from './utli'
/**
 * CANopen API (nested namespace to avoid symbol collisions with the flat UDS worker surface).
 *
 * @remarks
 * Re-exports the `canopen` npm package (node-canopen), which ships its own types.
 *
 * @module canopen
 * @category canopen
 */
export * as canopen from './canopen'
