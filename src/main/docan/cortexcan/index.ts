import { EventEmitter } from 'events'
import {
  CAN_ERROR_ID,
  CAN_ID_TYPE,
  CORTEXCAN_NAME,
  CanBaseInfo,
  CanDevice,
  CanError,
  CanMessage,
  CanMsgType,
  getTsUs
} from '../../share/can'
import { CanLOG } from '../../log'
import { CanBase, type CanTxOptions } from '../base'
import {
  acquireCortexCanDevice,
  listCortexCanDevices,
  CortexCanDevice,
  CortexCanNativeError,
  type CortexCanEvent,
  type CortexCanStatus
} from './native'
import { cortexcanTiming } from './timing'

export { CORTEXCAN_CLOCK_MHZ, cortexcanBitrateToTiming, cortexcanTiming } from './timing'

const CORTEXCAN_MAX_CHANNELS = 2
const TX_TIMEOUT_MS = 3000
const FD_WIRE_LENGTHS = [12, 16, 20, 24, 32, 48, 64]

interface PendingTx {
  resolve: (ts: number) => void
  reject: (reason: CanError) => void
  msgType: CanMsgType
  data: Buffer
  extra?: CanTxOptions
  timer: NodeJS.Timeout
}

function padCanFdData(data: Buffer): Buffer {
  if (data.length <= 8) return Buffer.from(data)
  const wireLength = FD_WIRE_LENGTHS.find((len) => data.length <= len) ?? 64
  if (wireLength === data.length) return Buffer.from(data)
  return Buffer.concat([data, Buffer.alloc(wireLength - data.length)])
}

function serialFromDevicePath(path: string): string {
  const parts = path.split('#')
  if (parts.length >= 3 && parts[2]) return parts[2]
  return path
}

/**
 * CortexCAN USB-CAN FD adapter using the in-process native addon (WinUSB).
 * One instance owns one channel; both channels of a board share one native
 * device handle and reader thread.
 */
export class CORTEXCAN_CAN extends CanBase {
  event: EventEmitter
  info: CanBaseInfo
  log: CanLOG
  /** Resolves once the channel has been started. */
  readonly ready: Promise<void>

  private readonly devicePath: string
  private readonly channel: number
  private device?: CortexCanDevice
  private releaseHandle?: () => void
  private acquired = false
  private started = false
  private closed = false
  private closeReason?: string
  private openTask?: Promise<void>
  private releasePromise?: Promise<void>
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
    this.log = new CanLOG(CORTEXCAN_NAME, info.name, info.id, this.event)

    const handleStr = String(info.handle ?? '')
    const sep = handleStr.lastIndexOf('|')
    if (sep <= 0 || sep >= handleStr.length - 1) {
      throw new Error(
        `Invalid ${CORTEXCAN_NAME} handle "${handleStr}", expected "<device-path>|<channel>"`
      )
    }
    this.devicePath = handleStr.slice(0, sep)
    this.channel = Number(handleStr.slice(sep + 1))
    if (
      !Number.isInteger(this.channel) ||
      this.channel < 0 ||
      this.channel >= CORTEXCAN_MAX_CHANNELS
    ) {
      throw new Error(`Invalid ${CORTEXCAN_NAME} channel "${handleStr.slice(sep + 1)}"`)
    }

    this.attachCanMessage(this.busloadCb)
    const lease = acquireCortexCanDevice(this.devicePath, (event) => this.onDeviceEvent(event))
    this.device = lease.device
    this.releaseHandle = lease.release
    this.acquired = true

