/**
 * Bus trace logging worker API — dynamically start and stop **ASC** or **BLF** recordings
 * from automation and test scripts.
 *
 * @remarks
 * Unlike manual script-side recording via {@link UtilClass.OnCan} / {@link UtilClass.OnLin},
 * this API delegates recording to the **main process** (`NodeClass.logApi` → `DeviceTransportRouter`
 * → `ascTransport` / `blfTransport`). As a result:
 * - Captures **both TX and RX** frames, including frames sent by the script itself via `output()`
 *   or `outputDiag()` (which are suppressed from the script's own `OnCan` / `OnLin` callbacks).
 * - Captures **raw unmodified payload bytes**, hardware/driver timestamps, channel indices,
 *   bus error frames, and LIN bus events automatically when `can` / `lin` are enabled.
 * - Can be called anywhere at runtime: in `Util.Init()`, `describe()` `before()`/`after()`,
 *   `test()`, `beforeEach()`/`afterEach()`, or event callbacks (avoid top-level module scope).
 * - {@link LogRecorder.stop} / {@link stopLog} awaits full disk flush and header finalization
 *   (including BLF zlib compression + 144-byte header update and ASC `End TriggerBlock`),
 *   so the file is immediately valid when the promise resolves.
 * - Any recordings still active when the script/test node closes are automatically closed.
 *
 * @module log
 * @category Log
 *
 * @example Record a separate BLF file for each test case
 * ```ts
 * import { describe, test, startLog, output, CAN_ID_TYPE } from 'ECB'
 *
 * describe('ECU Regression', () => {
 *   test('TC01_SessionControl', async () => {
 *     const logger = await startLog('logs/TC01_SessionControl.blf')
 *     try {
 *       await output({
 *         id: 0x7e0,
 *         dir: 'OUT',
 *         data: Buffer.from([0x02, 0x10, 0x03, 0, 0, 0, 0, 0]),
 *         msgType: { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false }
 *       })
 *     } finally {
 *       await logger.stop()
 *     }
 *     console.log('Saved trace:', logger.path)
 *   })
 * })
 * ```
 *
 * @example Record only CAN or both CAN and LIN to ASC
 * ```ts
 * import { startLog, stopLog } from 'ECB'
 *
 * const logger = await startLog({
 *   path: 'logs/can_lin_case.asc',
 *   devices: ['PEAK_1', 'LIN_1'],
 *   can: true,
 *   lin: true
 * })
 * // ... run test steps ...
 * await stopLog(logger)
 * ```
 */

import { emitWorkerEventWithReply } from './uds'

/**
 * Supported bus log file formats.
 *
 * - `'asc'`: Vector ASCII log format (supports CAN and LIN frames, errors, and events).
 * - `'blf'`: Vector Binary Logging Format (supports CAN and CAN-FD frames and errors).
 *
 * @category Log
 */
export type LogFormat = 'asc' | 'blf'

/**
 * Configuration options passed to {@link startLog}.
 *
 * @category Log
 */
export interface LogStartOptions {
  /**
   * Output file path.
   *
   * @remarks
   * Relative paths are resolved against `process.env.PROJECT_ROOT`.
   * Missing parent directories are created automatically.
   * If no file extension is present, `.asc` or `.blf` is appended based on {@link format}.
   */
  path: string
  /**
   * Output log format (`'asc'` or `'blf'`).
   *
   * @remarks
   * Optional when {@link path} ends with `.asc` or `.blf` (case-insensitive).
   * Required when {@link path} does not carry a recognized extension.
   */
  format?: LogFormat
  /**
   * Device names or device IDs to record.
   *
   * @remarks
   * When omitted, records all matching CAN/LIN devices attached to the current script/test node
   * (or all active matching CAN/LIN devices in the project if the node has no attached channels).
   */
  devices?: string[]
  /**
   * Whether to record all CAN-related traffic (`canBase` and `canError`).
   *
   * @remarks
   * - For `'blf'`, defaults to `true` (`false` is invalid because BLF only supports CAN).
   * - For `'asc'`, defaults to `true` when neither `can` nor `lin` is specified; if only
   *   `lin: true` is passed, CAN is disabled automatically.
   */
  can?: boolean
  /**
   * Whether to record all LIN-related traffic (`linBase`, `linError`, and `linEvent`).
   *
   * @remarks
   * - Supported for `'asc'` only (passing `lin: true` with `'blf'` throws an error).
   * - For `'asc'`, defaults to `true` when neither `can` nor `lin` is specified; if only
   *   `can: true` is passed, LIN is disabled automatically.
   */
  lin?: boolean
  /**
   * Zlib compression level for `'blf'` files.
   *
   * @remarks
   * Ignored for `'asc'`. Valid values: `-1` (zlib default), `0` (no compression), or `1`–`9`.
   * Defaults to `-1`.
   */
  compression?: number
}

