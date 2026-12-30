import { EventEmitter, once } from 'events'
import { CanLOG } from '../../log'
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
import { waitForStart } from '../../startCancellation'
import { CanBase, type CanTxOptions } from '../base'
import ETAS from '../build/Release/etas.node'
import { boaFramework } from './runtime'

// BOA can also list other vendors' virtual and J2534 devices. Keep the full USB
// URI as the project handle so unplugging another adapter cannot change it.
const ES582_CHANNEL = /^ETAS:\/\/USB\/(ES582(?:\.[12])?):([^/]+)\/CAN:([12])$/i
const START_TIMEOUT_MS = 10000
const FD_LENGTHS = [12, 16, 20, 24, 32, 48, 64]

// These are the flags of etas.node, not the OCI message flags.
enum Flag {
  Extended = 1,
  Remote = 2,
  FD = 4,
  BRS = 8,
  Error = 16,
  ESI = 32,
  BusEvent = 64,
  QueueEvent = 128,
  BusOff = 256
}

const eventLabels: Partial<Record<number, string>> = {
  [Flag.Error]: 'bus error',
  [Flag.BusEvent]: 'bus event',
  [Flag.QueueEvent]: 'queue event',
  [Flag.BusOff]: 'bus off'
}

interface NativeFrame {
  id: number
  flags: number
  data: Buffer
  timestamp: number
}

const boa: {
  getVersion(framework: string): string
  enumerate(framework: string): Promise<string[]>
  open(
    uri: string,
    bitrate: number,
    dataBitrate: number,
    samplePoint: number,
    dataSamplePoint: number,
    silent: boolean,
    onFrames: (frames: NativeFrame[]) => void,
    onError: (message: string) => void,
    framework: string
  ): Promise<number>
  send(channel: number, id: number, flags: number, data: Buffer): void
  close(channel: number): void
} = ETAS

// Non-Windows builds provide the standard empty native module. Projects
// created on Windows can still reference a saved ETAS channel on these hosts.
function requireBoaSupport() {
  if (typeof boa.open !== 'function') throw new Error('ETAS ES582 requires Windows x64')
}

/** The native wrapper accepts thousandths of a bit and rounds to a whole percent for BOA. */
function samplePoint({ freq, timeSeg1, timeSeg2 }: CanBitrate): number {
  if (!Number.isInteger(freq) || freq <= 0 || freq > 0xffffffff) {
    throw new Error('Invalid CAN bitrate')
  }
  const point = Math.round((1000 * (1 + timeSeg1)) / (1 + timeSeg1 + timeSeg2))
  const percent = Math.round(point / 10)
  if (!(timeSeg1 > 0 && timeSeg2 > 0 && percent > 0 && percent < 100)) {
    throw new Error('Invalid CAN sample point')
  }
  return point
}

async function waitForBoa<T>(action: string, operation: Promise<T>, stop?: AbortSignal) {
  const deadline = new AbortController()
  const timer = setTimeout(
    () => deadline.abort(new Error(`BOA ${action} timed out after ${START_TIMEOUT_MS} ms`)),
    START_TIMEOUT_MS
  )
  try {
    return await waitForStart(
      operation,
      stop ? AbortSignal.any([stop, deadline.signal]) : deadline.signal
    )
  } finally {
    clearTimeout(timer)
  }
}

/** One ES582 CAN controller, addressed by its BOA URI rather than an enumeration index. */
export class ETAS_CAN extends CanBase {
  readonly event = new EventEmitter()
  readonly log: CanLOG
  readonly ready: Promise<void>
  private readonly stop = new AbortController()
  private channel?: number
  private startTime = getTsUs()
  private timestampOffset?: number
  private lastErrorTime = new Map<Flag, number>()

