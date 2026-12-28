/**
 * XCP-on-CAN transport binding.
 *
 * Implements {@link XcpTransport} on top of the existing CAN hardware layer
 * ({@link CanBase}). The raw XCP packet is carried directly in the CAN frame
 * data field: command messages use the TX identifier, responses and DAQ/EV/SERV
 * packets are received on the RX identifier via `base.event`.
 *
 * @module xcpCan
 * @category XCP
 */

import { CanBase } from '../docan/base'
import { writeCanFrame } from '../docan/txScheduler'
import { CAN_ERROR_ID, CAN_ID_TYPE, CanError, CanMsgType } from '../share/can'
import { isCtoResponse } from './xcpProtocol'
import { XcpTraceHook } from './xcpTrace'
import { XcpTransport } from './xcpMaster'
import { BoundedQueue, MAX_INDICATION_QUEUE } from './xcpEth'

const CANFD_LEGAL_LENGTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64]

/**
 * XCP-on-CAN addressing configuration.
 * @category XCP
 */
export interface XcpCanAddr {
  /** Optional connection name (for logging / identification). */
  name?: string
  /** CAN identifier the master sends commands (CMD/STIM) on. */
  canIdCmd: number
  /** CAN identifier the slave sends responses (RES/DAQ) on. */
  canIdResp: number
  /** Standard (11-bit) or extended (29-bit) identifiers. */
  extended?: boolean
  /** Use CAN-FD frames. */
  canfd?: boolean
  /** Use bit-rate switching (CAN-FD only). */
  brs?: boolean
  /** Pad every command frame to a fixed length. */
  padding?: boolean
  /** Padding byte value (default 0x00). */
  paddingValue?: number
  /**
   * Fixed frame length when {@link XcpCanAddr.padding} is enabled
   * (classic CAN default 8).
   */
  dlc?: number
}

function toMsgType(addr: XcpCanAddr): CanMsgType {
  return {
    idType: addr.extended ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
    brs: !!addr.brs,
    canfd: !!addr.canfd,
    remote: false
  }
}

function nextCanFdLength(minLen: number): number {
  for (const len of CANFD_LEGAL_LENGTHS) {
    if (len >= minLen) return len
  }
  throw new RangeError(`XCP CAN-FD frame length ${minLen} exceeds maximum 64 bytes`)
}

/**
 * XCP transport over a single CAN channel.
 * @category XCP
 */
