import { EventEmitter } from 'events'
import {
  API_VERSION,
  CansubError,
  getErrorTypeName,
  openChannel
} from '@csselectronics/node-client'
import type {
  Bittiming,
  CanFrame,
  CansubChannel,
  OpenChannelOptions
} from '@csselectronics/node-client'
import {
  CAN_ERROR_ID,
  CAN_ID_TYPE,
  CanBaseInfo,
  CanBitrate,
  CanDevice,
  CanError,
  CanMessage,
  CanMsgType,
  getTsUs
} from '../../share/can'
import { CanLOG } from '../../log'
import { CanBase } from '../base'

const TX_ACK_TIMEOUT_MS = 1000
/** A channel closed a moment ago reports its old state for up to a few seconds. */
const CHANNEL_FREE_WAIT_MS = 3000
const ERROR_LOG_INTERVAL_MS = 1000
const CANFD_LENGTHS = [12, 16, 20, 24, 32, 48, 64]

interface PendingTx {
  resolve: (ts: number) => void
  reject: (reason: CanError) => void
  msgType: CanMsgType
  extra?: { database?: string; name?: string }
  timer: NodeJS.Timeout
}

/**
 * CSS Electronics CANsub (CANsub.2 / CANsub.4) over USB or Ethernet, via `@csselectronics/node-client`.
 * One instance opens one channel: `cansubHost` is the device, `handle` is the channel number (1-4).
 * Timestamps come from the device.
 */
export class CANSUB_CAN extends CanBase {
  event: EventEmitter
  info: CanBaseInfo
  log: CanLOG
  /** Resolves once the channel is open. */
  readonly ready: Promise<void>

  private channel?: CansubChannel
  private closed = false
  private closeReason?: string
  private startTime = getTsUs()
  private tsOffset: number | undefined
  private cnt = 0
  private readAbort = new AbortController()
  private rejectBaseMap = new Map<
    number,
    { reject: (reason: CanError) => void; msgType: CanMsgType }
  >()
  private pendingTx = new Map<string, PendingTx[]>()
  private errorFrames = 0
  private lastErrorLog = 0

  constructor(info: CanBaseInfo) {
    super()
    this.info = info
    this.event = new EventEmitter()
    this.log = new CanLOG('CANSUB', info.name, info.id, this.event)
    this.attachCanMessage(this.busloadCb)
    this.ready = this.open().catch((err: unknown) => {
      const text = err instanceof Error ? err.message : String(err)
      const message = `CANsub ${info.cansubHost?.trim() ?? ''} CAN${info.handle}: ${text}`
      this.fail(message)
      throw new Error(message)
    })
    void this.ready.catch(() => undefined)
  }

  static override getValidDevices(): CanDevice[] {
    return [1, 2, 3, 4].map((ch) => ({
      handle: ch,
      id: `CANsub_CAN${ch}`,
      label: `CAN${ch}`,
      busy: false
    }))
  }

  static override getLibVersion(): string {
    return `API ${API_VERSION}`
  }

  resetStartTs(): void {
    this.startTime = getTsUs()
    this.tsOffset = undefined
  }

  setOption(cmd: string, val: any): any {
    return this._setOption(cmd, val)
  }

  getReadBaseId(id: number, msgType: CanMsgType): string {
    return `${id}-${msgType.canfd ? msgType.brs : false}-${msgType.remote}-${msgType.canfd}-${msgType.idType}`
  }

  close() {
    this.fail('closed')
  }

