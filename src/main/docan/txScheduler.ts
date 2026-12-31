import { CAN_ERROR_ID, CAN_ID_TYPE, CanError, getTsUs } from '../share/can'
import type { CanBaseInfo, CanMessage, CanMsgType } from '../share/can'
import type { CanBase, CanTxOptions } from './base'
import timers from './build/Release/can_timer.node'
import { getPeriodicStopError, PeriodicStopError, recordPeriodicStopError } from './nativePeriod'

type Alarm = { arm(delayUs: number): void; close(): void }

export interface PeriodicCanTask {
  update(data: Buffer): void
  stop(): void
}

type Period = {
  frame: CanMessage
  periodUs: number
  nativeId?: string
  stopError?: PeriodicStopError
  due: number
  busy: boolean
  hookUntil?: number
  logAfter: number
}

type Pending = {
  id: number
  type: CanMsgType
  data: Buffer
  extra?: CanTxOptions
  resolve(ts: number): void
  reject(error: unknown): void
  deferLimit?: number
}

const channels = new WeakMap<CanBase, CanTxScheduler>()
const closedChannels = new WeakSet<CanBase>()
const fdLengths = [12, 16, 20, 24, 32, 48, 64]

function wireLength(length: number) {
  return length <= 8 ? length : (fdLengths.find((len) => len >= length) ?? length)
}

function payload(data: Buffer, fd: boolean) {
  if (!Buffer.isBuffer(data) || data.length > (fd ? 64 : 8)) {
    throw new RangeError('Invalid periodic CAN payload length')
  }
  if (data.length <= 8) return Buffer.from(data)
  return Buffer.concat([data], wireLength(data.length))
}

// Estimate a single frame's occupancy, including intermission and an allowance
// for stuffing. Arbitration and data phases may use different bit rates.
export function frameTimeUs(info: CanBaseInfo, type: CanMsgType, length: number) {
  const nominal = info.bitrate?.freq || 500000
  const dataRate = type.canfd && type.brs ? info.bitratefd?.freq || nominal : nominal
  const extended = type.idType === CAN_ID_TYPE.EXTENDED
  const header = 19 + (extended ? 20 : 0) + (type.canfd ? 2 : 0)
  const payloadBits = type.remote ? 0 : 8 * length
  const crc = type.canfd ? (length > 16 ? 32 : 27) : 15
  return Math.ceil(1e6 * ((13 + header * 1.15) / nominal + (payloadBits * 1.15 + crc) / dataRate))
}

/**
 * One coordinator per open channel. Native adapters send periodic frames on
 * their TX thread. JS-only transports wake on a native one-shot alarm, shared
 * with the ISO-TP guard. Neither path schedules one JS interval per message.
 */
class CanTxScheduler {
  private periods = new Set<Period>()
  private normal: Pending[] = []
  private diagnostics: Pending[] = []
  private alarm?: Alarm
  private armedFor = Infinity
  private deadline = Infinity
  private nextTick = Infinity
  private hookUntil = 0
  private queuedUntil = 0
  private closed = false
  private pumping = false
  private inFlight?: Pending
  private preferDiagnostic = false

  constructor(private readonly base: CanBase) {}

  start(frame: CanMessage, periodUs: number): PeriodicCanTask {
    const base = this.base
    // A TxPending hook can modify or suppress every frame. Preserve that
    // contract by using the JS transport when such a hook is installed.
    const task: Period = {
      frame,
      periodUs,
      due: getTsUs() + periodUs,
      busy: false,
      logAfter: 0
    }
    this.periods.add(task)
    try {
      this.startNative(task)
      this.deadline = 0
      this.pump()
    } catch (err) {
      this.remove(task)
      throw task.stopError ?? err
    }
    return {
      update: (data) => {
        if (task.stopError) throw task.stopError
        if (!this.periods.has(task)) throw new Error('Periodic CAN task has stopped')
        const bytes = payload(data, frame.msgType.canfd)
        if (task.nativeId !== undefined) base.changePeriodData!(task.nativeId, bytes)
        task.frame.data = bytes
      },
      stop: () => {
        this.remove(task)
        if (task.stopError) throw task.stopError
      }
    }
  }