  constructor(readonly info: CanBaseInfo) {
    super()
    this.log = new CanLOG('ETAS', info.name, info.id, this.event)
    this.attachCanMessage(this.busloadCb)
    this.ready = this.open().catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error)
      const reason = new Error(`ETAS ${info.handle}: ${detail}`)
      this.shutdown(reason)
      throw reason
    })
    void this.ready.catch(() => undefined)
  }

  static override getLibVersion(): string {
    return boa.getVersion?.(boaFramework()) ?? 'Not supported'
  }

  static override async getValidDevices(): Promise<CanDevice[]> {
    requireBoaSupport()
    const uris = await waitForBoa('device search', boa.enumerate(boaFramework()))
    const devices: CanDevice[] = []
    for (const handle of new Set(uris)) {
      const match = ES582_CHANNEL.exec(handle)
      if (!match) continue
      const [, model, serialNumber, channel] = match
      devices.push({
        id: handle,
        handle,
        label: `${model} (${serialNumber}) CAN ${channel}`,
        serialNumber
      })
    }
    return devices
  }

  override get txConfirmation(): 'queued' {
    // OCI accepts a frame into the TX queue. Local self-reception is disabled.
    return 'queued'
  }

  private async open(): Promise<void> {
    requireBoaSupport()
    const { handle, bitrate, canfd, bitratefd, silent } = this.info
    if (typeof handle !== 'string' || !ES582_CHANNEL.test(handle)) {
      throw new Error('Invalid ES582 channel')
    }
    const fd = canfd ? bitratefd : undefined
    if (canfd && !fd) throw new Error('Missing CAN FD data bitrate')
    const opening = boa
      .open(
        handle,
        bitrate.freq,
        fd?.freq ?? 0,
        samplePoint(bitrate),
        fd ? samplePoint(fd) : 0,
        !!silent,
        (frames) => this.receive(frames),
        (message) => this.shutdown(new Error(message)),
        boaFramework()
      )
      .then((channel) => {
        // A stop or timeout during the native search can precede its result.
        if (this.stop.signal.aborted) boa.close(channel)
        else this.channel = channel
      })
    await waitForBoa('channel open', opening, this.stop.signal)
  }

  resetStartTs(): void {
    this.startTime = getTsUs()
    this.timestampOffset = undefined
    this.lastErrorTime.clear()
  }

  setOption(cmd: string, val: unknown) {
    return this._setOption(cmd, val)
  }

  getReadBaseId(id: number, type: CanMsgType): string {
    return `${id}-${type.idType}-${type.remote}-${type.canfd}-${type.canfd && type.brs}`
  }

  async readBase(id: number, type: CanMsgType, timeout: number) {
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), timeout)
    const signal = AbortSignal.any([this.stop.signal, deadline.signal])
    try {
      const [message] = await once(this.event, this.getReadBaseId(id, type), { signal })
      const frame: CanMessage = message
      return { data: frame.data, ts: frame.ts ?? 0 }
    } catch (error) {
      if (this.stop.signal.aborted) throw this.closedError(type)
      if (deadline.signal.aborted) throw new CanError(CAN_ERROR_ID.CAN_READ_TIMEOUT, type)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async writeBase(id: number, type: CanMsgType, data: Buffer, extra?: CanTxOptions) {
    if (this.stop.signal.aborted) throw this.closedError(type, data)
    if (this.info.silent) throw new CanError(CAN_ERROR_ID.CAN_DRIVER_SILENT, type, data)
    const extended = type.idType === CAN_ID_TYPE.EXTENDED
    if (
      (!extended && type.idType !== CAN_ID_TYPE.STANDARD) ||
      !Number.isInteger(id) ||
      id < 0 ||
      id > (extended ? 0x1fffffff : 0x7ff) ||
      data.length > (type.canfd ? 64 : 8) ||
      (type.canfd && (!this.info.canfd || type.remote)) ||
      (!type.canfd && type.brs)
    ) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, type, data)
    }

    if (this.channel === undefined) {
      try {
        await this.ready
      } catch {
        throw this.closedError(type, data)
      }
    }
    if (this.channel === undefined) throw this.closedError(type, data)

    const flags =
      (extended ? Flag.Extended : 0) |
      (type.remote ? Flag.Remote : 0) |
      (type.canfd ? Flag.FD : 0) |
      (type.brs ? Flag.BRS : 0)
    const length = data.length <= 8 ? data.length : FD_LENGTHS.find((n) => n >= data.length)!
    const payload = Buffer.alloc(length)
    if (!type.remote) payload.set(data)
    const ts = getTsUs() - this.startTime
    try {
      boa.send(this.channel, id, flags, payload)
    } catch (error) {
      throw new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, type, data, String(error))
    }
    this.publish({
      id,
      msgType: { ...type },
      dir: 'OUT',
      data: payload,
      ts,
      database: extra?.database ?? this.info.database,
      name: extra?.name
    })
    return ts
  }

  private receive(frames: NativeFrame[]) {
    for (const { id, flags, data, timestamp } of frames) {
      if (this.stop.signal.aborted) return
      // Keep the device's microsecond spacing, relative to the project start.
      this.timestampOffset ??= timestamp - (getTsUs() - this.startTime)
      const ts = timestamp - this.timestampOffset
      const event = eventLabels[flags]
      if (event) {
        if (ts - (this.lastErrorTime.get(flags) ?? -Infinity) >= 1_000_000) {
          this.lastErrorTime.set(flags, ts)
          this.log.error(ts, `ETAS ${event} 0x${id.toString(16)}`)
        }
        continue
      }
      const msgType: CanMsgType = {
        idType: flags & Flag.Extended ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
        remote: !!(flags & Flag.Remote),
        canfd: !!(flags & Flag.FD),
        brs: !!(flags & Flag.BRS)
      }
      if (flags & Flag.ESI) msgType.esi = true
      this.publish({ id, msgType, dir: 'IN', data, ts, database: this.info.database })
    }
  }

  private publish(message: CanMessage) {
    message.device = this.info.name
    if (message.msgType.remote) {
      // The binding uses buffer length for the requested RTR length.
      message.dlc = message.data.length
      message.data = Buffer.alloc(0)
    }
    this.log.canBase(message)
    this.event.emit(this.getReadBaseId(message.id, message.msgType), message)
  }

  private closedError(type: CanMsgType, data?: Buffer) {
    return new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, type, data, this.stop.signal.reason?.message)
  }

  close() {
    this.shutdown()
  }

  private shutdown(error?: Error) {
    if (this.stop.signal.aborted) return
    this.stop.abort(error ?? new Error('closed'))
    this._close()
    const channel = this.channel
    this.channel = undefined
    try {
      if (channel !== undefined) boa.close(channel)
    } finally {
      if (error) this.event.emit('close', error.message)
      this.log.close()
    }
  }
}
