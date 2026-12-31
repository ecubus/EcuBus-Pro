import { CAN_ID_TYPE, CanMessage, CanMsgType, getTsUs } from '../share/can'
import type { CanBase } from './base'

export class PeriodicStopError extends Error {
  constructor(id: number, cause?: unknown) {
    super(
      `Cannot confirm periodic CAN 0x${id.toString(16)} stopped. Close and reopen the CAN channel before restarting.`,
      { cause }
    )
  }
}

// A native stop consumes its handle even if the device did not confirm it.
// The block must survive idle scheduler disposal and switching to a JS hook.
const unconfirmed = new WeakMap<CanBase, Map<string, PeriodicStopError>>()

function arbitrationKey(frame: CanMessage) {
  return `${frame.msgType.idType}:${frame.id}`
}

export function getPeriodicStopError(base: CanBase, frame: CanMessage) {
  return unconfirmed.get(base)?.get(arbitrationKey(frame))
}

export function recordPeriodicStopError(base: CanBase, frame: CanMessage, cause?: unknown) {
  let errors = unconfirmed.get(base)
  if (!errors) {
    errors = new Map()
    unconfirmed.set(base, errors)
  }
  const key = arbitrationKey(frame)
  const previous = errors.get(key)
  if (previous) return previous
  const error = new PeriodicStopError(frame.id, cause)
  errors.set(key, error)
  base.log?.error(
    getTsUs() - (global.startTs || 0),
    cause === undefined ? error.message : `${error.message} ${String(cause)}`
  )
  return error
}

type NativePeriodApi = {
  start(
    frame: {
      id: number
      extendId: boolean
      remoteFrame: boolean
      brs: boolean
      canfd: boolean
      data: Buffer
    },
    periodSec: number
  ): string
  change(taskId: string, data: Buffer): void
  stop(taskId: string, stats?: { missed: number }): boolean | void
  delayUs(taskId: string): number
  notify(taskId: string, error: string | null, data?: Buffer, ts?: number): void
}

/** Optional native API populated by CreateTSFN on a single CAN channel. */
export class NativePeriodChannel {
  private readonly tasks = new Map<string, { frame: CanMessage; stopError?: PeriodicStopError }>()
  private readonly startTime = getTsUs()
  readonly api: Partial<NativePeriodApi> = {
    notify: (taskId, error, data, ts) => {
      const msg = this.tasks.get(taskId)?.frame
      if (!msg) return
      if (error) {
        this.base.log.error(
          getTsUs() - this.startTime,
          `Periodic CAN TX 0x${msg.id.toString(16)} failed: ${error}`
        )
      } else if (data && ts !== undefined && this.txTime) {
        this.emit(msg, data, this.txTime(ts))
      }
    }
  }

  constructor(
    private readonly base: CanBase,
    // Only for devices that return a timestamp directly instead of an echo.
    private readonly txTime?: (timestamp: number) => number,
    private readonly publish?: (frame: CanMessage) => void
  ) {}

  attach() {
    const { start, stop, change, delayUs } = this.api
    if (!start || !stop || !change || !delayUs) return
    this.base.startPeriodSend = (message, period) => {
      const { msgType } = message
      const blocked = getPeriodicStopError(this.base, message)
      if (blocked) throw blocked
      if (this.base.info.silent) throw new Error('CAN channel is in silent mode')
      if (msgType.canfd && !this.base.info.canfd) throw new Error('CAN FD is disabled')
      let id: string
      try {
        id = start(
          {
            id: message.id,
            extendId: msgType.idType === CAN_ID_TYPE.EXTENDED,
            remoteFrame: !!msgType.remote,
            brs: !!msgType.brs,
            canfd: !!msgType.canfd,
            data: message.data
          },
          period / 1000
        )
      } catch (cause) {
        // CANlib may have enabled a buffer before reporting a failed start.
        if (String(cause).includes('Cannot confirm Kvaser object buffer shutdown')) {
          throw recordPeriodicStopError(this.base, message, cause)
        }
        throw cause
      }
      this.tasks.set(id, { frame: { ...message, msgType: { ...msgType } } })
      return id
    }
    this.base.stopPeriodSend = (id) => {
      const task = this.tasks.get(id)
      if (!task) return true
      if (task.stopError) return false
      // Older bindings ignore the output object and only return the stop result.
      const stats = { missed: 0 }
      let stopped = false
      let cause: unknown
      try {
        stopped = stop(id, stats) !== false
      } catch (err) {
        cause = err
      }
      if (stopped) {
        this.tasks.delete(id)
      } else {
        // Retain the frame for physical echoes, never retry a consumed native handle.
        task.stopError = recordPeriodicStopError(this.base, task.frame, cause)
      }
      if (stats.missed > 0) {
        global.sysLog?.warn(
          `Periodic CAN 0x${task.frame.id.toString(16)} on ${this.base.info.name} skipped ${stats.missed} native ticks`
        )
      }
      return stopped
    }
    this.base.changePeriodData = (id, data) => {
      const task = this.tasks.get(id)
      if (task?.stopError) throw task.stopError
      if (task) {
        change(id, data)
        task.frame.data = data
      }
    }
    this.base.getPeriodDelayUs = delayUs
  }

  /** A physical echo carries the actual transmitted data, even after an update. */
  emitEcho(id: number, type: CanMsgType, data: Buffer, ts: number, dlc?: number) {
    let candidate: CanMessage | undefined
    for (const { frame: msg } of this.tasks.values()) {
      if (
        msg.id !== id ||
        msg.msgType.idType !== type.idType ||
        msg.msgType.canfd !== type.canfd ||
        msg.msgType.remote !== type.remote ||
        (type.canfd && msg.msgType.brs !== type.brs)
      )
        continue
      candidate = msg
      if (data.equals(msg.data)) break
    }
    if (!candidate) return false
    this.emit(candidate, data, ts, dlc, type)
    return true
  }

  private emit(msg: CanMessage, data: Buffer, ts: number, dlc?: number, type?: CanMsgType) {
    const frame: CanMessage = {
      device: this.base.info.name,
      dir: 'OUT',
      id: msg.id,
      data,
      dlc,
      ts,
      msgType: { ...msg.msgType, ...type, uuid: msg.msgType.uuid },
      database: msg.database,
      name: msg.name
    }
    if (this.publish) return this.publish(frame)
    this.base.log.canBase(frame)
    this.base.event.emit(this.base.getReadBaseId(frame.id, frame.msgType), frame)
  }
}