  private stopNative(task: Period) {
    if (task.nativeId === undefined) return
    const id = task.nativeId
    task.nativeId = undefined
    try {
      if (this.base.stopPeriodSend!(id) !== false) return
    } catch (err) {
      task.stopError = recordPeriodicStopError(this.base, task.frame, err)
      return
    }
    task.stopError = recordPeriodicStopError(this.base, task.frame)
  }

  private startNative(task: Period) {
    const base = this.base
    if (
      base.startPeriodSend &&
      base.stopPeriodSend &&
      base.changePeriodData &&
      !base.txPendingNode
    ) {
      task.nativeId = base.startPeriodSend(task.frame, task.periodUs / 1000)
      task.due = getTsUs() + (base.getPeriodDelayUs?.(task.nativeId) ?? task.periodUs)
    }
  }

  // Hooks can also be registered during Init or by a different node.
  // Switch existing tasks too, keeping their live handles.
  refreshHook() {
    for (const task of this.periods) {
      if (this.base.txPendingNode && task.nativeId !== undefined) {
        const delay = this.base.getPeriodDelayUs?.(task.nativeId)
        if (delay !== undefined && Number.isFinite(delay)) task.due = getTsUs() + delay
        this.stopNative(task)
        if (task.stopError) this.periods.delete(task)
      } else if (!this.base.txPendingNode && task.nativeId === undefined) {
        try {
          this.startNative(task)
        } catch (err) {
          // A failed enable may leave the board transmitting. Never fall back to JS then.
          if (err instanceof PeriodicStopError) {
            task.stopError = err
            this.periods.delete(task)
          } else {
            this.base.log?.error(getTsUs() - (global.startTs || 0), String(err))
          }
        }
      }
    }
    this.deadline = 0
    this.pump()
  }

  private remove(task: Period) {
    if (!this.periods.delete(task)) return
    this.stopNative(task)
    this.deadline = 0
    if (!this.closed) this.pump()
  }