  readBase(id: number, msgType: CanMsgType, timeout: number) {
    return new Promise<{ data: Buffer; ts: number }>((resolve, reject) => {
      if (this.closed) {
        reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, undefined, this.closeReason))
        return
      }
      const cmdId = this.getReadBaseId(id, msgType)
      const cnt = this.cnt++
      const cleanup = () => {
        clearTimeout(timer)
        this.event.off(cmdId, readCb)
        this.readAbort.signal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (!this.rejectBaseMap.delete(cnt)) return
        cleanup()
        reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, undefined, this.closeReason))
      }
      const readCb = (val: CanMessage) => {
        if (!this.rejectBaseMap.delete(cnt)) return
        cleanup()
        resolve({ data: val.data, ts: val.ts ?? 0 })
      }
      const timer = setTimeout(() => {
        if (!this.rejectBaseMap.delete(cnt)) return
        cleanup()
        reject(new CanError(CAN_ERROR_ID.CAN_READ_TIMEOUT, msgType))
      }, timeout)
      this.rejectBaseMap.set(cnt, { reject, msgType })
      this.readAbort.signal.addEventListener('abort', onAbort, { once: true })
      this.event.once(cmdId, readCb)
    })
  }

  async writeBase(
    id: number,
    msgType: CanMsgType,
    data: Buffer,
    extra?: { database?: string; name?: string }
  ): Promise<number> {
    if (this.closed) {
      throw new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, data, this.closeReason)
    }
    if (msgType.canfd && !this.info.canfd) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data, 'CAN FD is not enabled')
    }
    if (msgType.canfd && msgType.remote) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data, 'CAN FD has no remote frames')
    }
    if (data.length > (msgType.canfd ? 64 : 8)) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data)
    }
    const payload = msgType.canfd ? padCanFdData(data) : data
    try {
      await this.ready
    } catch (err) {
      throw new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, payload, String(err))
    }
    const channel = this.channel
    if (this.closed || !channel?.isOpen) {
      throw new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, payload, this.closeReason)
    }
    const cmdId = this.getReadBaseId(id, msgType)
    return new Promise<number>((resolve, reject) => {
      // The device echoes each transmitted frame (txConfirm) with its bus timestamp.
      const item: PendingTx = {
        resolve,
        reject,
        msgType,
        extra,
        timer: setTimeout(() => {
          if (this.takePendingTx(cmdId, item)) {
            reject(
              new CanError(CAN_ERROR_ID.CAN_BUS_BUSY, msgType, payload, 'no transmit acknowledge')
            )
          }
        }, TX_ACK_TIMEOUT_MS)
      }
      const queue = this.pendingTx.get(cmdId)
      if (queue) queue.push(item)
      else this.pendingTx.set(cmdId, [item])
      try {
        channel.send({
          arbitration_id: id,
          is_extended: msgType.idType === CAN_ID_TYPE.EXTENDED,
          is_fd: msgType.canfd,
          is_brs: msgType.canfd && msgType.brs,
          is_rtr: msgType.remote,
          data: payload
        })
      } catch (err) {
        this.takePendingTx(cmdId, item)
        clearTimeout(item.timer)
        reject(new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, payload, String(err)))
      }
    })
  }

  private async open(): Promise<void> {
    const host = this.info.cansubHost?.trim()
    if (!host) throw new Error('no CANsub address set (hostname or IP)')
    const options: OpenChannelOptions = {
      host,
      channel: Number(this.info.handle),
      timing: {
        timing: toTiming(this.info.bitrate),
        timingData:
          this.info.canfd && this.info.bitratefd ? toTiming(this.info.bitratefd) : undefined
      },
      errorFrames: true,
      txConfirm: true,
      // Keep the device clock (PTP may set it); timestamps are used relative to the first frame.
      syncTime: false
    }
    const deadline = Date.now() + CHANNEL_FREE_WAIT_MS
    let channel: CansubChannel
    for (;;) {
      try {
        channel = await openChannel(options)
        break
      } catch (err) {
        const busy = err instanceof CansubError && err.code === 'CHANNEL_BUSY'
        if (!busy || this.closed || Date.now() >= deadline) throw err
        await sleep(500)
      }
    }
    if (this.closed) {
      await channel.close()
      throw new Error(this.closeReason || 'closed')
    }
    this.channel = channel
    channel.on('frames', (frames) => {
      for (const frame of frames) {
        if (this.closed) break
        this.onFrame(frame)
      }
    })
    channel.on('error', (err) => this.fail(err.message))
    channel.on('close', ({ byClient }) => {
      if (!byClient) this.fail('connection closed by the device')
    })
  }

  private onFrame(frame: CanFrame) {
    const us = Math.round(frame.epoch * 1e6)
    if (this.tsOffset === undefined) {
      this.tsOffset = us - (getTsUs() - this.startTime)
    }
    const ts = us - this.tsOffset
    if (frame.is_error) {
      this.logBusError(ts, getErrorTypeName(frame.arbitration_id))
      return
    }
    const msgType: CanMsgType = {
      idType: frame.ide ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
      canfd: frame.is_fd,
      brs: frame.is_brs,
      remote: frame.is_rtr
    }
    const cmdId = this.getReadBaseId(frame.arbitration_id, msgType)
    const data = frame.is_rtr ? Buffer.alloc(frame.len) : Buffer.from(frame.data)
    const message: CanMessage = {
      device: this.info.name,
      dir: frame.is_tx ? 'OUT' : 'IN',
      id: frame.arbitration_id,
      data,
      ts,
      msgType,
      database: this.info.database
    }
    let tx: PendingTx | undefined
    if (frame.is_tx) {
      tx = this.pendingTx.get(cmdId)?.[0]
      if (tx) this.takePendingTx(cmdId, tx)
      message.database = tx?.extra?.database
      message.name = tx?.extra?.name
    }
    this.log.canBase(message)
    this.event.emit(cmdId, message)
    if (tx) {
      clearTimeout(tx.timer)
      tx.resolve(ts)
    }
  }

  /** Error frames can arrive by the thousand (e.g. no ACK): log at most one line per second. */
  private logBusError(ts: number, type: string) {
    this.errorFrames++
    const now = Date.now()
    if (now - this.lastErrorLog < ERROR_LOG_INTERVAL_MS) return
    this.log.error(ts, `bus error, ${type} (${this.errorFrames} error frames)`)
    this.errorFrames = 0
    this.lastErrorLog = now
  }

  private takePendingTx(cmdId: string, item: PendingTx): boolean {
    const queue = this.pendingTx.get(cmdId)
    const index = queue ? queue.indexOf(item) : -1
    if (!queue || index < 0) return false
    queue.splice(index, 1)
    if (queue.length === 0) this.pendingTx.delete(cmdId)
    return true
  }

  private fail(message: string) {
    if (this.closed) return
    this.closed = true
    this.closeReason = message
    this.readAbort.abort()
    for (const value of this.rejectBaseMap.values()) {
      value.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, value.msgType, undefined, message))
    }
    this.rejectBaseMap.clear()
    for (const queue of this.pendingTx.values()) {
      for (const item of queue) {
        clearTimeout(item.timer)
        item.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, item.msgType, undefined, message))
      }
    }
    this.pendingTx.clear()
    this.channel?.close().catch(() => undefined)
    if (message !== 'closed') this.event.emit('close', message)
    this.log.close()
    this._close()
  }
}

/** EcuBus timing (tseg1 includes the propagation segment) maps 1:1 to the CANsub's 80 MHz timing. */
export function toTiming(bitrate: CanBitrate): Bittiming {
  return {
    brp: bitrate.preScaler,
    seg1: bitrate.timeSeg1,
    seg2: bitrate.timeSeg2,
    sjw: bitrate.sjw
  }
}

function padCanFdData(data: Buffer): Buffer {
  if (data.length <= 8) return data
  const length = CANFD_LENGTHS.find((len) => data.length <= len) ?? 64
  return length === data.length ? data : Buffer.concat([data, Buffer.alloc(length - data.length)])
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}
