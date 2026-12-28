/**
 * Periodic CAN transmission for script and test nodes.
 *
 * @remarks
 * The worker sends commands when a task starts, changes or stops. The CAN channel
 * schedules each transmission. A registered `setTxPending` callback still runs
 * before each transmission and adds the worker round trip to the send path.
 *
 * @module periodicCan
 * @category CAN
 */

import type { CanMsgType } from '../share/can'
import { emitWorkerEventWithReply } from './uds'

/**
 * Payload bytes for a periodic frame. Accepts a Node.js `Buffer`, a `Uint8Array`
 * or an array of integers from 0 to 255.
 *
 * @category CAN
 */
export type PeriodicCanData = Uint8Array | readonly number[]

/**
 * Frame and schedule passed to {@link startPeriodicCan}.
 *
 * @category CAN
 */
export interface PeriodicCanOptions {
  /** Arbitration ID, 11 bits by default or 29 bits with `CAN_ID_TYPE.EXTENDED`. */
  id: number
  /** Initial payload, up to 8 bytes for classic CAN or 64 bytes for CAN FD. */
  data: PeriodicCanData
  /** Cycle in whole microseconds from 1,000 to 2,147,483,647,000. Use 100,000 for 100 ms. */
  periodUs: number
  /** Name of an attached CAN channel. Required when the node has multiple CAN channels. */
  device?: string
  /** Same flags as `output`. Defaults to a standard classic CAN data frame. */
  msgType?: Partial<CanMsgType>
  /** Optional frame name for trace display. */
  name?: string
  /** Optional CAN database ID. Defaults to the channel's configured database. */
  database?: string
}

/**
 * Controls one periodic frame. Each task belongs to the node that created it.
 *
 * @category CAN
 */
export interface PeriodicCanTask {
  /**
   * Replace the payload for future transmissions without restarting the schedule.
   *
   * @param data - New frame bytes. Frames already queued by the driver keep their original data.
   * @returns A promise that resolves once the scheduler accepts the new payload.
   * @throws If the payload is invalid or the task has stopped.
   */
  update(data: PeriodicCanData): Promise<void>
  /**
   * Stop scheduling new frames. Repeated calls are safe.
   *
   * @returns A promise that resolves when the task stops. A frame already
   * submitted to the driver may still appear on the bus.
   */
  stop(): Promise<void>
}

/**
 * Start periodic CAN or CAN FD transmission on a channel attached to the current node.
 *
 * @remarks
 * The scheduler keeps sending the latest payload until the task stops or the
 * node exits. Before submitting other frames on the channel, it accounts for
 * the nearest periodic deadline and the estimated time of frames in flight.
 * All periodic tasks on supported Kvaser channels can use onboard buffers.
 * Driver queues and bus arbitration can still delay transmission.
 * To reuse a frame from `output`, pass `{ ...frame, periodUs: 100_000 }`.
 *
 * @param options - CAN frame, target channel and period in microseconds.
 * @returns A promise that resolves to a {@link PeriodicCanTask} when the schedule is registered.
 * @throws If the channel is unavailable, the frame or period is invalid, or scheduling fails.
 * @category CAN
 *
 * @example
 * ```ts
 * import { startPeriodicCan, type PeriodicCanTask, Util } from 'ECB'
 *
 * let nm: PeriodicCanTask | undefined
 * Util.Init(async () => {
 *   nm = await startPeriodicCan({
 *     id: 0x510, periodUs: 100_000,
 *     data: [1, 0, 0, 0, 0, 0, 0, 0]
 *   })
 * })
 * Util.OnKey('u', async () => {
 *   await nm?.update([1, 1, 0, 0, 0, 0, 0, 0])
 * })
 * Util.End(async () => {
 *   await nm?.stop()
 * })
 * ```
 */
export async function startPeriodicCan(options: PeriodicCanOptions): Promise<PeriodicCanTask> {
  const handle: number = await emitWorkerEventWithReply('canApi', {
    op: 'startPeriodicCan',
    id: options.id,
    device: options.device,
    msgType: options.msgType,
    data: options.data,
    periodUs: options.periodUs,
    name: options.name,
    database: options.database
  })
  let stopping: Promise<void> | undefined
  return {
    async update(data) {
      if (stopping) throw new Error('Periodic CAN task has stopped')
      await emitWorkerEventWithReply('canApi', { op: 'updatePeriodicCan', handle, data })
    },
    stop() {
      stopping ??= emitWorkerEventWithReply('canApi', { op: 'stopPeriodicCan', handle }).catch(
        (error) => {
          stopping = undefined
          throw error
        }
      )
      return stopping
    }
  }
}