  close() {
    this.closed = true
    this.alarm?.close()
    this.alarm = undefined
    for (const task of this.periods) this.remove(task)
    if (this.inFlight) {
      this.inFlight.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, this.inFlight.type))
      this.inFlight = undefined
    }
    for (const item of [...this.normal, ...this.diagnostics]) {
      item.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, item.type))
    }
    this.normal.length = this.diagnostics.length = 0
    channels.delete(this.base)
  }

  write(id: number, type: CanMsgType, data: Buffer, extra?: CanTxOptions) {
    if (extra?.kind === 'flowControl') {
      // Flow control bypasses the data queues but still consumes a wire slot.
      this.accountFrame(type, getTsUs(), data.length)
      return this.base.writeBase(id, type, data, extra)
    }
    return new Promise<number>((resolve, reject) => {
      const signal = extra?.signal
      const item: Pending = { id, type, data, extra, resolve, reject }
      if (signal) {
        this.diagnostics.push(item)
        const cancel = () => {
          const index = this.diagnostics.indexOf(item)
          if (index >= 0) this.diagnostics.splice(index, 1)
          if (this.inFlight === item) this.inFlight = undefined
          reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, type))
          this.pump()
        }
        if (signal.aborted) return cancel()
        signal.addEventListener('abort', cancel, { once: true })
        item.resolve = (ts) => {
          signal.removeEventListener('abort', cancel)
          resolve(ts)
        }
        item.reject = (err) => {
          signal.removeEventListener('abort', cancel)
          reject(err)
        }
      } else {
        this.normal.push(item)
      }
      this.pump()
    })
  }

  private slotUs(type: CanMsgType, length: number) {
    const bytes = type.canfd ? wireLength(length) : length
    return Math.max(
      frameTimeUs(this.base.info, type, bytes),
      this.base.transportTimeUs?.(type, bytes) ?? 0
    )
  }

  private accountFrame(type: CanMsgType, at: number, length: number) {
    // Even with TX acknowledgements a due periodic frame can still occupy
    // the bus when the next periodic deadline is only a few bits away.
    this.queuedUntil = Math.max(this.queuedUntil, at) + this.slotUs(type, length)
  }

  private async tick(task: Period) {
    // Coalesce ticks while a slow serial/network write is outstanding.
    if (task.busy) return
    task.busy = true
    try {
      const { id, msgType, database, name } = task.frame
      let data = task.frame.data
      if (this.base.txPendingNode) {
        const hook = this.base.txPendingNode
        task.hookUntil = getTsUs() + this.slotUs(msgType, data.length)
        const changed = await hook.callTxPending({ ...task.frame, device: this.base.info.name })
        if (!changed || !this.periods.has(task) || hook !== this.base.txPendingNode) return
        data = changed
      }
      this.accountFrame(msgType, getTsUs(), data.length)
      const sent = this.base.writeBase(id, msgType, data, {
        database,
        name,
        kind: 'periodic'
      })
      this.releaseHook(task)
      await sent
    } catch (err) {
      const now = getTsUs()
      if (!this.closed && now >= task.logAfter) {
        task.logAfter = now + 1000000
        this.base.log?.error(
          now - (global.startTs || 0),
          `Periodic CAN 0x${task.frame.id.toString(16)}: ${err}`
        )
      }
    } finally {
      this.releaseHook(task)
      task.busy = false
    }
  }

  private releaseHook(task: Period) {
    if (task.hookUntil === undefined) return
    task.hookUntil = undefined
    this.deadline = 0
    if (this.normal.length || this.diagnostics.length) this.pump()
  }

  private wake = () => {
    this.armedFor = Infinity
    this.pump()
  }

  // Download frames between two deadlines cost O(1) regardless of the number
  // of cyclic messages. Recompute the next deadline only when it is crossed
  // or a task starts, stops, or changes transport.
  private advancePeriods(now: number) {
    if (now < this.deadline) return
    const due = [...this.periods].filter((task) => task.due <= now)
    due.sort((a, b) => a.due - b.due)
    for (const task of due) {
      if (task.nativeId !== undefined && this.base.getPeriodDelayUs) {
        // A nonpositive delay means the native worker has not finished this tick.
        task.due = now + this.base.getPeriodDelayUs(task.nativeId)
      } else {
        task.due += (1 + Math.floor((now - task.due) / task.periodUs)) * task.periodUs
      }
      if (task.nativeId === undefined) {
        void this.tick(task)
      } else if (task.due > now && Number.isFinite(task.due)) {
        this.accountFrame(task.frame.msgType, task.due - task.periodUs, task.frame.data.length)
      }
    }
    this.deadline = this.nextTick = Infinity
    this.hookUntil = 0
    for (const task of this.periods) {
      this.deadline = Math.min(this.deadline, task.due)
      if (task.nativeId === undefined) this.nextTick = Math.min(this.nextTick, task.due)
      this.hookUntil = Math.max(this.hookUntil, task.hookUntil ?? 0)
    }
  }

  private sendWhenReady(now: number) {
    if (this.inFlight || (!this.normal.length && !this.diagnostics.length)) return Infinity
    const diagnostic = this.diagnostics.length && (this.preferDiagnostic || !this.normal.length)
    const queue = diagnostic ? this.diagnostics : this.normal
    const item = queue[0]
    if (item.extra?.deadlineUs !== undefined && now >= item.extra.deadlineUs) {
      queue.shift()
      item.reject(new CanError(CAN_ERROR_ID.CAN_WRITE_TIMEOUT, item.type, item.data))
      return this.normal.length || this.diagnostics.length ? now : Infinity
    }
    if (this.periods.size) {
      const wireUs = this.slotUs(item.type, item.data.length)
      const queued = this.base.txConfirmation === 'queued'
      const earliest = Math.max(now, this.queuedUntil)
      // An enqueue acknowledgement can arrive long before the wire is free.
      // Keep a short pipeline to absorb host wake latency. Never prefill past
      // the next deadline, even when the ECU permits BS=0 and STmin=0.
      const lead = Math.min(3 * wireUs, 1000)
      if (queued && earliest - now > lead) {
        return Math.min(
          this.deadline > now ? this.deadline : Infinity,
          earliest - Math.floor(lead / 2)
        )
      }

      if (now < this.hookUntil || earliest + wireUs > this.deadline) {
        // Recheck every adjacent deadline. A wake for one periodic message
        // is not permission to queue a CF ahead of the next one. If no gap
        // fits for four frame times, admit a single frame to avoid starvation.
        item.deferLimit ??= earliest + 4 * wireUs
        if (now < item.deferLimit) {
          const retry = this.deadline > now ? this.deadline : now + wireUs
          return Math.min(retry, this.hookUntil > now ? this.hookUntil : Infinity, item.deferLimit)
        }
      }
      if (queued) this.queuedUntil = earliest + wireUs
    }

    queue.shift()
    this.preferDiagnostic = !item.extra?.signal
    // Actual TX acknowledgements release the next frame directly. An adapter
    // reporting enqueue instead is additionally paced by the wire estimate.
    this.inFlight = item
    try {
      this.base.writeBase(item.id, item.type, item.data, item.extra).then(
        (ts) => this.finish(item, () => item.resolve(ts)),
        (err) => this.finish(item, () => item.reject(err))
      )
    } catch (err) {
      item.reject(err)
      this.inFlight = undefined
      if (this.normal.length || this.diagnostics.length) return now
    }
    return Infinity
  }

  private pump() {
    if (this.closed || this.pumping) return
    this.pumping = true
    try {
      const now = getTsUs()
      this.advancePeriods(now)
      const next = Math.min(this.nextTick, this.sendWhenReady(now))
      if (next < this.armedFor) {
        this.alarm ??= new timers.CanAlarm(this.wake) as Alarm
        this.armedFor = next
        this.alarm.arm(Math.max(0, next - getTsUs()))
      }
      if (!this.periods.size && !this.normal.length && !this.diagnostics.length && !this.inFlight) {
        this.close()
      }
    } finally {
      this.pumping = false
    }
  }

  private finish(item: Pending, complete: () => void) {
    complete()
    if (this.inFlight === item) {
      this.inFlight = undefined
      if (this.normal.length || this.diagnostics.length || !this.periods.size) this.pump()
    }
  }
}