    this.openTask = this.open()
    this.ready = this.openTask.catch((err: unknown) => {
      const text = err instanceof Error ? err.message : String(err)
      const message = `${CORTEXCAN_NAME} ${info.name} channel ${this.channel}: ${text}`
      this.fail(message)
      throw new Error(message)
    })
    void this.ready.catch(() => undefined)
  }

  static override getValidDevices(): Promise<CanDevice[]> {
    if (process.platform !== 'win32') return Promise.resolve([])
    try {
      const devices = listCortexCanDevices()
      const list: CanDevice[] = []
      for (const dev of devices) {
        for (let channel = 0; channel < CORTEXCAN_MAX_CHANNELS; channel++) {
          list.push({
            label: `${CORTEXCAN_NAME} Ch${channel}`,
            id: `CORTEXCAN_${serialFromDevicePath(dev.path)}_Ch${channel}`,
            handle: `${dev.path}|${channel}`,
            serialNumber: serialFromDevicePath(dev.path)
          })
        }
      }
      return Promise.resolve(list)
    } catch (err) {
      console.error(`${CORTEXCAN_NAME} list devices failed:`, err)
      return Promise.resolve([])
    }
  }

  static override getLibVersion(): string {
    return process.platform === 'win32'
      ? `${CORTEXCAN_NAME} native (WinUSB)`
      : 'only support windows'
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

  close(): void {
    this.fail('closed')
  }

  /** Reads current controller/statistics state from the adapter (diagnostics helper). */
  async getStatus(): Promise<CortexCanStatus> {
    if (!this.device) throw new CortexCanNativeError(-1, `${CORTEXCAN_NAME} device is closed`)
    return this.device.status(this.channel)
  }

  /** Installs one of the two hardware/software filters of this channel (diagnostics helper). */
  async setFilter(extended: boolean, id: number, mask: number): Promise<void> {
    if (!this.device) throw new CortexCanNativeError(-1, `${CORTEXCAN_NAME} device is closed`)
    return this.device.filter(this.channel, extended, id, mask)
  }

  readBase(
    id: number,
    msgType: CanMsgType,
    timeout: number
  ): Promise<{ data: Buffer; ts: number }> {
    return new Promise((resolve, reject) => {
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
      const readCb = (val: CanMessage | CanError) => {
        if (!this.rejectBaseMap.delete(cnt)) return
        cleanup()
        if (val instanceof CanError) {
          reject(val)
        } else {
          resolve({ data: val.data, ts: val.ts ?? 0 })
        }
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
    extra?: CanTxOptions
  ): Promise<number> {
    if (this.closed) {
      throw new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, data, this.closeReason)
    }
    if (this.info.silent) {
      throw new CanError(CAN_ERROR_ID.CAN_DRIVER_SILENT, msgType, data)
    }
    if (msgType.canfd && !this.info.canfd) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data, 'CAN FD is not enabled')
    }
    if (msgType.canfd && msgType.remote) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data, 'CAN FD has no remote frames')
    }
    if (!Buffer.isBuffer(data)) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data)
    }
    const maxId = msgType.idType === CAN_ID_TYPE.EXTENDED ? 0x1fffffff : 0x7ff
    if (!Number.isInteger(id) || id < 0 || id > maxId) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data, 'CAN ID out of range')
    }
    if (msgType.canfd ? data.length > 64 : data.length > 8) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data)
    }
    const payload = msgType.canfd ? padCanFdData(data) : Buffer.from(data)

    try {
      await this.ready
    } catch (err) {
      throw new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, payload, String(err))
    }
    const device = this.device
    if (this.closed || !device) {
      throw new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, payload, this.closeReason)
    }

    const cmdId = this.getReadBaseId(id, msgType)
    return new Promise<number>((resolve, reject) => {
      const item: PendingTx = {
        resolve,
        reject,
        msgType,
        data: payload,
        extra,
        timer: setTimeout(() => {
          if (this.takePendingTx(cmdId, item)) {
            reject(
              new CanError(CAN_ERROR_ID.CAN_BUS_BUSY, msgType, payload, 'no transmit confirmation')
            )
          }
        }, TX_TIMEOUT_MS)
      }
      const queue = this.pendingTx.get(cmdId)
      if (queue) queue.push(item)
      else this.pendingTx.set(cmdId, [item])

      let flags = 0
      if (msgType.idType === CAN_ID_TYPE.EXTENDED) flags |= 0x01
      if (msgType.remote) flags |= 0x02
      if (msgType.canfd) {
        flags |= 0x04
        if (msgType.brs) flags |= 0x08
      }

      device.send(this.channel, id, flags, payload).then(
        (deviceTs) => {
          if (!this.takePendingTx(cmdId, item)) return
          clearTimeout(item.timer)
          const ts = this.toRelativeTs(deviceTs)
          const message: CanMessage = {
            device: this.info.name,
            dir: 'OUT',
            id,
            data: payload,
            ts,
            msgType,
            database: extra?.database,
            name: extra?.name
          }
          this.log.canBase(message)
          this.event.emit(cmdId, message)
          item.resolve(ts)
        },
        (err: unknown) => {
          if (!this.takePendingTx(cmdId, item)) return
          clearTimeout(item.timer)
          item.reject(this.mapNativeError(err, msgType, payload, 'send'))
        }
      )
    })
  }

  private async open(): Promise<void> {
    if (process.platform !== 'win32') {
      throw new Error(`${CORTEXCAN_NAME} is only available on Windows x64`)
    }
    if (!this.device) throw new Error(`${CORTEXCAN_NAME} device is not open`)
    const timing = cortexcanTiming(this.info)
    const flags = (this.info.silent ? 0x0001 : 0) | (this.info.canfd ? 0x0002 : 0)
    await this.device.start(this.channel, flags, timing)
    if (this.closed) {
      try {
        await this.device.stop(this.channel)
      } catch {
        // Channel may already be stopped or the device unplugged.
      }
      throw new Error(this.closeReason || 'closed')
    }
    this.started = true
  }

  private releaseDevice(): Promise<void> {
    if (!this.acquired) return Promise.resolve()
    if (!this.releasePromise) {
      this.releasePromise = (async () => {
        try {
          await this.openTask
        } catch {
          // Open failed; the start request may not have reached the adapter.
        }
        if (this.started && this.device) {
          try {
            await this.device.stop(this.channel)
          } catch {
            // Channel may already be stopped or the device unplugged.
          }
        }
        this.started = false
        try {
          this.releaseHandle?.()
        } catch {
          // Native handle may already be closed.
        }
        this.releaseHandle = undefined
        this.device = undefined
        this.acquired = false
      })()
    }
    return this.releasePromise
  }

  private onDeviceEvent(ev: CortexCanEvent): void {
    if (this.closed) return
    if (ev.kind === 'DISCONNECT') {
      this.fail(`${CORTEXCAN_NAME} device disconnected`)
      return
    }
    // Host-side queue overflow is device-wide, not tied to one channel.
    if (ev.kind === 'ERROR' && ev.arg === 103) {
      this.onDeviceError(ev)
      return
    }
    if (!('channel' in ev) || ev.channel !== this.channel) return
    if (ev.kind === 'RX') {
      this.onRxFrame(ev)
    } else if (ev.kind === 'STATUS') {
      this.onStatus(ev)
    } else if (ev.kind === 'ERROR') {
      this.onDeviceError(ev)
    }
  }

  private onRxFrame(ev: Extract<CortexCanEvent, { kind: 'RX' }>): void {
    const msgType: CanMsgType = {
      idType: ev.flags & 0x01 ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
      brs: (ev.flags & 0x08) !== 0,
      canfd: (ev.flags & 0x04) !== 0,
      remote: (ev.flags & 0x02) !== 0
    }
    const cmdId = this.getReadBaseId(ev.id, msgType)
    const message: CanMessage = {
      device: this.info.name,
      dir: 'IN',
      id: ev.id,
      data: ev.data,
      ts: this.toRelativeTs(ev.timestamp),
      msgType,
      database: this.info.database
    }
    this.log.canBase(message)
    this.event.emit(cmdId, message)
  }

  private onStatus(ev: Extract<CortexCanEvent, { kind: 'STATUS' }>): void {
    const flags: string[] = []
    if (ev.state & 0x80) flags.push('BUS_OFF')
    else if (ev.state & 0x20) flags.push('ERROR_PASSIVE')
    else if (ev.state & 0x40) flags.push('ERROR_WARNING')
    if (flags.length === 0 && ev.txErr === 0 && ev.rxErr === 0) return
    if (ev.txErr || ev.rxErr) flags.push(`TX_ERR_CNT:${ev.txErr} RX_ERR_CNT:${ev.rxErr}`)
    if (ev.lec) flags.push(`LEC:${ev.lec}`)
    this.log.error(getTsUs() - this.startTime, `bus status, ${flags.join(' ')}`)
  }

  private onDeviceError(ev: Extract<CortexCanEvent, { kind: 'ERROR' }>): void {
    this.errorFrames++
    const now = Date.now()
    if (now - this.lastErrorLog < 1000) return
    this.lastErrorLog = now
    const text = ev.message ?? `arg=${ev.arg} seq=${ev.seq}`
    this.log.error(getTsUs() - this.startTime, `bus error, ${text} (${this.errorFrames} events)`)
    this.errorFrames = 0
  }

  private toRelativeTs(deviceTs: number): number {
    const elapsed = getTsUs() - this.startTime
    if (!Number.isFinite(deviceTs)) return elapsed
    if (this.tsOffset === undefined) {
      this.tsOffset = deviceTs - elapsed
    }
    return deviceTs - this.tsOffset
  }

  private mapNativeError(
    err: unknown,
    msgType: CanMsgType,
    data: Buffer,
    context: string
  ): CanError {
    const detail = err instanceof Error ? err.message : String(err)
    if (err instanceof CortexCanNativeError) {
      if (err.code === -1 || err.code === -100) {
        return new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, data, `${context}: ${detail}`)
      }
      if (err.code === -101) {
        return new CanError(CAN_ERROR_ID.CAN_BUS_BUSY, msgType, data, `${context}: ${detail}`)
      }
      return new CanError(
        CAN_ERROR_ID.CAN_INTERNAL_ERROR,
        msgType,
        data,
        `${context}: ${detail} (code ${err.code})`
      )
    }
    return new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, data, `${context}: ${detail}`)
  }

  private takePendingTx(cmdId: string, item: PendingTx): boolean {
    const queue = this.pendingTx.get(cmdId)
    const index = queue ? queue.indexOf(item) : -1
    if (!queue || index < 0) return false
    queue.splice(index, 1)
    if (queue.length === 0) this.pendingTx.delete(cmdId)
    return true
  }

  private fail(message: string): void {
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
        item.reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, item.msgType, item.data, message))
      }
    }
    this.pendingTx.clear()
    if (message !== 'closed') this.event.emit('close', message)
    this.log.close()
    this._close()
    void this.releaseDevice()
  }
}
