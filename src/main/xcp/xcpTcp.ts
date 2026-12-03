/**
 * XCP-on-Ethernet (TCP) transport binding.
 *
 * The framing is the same 4-byte header as UDP (little-endian length, then a
 * little-endian counter), but the bytes are a stream: one read can split a
 * packet or carry several. XCPlite's TCP server accepts a single connection
 * and reads one header plus that many payload bytes per command.
 *
 * @module xcpTcp
 * @category XCP
 */

import net from 'net'
import { isCtoResponse } from './xcpProtocol'
import { XcpTraceHook } from './xcpTrace'
import { XcpTransport } from './xcpMaster'
import {
  awaitReadyWithTimeout,
  BoundedQueue,
  EMPTY_BUFFER,
  encodeEthPacket,
  MAX_ETH_RX_BUFFER,
  MAX_INDICATION_QUEUE,
  takeEthFrames
} from './xcpEth'

export { takeEthFrames }

/**
 * XCP transport over TCP, used for XCPlite slaves built with TCP (for example
 * `struct_demo` and `point_cloud_demo`).
 * @category XCP
 */
export class XcpTcpTransport implements XcpTransport {
  private socket: net.Socket
  private rx: Buffer = EMPTY_BUFFER
  private txCounter = 0
  private responses: Buffer[] = []
  private indications = new BoundedQueue<Buffer>(MAX_INDICATION_QUEUE)
  private responseWaiters: Array<() => void> = []
  private indicationWaiters: Array<() => void> = []
  private closed = false
  private traceClosed = false
  private closeReason?: Error
  private tail: Promise<unknown> = Promise.resolve()
  private readonly ready: Promise<void>
  private readonly maxRxBuffer: number

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly trace?: XcpTraceHook,
    options?: { maxRxBuffer?: number }
  ) {
    this.maxRxBuffer = options?.maxRxBuffer ?? MAX_ETH_RX_BUFFER
    this.socket = net.connect({ host, port })
    this.socket.setNoDelay(true)

    this.ready = new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.socket.off('connect', onConnect)
        this.socket.off('error', onError)
        this.socket.off('close', onClose)
      }
      const onConnect = () => {
        cleanup()
        resolve()
      }
      const onError = (err: Error) => {
        cleanup()
        reject(err)
      }
      const onClose = () => {
        cleanup()
        reject(this.closedError())
      }
      this.socket.once('connect', onConnect)
      this.socket.once('error', onError)
      this.socket.once('close', onClose)
    })
    this.ready.catch(() => undefined)

    this.socket.on('data', (chunk: Buffer) => {
      if (this.closed) return
      if (this.rx.length + chunk.length > this.maxRxBuffer) {
        this.closeWithError(new Error('XCP TCP transport is closed: receive buffer overflow'))
        return
      }
      const merged = this.rx.length === 0 ? chunk : Buffer.concat([this.rx, chunk])
      const { frames, offset, error } = takeEthFrames(merged)
      let gotResponse = false
      let gotIndication = false
      for (const frame of frames) {
        this.trace?.rx(frame)
        if (isCtoResponse(frame)) {
          this.responses.push(frame)
          gotResponse = true
        } else {
          this.indications.push(frame)
          gotIndication = true
        }
      }
      if (gotResponse) this.wakeResponses()
      if (gotIndication) this.wakeIndications()
      if (error) {
        this.closeWithError(new Error(`XCP TCP transport is closed: ${error}`))
        return
      }
      if (offset === 0) {
        this.rx = merged
      } else if (offset >= merged.length) {
        this.rx = EMPTY_BUFFER
      } else {
        this.rx = Buffer.from(merged.subarray(offset))
      }
    })

    this.socket.on('error', () => {
      /* ready rejects on connect error; post-connect errors trigger 'close' */
    })

    this.socket.on('close', () => {
      this.close()
    })
  }

  private closedError(): Error {
    return this.closeReason ?? new Error('XCP TCP transport is closed')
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

  private closeTrace(): void {
    if (this.traceClosed) return
    this.traceClosed = true
    this.trace?.close()
  }

  private closeWithError(err: Error): void {
    if (!this.closeReason) this.closeReason = err
    this.close()
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn)
    this.tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async waitReady(deadline?: number): Promise<void> {
    if (deadline !== undefined) {
      await awaitReadyWithTimeout(this.ready, deadline - Date.now(), () => {
        this.close()
        return new Error('XCP TCP connect timeout')
      })
    } else {
      await this.ready
    }
    if (this.closed) throw this.closedError()
  }

  private async sendPacket(payload: Buffer, deadline?: number): Promise<void> {
    await this.waitReady(deadline)
    const frame = encodeEthPacket(this.txCounter, payload)
    this.txCounter = (this.txCounter + 1) & 0xffff
    this.trace?.tx(payload)
    await new Promise<void>((resolve, reject) => {
      this.socket.write(frame, (err) => {
        if (err) reject(err)
        else resolve()
      })
    })
  }

  private async takeResponse(deadline: number): Promise<Buffer> {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (this.responses.length > 0) return this.responses.shift() as Buffer
      if (this.closed) throw this.closedError()
      const left = deadline - Date.now()
      if (left <= 0) throw new Error('XCP TCP response timeout')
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
      if (next !== undefined) return next
      if (this.closed) throw this.closedError()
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
      throw new Error('XCP TCP timeout must be > 0')
    }
    if (this.closed) throw this.closedError()
    const deadline = Date.now() + timeout
    return this.exclusive(async () => {
      if (this.closed) throw this.closedError()
      this.responses = []
      await this.sendPacket(request, deadline)
      if (this.closed) throw this.closedError()
      return this.takeResponse(deadline)
    })
  }

  async readIndication(timeout = 1000): Promise<Buffer | null> {
    if (this.closed) throw this.closedError()
    return this.takeIndication(timeout)
  }

  async send(request: Buffer): Promise<void> {
    if (this.closed) throw this.closedError()
    await this.sendPacket(request)
  }

  close(): void {
    if (!this.closed) {
      this.closed = true
      this.rx = EMPTY_BUFFER
      this.wakeAll()
    }
    if (!this.socket.destroyed) {
      this.socket.destroy()
    }
    this.closeTrace()
  }
}
