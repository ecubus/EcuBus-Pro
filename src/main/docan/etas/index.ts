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
  etasMaxSjw,
  getTsUs
} from '../../share/can'
import { waitForStart } from '../../startCancellation'
import { CanBase, type CanTxOptions } from '../base'
import ETAS from '../build/Release/etas.node'
import { NativePeriodChannel } from '../nativePeriod'
import { boaFramework } from './runtime'

// BOA can also list other vendors' virtual and J2534 devices. Keep the full USB
// URI as the project handle so unplugging another adapter cannot change it.
const ES582_CHANNEL = /^ETAS:\/\/USB\/(ES582(?:\.[12])?):([^/]+)\/CAN:([12])$/i
// VirtualOCD can present loopback ports under USB or ETH. The simulation
// service uses a separate SIM subtree. Keep the full path as the identity.
function virtualLabel(handle: string) {
  const match = /^ETAS:\/\/([^/]+(?:\/[^/]+)*)\/CAN:([1-9]\d*)$/i.exec(handle)
  if (!match) return
  const [, device, channel] = match
  const root = device.split('/')[0]
  if (/^VIRTUAL:VXL$/i.test(root)) return // Vector XL has its own vendor entry.
  if (
    /^(?:SIM|SIMULATION|VNET|VIRTUAL)(?::|$)/i.test(root) ||
    /^(?:USB|ETH)\/[^/]+:VLoopBack$/i.test(device)
  ) {
    return `Virtual ${device} CAN ${channel}`
  }
  return undefined
}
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
  [Flag.BusEvent]: 'bus event',
  [Flag.QueueEvent]: 'queue event',
  [Flag.BusOff]: 'bus off'
}

// OCI_CANErrorFrameMessage.type is an ETAS error code, not a CAN ID.
const busErrors: Record<number, string> = {
  1: 'stuff',
  2: 'format',
  4: 'ACK',
  8: 'bit',
  0x10: 'CRC',
  0x20: 'expected recessive, read dominant',
  0x40: 'expected dominant, read recessive',
  0x80: 'overload'
}

interface NativeFrame {
  id: number
  flags: number
  data: Buffer
  timestamp: number
  errorFrameId?: number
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
    framework: string,
    sjw: number
  ): Promise<number>
  getTiming(channel: number): { requested: string; actual?: string; adapted: boolean } | undefined
  bindPeriods?(channel: number, api: NativePeriodChannel['api']): void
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

/** One ETAS CAN controller addressed by its BOA URI. */
export class ETAS_CAN extends CanBase {
  readonly event = new EventEmitter()
  readonly log: CanLOG
  readonly ready: Promise<void>
  private readonly stop = new AbortController()
  private channel?: number
  private startTime = getTsUs()
  private timestampOffset?: number
  private lastErrorTime = new Map<Flag | 'periodic', number>()
  private errors = new Map<number, { count: number; last: number }>()
  private actualTiming?: string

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
    const uris = new Set(await waitForBoa('device search', boa.enumerate(boaFramework())))
    const devices: CanDevice[] = []
    for (const handle of uris) {
      const match = ES582_CHANNEL.exec(handle)
      if (!match || virtualLabel(handle)) continue
      const [, model, serialNumber, channel] = match
      devices.push({
        id: handle,
        handle,
        label: `${model} (${serialNumber}) CAN ${channel}`,
        serialNumber
      })
    }
    for (const handle of uris) {
      const label = virtualLabel(handle)
      if (label) devices.push({ id: handle, handle, label })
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
    if (typeof handle !== 'string') throw new Error('Invalid ES582 channel')
    if (!virtualLabel(handle) && !ES582_CHANNEL.test(handle)) {
      throw new Error('Invalid ES582 channel')
    }
    const fd = canfd ? bitratefd : undefined
    if (canfd && !fd) throw new Error('Missing CAN FD data bitrate')
    const nominal = samplePoint(bitrate)
    const sjw = canfd ? 1 : (bitrate.sjw ?? 1)
    if (!Number.isInteger(sjw) || sjw < 1 || sjw > etasMaxSjw(Math.round(nominal / 10))) {
      throw new Error('Invalid ETAS CAN SJW for this sample point')
    }
    const opening = boa
      .open(
        handle,
        bitrate.freq,
        fd?.freq ?? 0,
        nominal,
        fd ? samplePoint(fd) : 0,
        !!silent,
        (frames) => {
          try {
            this.receive(frames)
          } catch (error) {
            this.shutdown(new Error(`ETAS receive failed: ${error}`))
          }
        },
        (message) => this.shutdown(new Error(message)),
        boaFramework(),
        sjw
      )
      .then((channel) => {
        // A stop or timeout during the native search can precede its result.
        if (this.stop.signal.aborted) return boa.close(channel)
        this.channel = channel
        if (!silent && boa.bindPeriods) {
          // Use the host submission time even when the JS thread processes
          // several confirmations together. RX has its own device clock.
          const periods = new NativePeriodChannel(
            this,
            (ts) => ts - this.startTime,
            (frame) => this.publishPeriodic(frame)
          )
          boa.bindPeriods(channel, periods.api)
          periods.attach()
        }
        const timing = boa.getTiming(channel)
        if (!timing) return
        this.actualTiming = timing.actual
        const report = `ETAS ${this.info.name} nominal timing requested ${timing.requested}, actual ${timing.actual ?? 'unavailable'}`
        if (timing.adapted || timing.actual !== timing.requested) {
          global.sysLog?.warn(`${report}${timing.adapted ? ' (OCI_WARN_PARAM_ADAPTED)' : ''}`)
        } else {
          global.sysLog?.info(report)
        }
      })
    await waitForBoa('channel open', opening, this.stop.signal)
  }