/**
 * Handle returned by {@link startLog} representing an active main-process log recording session.
 *
 * @category Log
 */
export interface LogRecorder {
  /** Opaque recorder identifier managed by the main process. */
  readonly id: string
  /** Resolved absolute path of the generated `.asc` or `.blf` file. */
  readonly path: string
  /** Effective format (`'asc'` or `'blf'`). */
  readonly format: LogFormat
  /** Whether {@link stop} (or {@link stopLog} / {@link stopAllLogs}) has already stopped this recorder. */
  readonly stopped: boolean
  /**
   * Stop recording, flush all buffered frames, and finalize the log file on disk.
   *
   * @remarks
   * Calling `stop()` more than once is a safe no-op.
   */
  stop(): Promise<void>
}

interface LogStartResult {
  id: string
  path: string
  format: LogFormat
}

const activeRecorders = new Map<string, { markStopped: () => void }>()

/**
 * Start a main-process bus log recording to an **ASC** or **BLF** file.
 *
 * @param pathOrOptions - Output file path (format inferred from `.asc` / `.blf` extension)
 *   or a full {@link LogStartOptions} object.
 * @returns Promise resolving to a {@link LogRecorder} handle with the resolved file `path` and a `stop()` method.
 * @throws If the path/format is invalid, `lin: true` is requested for BLF, neither `can` nor `lin`
 *   is enabled, a specified device does not exist, or no active matching devices are available.
 *
 * @category Log
 *
 * @example Start by file path (format inferred from extension)
 * ```ts
 * const logger = await startLog('logs/tc_01.blf')
 * // ... execute test ...
 * await logger.stop()
 * ```
 *
 * @example Start with explicit bus selection
 * ```ts
 * const logger = await startLog({
 *   path: 'logs/tc_02.asc',
 *   devices: ['CAN1'],
 *   can: true
 * })
 * // ... execute test ...
 * await stopLog(logger)
 * ```
 */
export async function startLog(pathOrOptions: string | LogStartOptions): Promise<LogRecorder> {
  const options: LogStartOptions =
    typeof pathOrOptions === 'string' ? { path: pathOrOptions } : pathOrOptions

  const result = (await emitWorkerEventWithReply('logApi', {
    op: 'start',
    path: options.path,
    format: options.format,
    devices: options.devices,
    can: options.can,
    lin: options.lin,
    compression: options.compression
  })) as LogStartResult

  let isStopped = false
  activeRecorders.set(result.id, {
    markStopped: () => {
      isStopped = true
    }
  })

  const recorder: LogRecorder = {
    get id() {
      return result.id
    },
    get path() {
      return result.path
    },
    get format() {
      return result.format
    },
    get stopped() {
      return isStopped
    },
    async stop(): Promise<void> {
      if (isStopped) {
        return
      }
      isStopped = true
      activeRecorders.delete(result.id)
      await emitWorkerEventWithReply('logApi', {
        op: 'stop',
        id: result.id
      })
    }
  }

  return recorder
}

/**
 * Stop an active bus log recording started by {@link startLog} and wait until the file is flushed and closed.
 *
 * @param target - Either the {@link LogRecorder} returned by {@link startLog} or its string `id`.
 * @returns Promise resolving once all buffered frames are written and the ASC/BLF file is finalized.
 *
 * @category Log
 *
 * @example
 * ```ts
 * const logger = await startLog('logs/case_01.asc')
 * // ... execute test ...
 * await stopLog(logger)
 * ```
 */
export async function stopLog(target: string | LogRecorder): Promise<void> {
  if (typeof target !== 'string') {
    await target.stop()
    return
  }
  const tracked = activeRecorders.get(target)
  tracked?.markStopped()
  activeRecorders.delete(target)
  await emitWorkerEventWithReply('logApi', {
    op: 'stop',
    id: target
  })
}

/**
 * Stop all active bus log recordings started by the current script/test node and wait until every file is finalized.
 *
 * @returns Promise resolving once all active log files are flushed and closed.
 *
 * @category Log
 *
 * @example Clean up in an `after()` hook
 * ```ts
 * after(async () => {
 *   await stopAllLogs()
 * })
 * ```
 */
export async function stopAllLogs(): Promise<void> {
  for (const tracked of activeRecorders.values()) {
    tracked.markStopped()
  }
  activeRecorders.clear()
  await emitWorkerEventWithReply('logApi', {
    op: 'stopAll'
  })
}