export class XcpCanTransport implements XcpTransport {
  private readonly base: CanBase
  private readonly addr: XcpCanAddr
  private readonly msgType: CanMsgType
  private readonly extra: { name?: string }
  private readonly rxRecvId: string
  private readonly onRx: (val: { data: Buffer; ts: number } | CanError) => void
  private closed = false
  /** Command responses (RES/ERR) or bus errors that arrived ahead of the waiter. */
  private responses: (Buffer | CanError)[] = []
  /** DAQ, EVENT and SERV packets (or bus errors). */
  private indications = new BoundedQueue<Buffer | CanError>(MAX_INDICATION_QUEUE)
  private responseWaiters: Array<() => void> = []
  private indicationWaiters: Array<() => void> = []
  /** Serializes command requests so two requests cannot race. */
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    base: CanBase,
    addr: XcpCanAddr,
    private readonly trace?: XcpTraceHook
  ) {
    this.base = base
    this.addr = addr
    this.msgType = toMsgType(addr)
    this.extra = { name: addr.name }
    this.rxRecvId = base.getReadBaseId(addr.canIdResp, this.msgType)
    this.onRx = (val: { data: Buffer; ts: number } | CanError) => {
      if (this.closed) return
      if (val instanceof CanError) {
        this.responses.push(val)
        this.indications.push(val)
        this.wakeAll()
        return
      }
      const packet = Buffer.isBuffer(val.data) ? val.data : Buffer.from(val.data)
      this.trace?.rx(packet, val.ts)
      if (isCtoResponse(packet)) {
        this.responses.push(packet)
        this.wakeResponses()
      } else {
        this.indications.push(packet)
        this.wakeIndications()
      }
    }
    this.base.event.on(this.rxRecvId, this.onRx)
  }

  private frame(packet: Buffer): Buffer {
    if (this.addr.canfd) {
      if (packet.length > 64) {
        throw new RangeError(`XCP CAN-FD packet length ${packet.length} exceeds 64 bytes`)
      }
      const minLen = this.addr.padding ? Math.max(packet.length, this.addr.dlc ?? 8) : packet.length
      const target = nextCanFdLength(minLen)
      if (packet.length >= target) return packet
      const pad = Buffer.alloc(target - packet.length, this.addr.paddingValue ?? 0)
      return Buffer.concat([packet, pad])
    }

    if (packet.length > 8) {
      throw new RangeError(`XCP classic CAN packet length ${packet.length} exceeds 8 bytes`)
    }
    if (!this.addr.padding) return packet
    const target = Math.max(packet.length, this.addr.dlc ?? 8)
    if (target > 8) {
      throw new RangeError(`XCP classic CAN frame length ${target} exceeds 8 bytes`)
    }
    if (packet.length >= target) return packet
    const pad = Buffer.alloc(target - packet.length, this.addr.paddingValue ?? 0)
    return Buffer.concat([packet, pad])
  }

  private wakeResponses(): void {
    const pending = this.responseWaiters.splice(0)
    for (const waiter of pending) waiter()
  }

  private wakeIndications(): void {
    const pending = this.indicationWaiters.splice(0)
    for (const waiter of pending) waiter()
  }

  private wakeAll(): void {
    this.wakeResponses()
    this.wakeIndications()
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn)
    this.tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async writeFrame(packet: Buffer): Promise<void> {
    if (this.closed) throw new Error('XCP CAN transport is closed')
    const framed = this.frame(packet)
    if (this.msgType.canfd && this.base.info.canfd === false) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, this.msgType)
    }
    this.trace?.tx(packet)
    await writeCanFrame(this.base, this.addr.canIdCmd, this.msgType, framed, this.extra)
  }

  private async takeResponse(deadline: number): Promise<Buffer> {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (this.responses.length > 0) {
        const next = this.responses.shift()!
        if (next instanceof CanError) throw next
        return next
      }
      if (this.closed) throw new Error('XCP CAN transport is closed')
      const left = deadline - Date.now()
      if (left <= 0) throw new Error('XCP CAN response timeout')
      await new Promise<void>((resolve) => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          this.responseWaiters = this.responseWaiters.filter((w) => w !== onWake)
          resolve()
        }
        const timer = setTimeout(finish, left)
        const onWake = () => finish()
        this.responseWaiters.push(onWake)
        if (this.responses.length > 0 || this.closed) finish()
      })
    }
  }

  private async takeIndication(timeout: number): Promise<Buffer | null> {
    const deadline = Date.now() + timeout
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const next = this.indications.shift()
      if (next !== undefined) {
        if (next instanceof CanError) throw next
        return next
      }
      if (this.closed) throw new Error('XCP CAN transport is closed')
      const left = deadline - Date.now()
      if (left <= 0) return null
      await new Promise<void>((resolve) => {
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          this.indicationWaiters = this.indicationWaiters.filter((w) => w !== onWake)
          resolve()
        }
        const timer = setTimeout(finish, left)
        const onWake = () => finish()
        this.indicationWaiters.push(onWake)
        if (this.indications.length > 0 || this.closed) finish()
      })
    }
  }

  async request(request: Buffer, timeout = 1000): Promise<Buffer> {
    if (!Number.isFinite(timeout) || timeout <= 0) {
      throw new Error('XCP CAN timeout must be > 0')
    }
    if (this.closed) throw new Error('XCP CAN transport is closed')
    const deadline = Date.now() + timeout
    return this.exclusive(async () => {
      if (this.closed) throw new Error('XCP CAN transport is closed')
      // A previous timeout may have left a RES in the queue. DAQ frames stay.
      this.responses = []
      await this.writeFrame(request)
      if (this.closed) throw new Error('XCP CAN transport is closed')
      return this.takeResponse(deadline)
    })
  }

  /**
   * Wait for one DAQ, EVENT or SERV frame on the response CAN id.
   * Resolves `null` on timeout.
   */
  async readIndication(timeout = 1000): Promise<Buffer | null> {
    if (this.closed) throw new Error('XCP CAN transport is closed')
    return this.takeIndication(timeout)
  }

  async send(request: Buffer): Promise<void> {
    if (this.closed) throw new Error('XCP CAN transport is closed')
    await this.writeFrame(request)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.base.event.off(this.rxRecvId, this.onRx)
    this.wakeAll()
    this.trace?.close()
  }
}