  resetStartTs(): void {
    this.startTime = getTsUs()
    this.timestampOffset = undefined
    this.lastErrorTime.clear()
    this.errors.clear()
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
      database: extra?.database,
      name: extra?.name
    })
    return ts
  }

  private receive(frames: NativeFrame[]) {
    for (const { id, flags, data, timestamp, errorFrameId } of frames) {
      if (this.stop.signal.aborted) return
      // Keep the device's microsecond spacing, relative to the project start.
      this.timestampOffset ??= timestamp - (getTsUs() - this.startTime)
      const ts = timestamp - this.timestampOffset
      if (flags === Flag.Error) {
        // Count every report. Rate-limit each error type separately so a
        // burst of CRC errors cannot hide a simultaneous ACK error.
        const stat = this.errors.get(id) ?? { count: 0, last: -Infinity }
        stat.count++
        this.errors.set(id, stat)
        if (ts - stat.last >= 1_000_000) {
          stat.last = ts
          const frameId = errorFrameId === undefined ? '' : ` ID=0x${errorFrameId.toString(16)}`
          this.log.error(
            ts,
            `ETAS bus error 0x${id.toString(16)} (${busErrors[id] ?? 'unknown'}) ${this.info.name}${frameId} count=${stat.count} actual=${this.actualTiming ?? 'unavailable'}`
          )
        }
        continue
      }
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
      this.publish({ id, msgType, dir: 'IN', data, ts })
    }
  }

  private publishPeriodic(frame: CanMessage) {
    // A queued confirmation can predate resetStartTs() at measurement start.
    const ts = frame.ts!
    if (this.stop.signal.aborted || ts < 0) return
    try {
      this.publish(frame)
    } catch (error) {
      // Keep listener errors inside the callback, as on the JS scheduler.
      if (ts - (this.lastErrorTime.get('periodic') ?? -Infinity) >= 1_000_000) {
        this.lastErrorTime.set('periodic', ts)
        this.log.error(ts, `ETAS periodic CAN 0x${frame.id.toString(16)}: ${error}`)
      }
    }
  }

  private publish(message: CanMessage) {
    message.device = this.info.name
    message.database ??= this.info.database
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
      if (this.errors.size) {
        const counts = [...this.errors].map(
          ([code, stat]) => `${busErrors[code] ?? '0x' + code.toString(16)}=${stat.count}`
        )
        const { sentCnt, recvCnt } = this.getBusLoading(0)
        global.sysLog?.warn(
          `ETAS ${this.info.name} RX=${recvCnt} TX queued=${sentCnt} ${counts.join(' ')}`
        )
      }
      if (channel !== undefined) boa.close(channel)
    } finally {
      if (error) this.event.emit('close', error.message)
      this.log.close()
    }
  }
}