export function startPeriodicCan(
  base: CanBase,
  message: CanMessage,
  periodUs: number
): PeriodicCanTask {
  const type = message.msgType
  if (closedChannels.has(base)) throw new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, type)
  if (!Number.isSafeInteger(periodUs) || periodUs < 1000 || periodUs > 2147483647000) {
    throw new RangeError('CAN periodUs must be an integer from 1000 to 2147483647000')
  }
  if (base.info.silent) throw new CanError(CAN_ERROR_ID.CAN_DRIVER_SILENT, type)
  if (
    ![CAN_ID_TYPE.STANDARD, CAN_ID_TYPE.EXTENDED].includes(type.idType) ||
    !Number.isInteger(message.id) ||
    message.id < 0 ||
    message.id > (type.idType === CAN_ID_TYPE.STANDARD ? 0x7ff : 0x1fffffff) ||
    (type.canfd && (!base.info.canfd || type.remote)) ||
    (!type.canfd && type.brs) ||
    (type.remote && base.info.vendor === 'renode')
  )
    throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, type)
  const blocked = getPeriodicStopError(base, message)
  if (blocked) throw blocked
  const frame = { ...message, msgType: { ...type }, data: payload(message.data, type.canfd) }
  let scheduler = channels.get(base)
  if (!scheduler) {
    scheduler = new CanTxScheduler(base)
    channels.set(base, scheduler)
  }
  return scheduler.start(frame, periodUs)
}

/** Keep ISO-TP cancellation active through the transport's last software queue. */
export function writeCanFrame(
  base: CanBase,
  id: number,
  type: CanMsgType,
  data: Buffer,
  extra?: CanTxOptions,
  signal?: AbortSignal
): Promise<number> {
  const options = signal ? { ...extra, signal } : extra
  if (closedChannels.has(base) || options?.signal?.aborted)
    return Promise.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, type))
  const scheduler = channels.get(base)
  try {
    if (scheduler) return scheduler.write(id, type, data, options)
    return base.writeBase(id, type, data, options)
  } catch (err) {
    return Promise.reject(err)
  }
}

export function closeCanScheduler(base: CanBase) {
  closedChannels.add(base)
  channels.get(base)?.close()
}

export function refreshCanTxHook(base: CanBase) {
  channels.get(base)?.refreshHook()
}
