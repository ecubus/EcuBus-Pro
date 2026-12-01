/**
 * XCP-on-Ethernet (UDP) transport binding.
 *
 * XCPlite and the ASAM XCP-on-Ethernet layer put a 4-byte header in front of
 * every packet: little-endian payload length, then a little-endian counter.
 * One datagram may carry several packets. EVENT and SERV packets are not the
 * response to a command; they are queued for {@link XcpUdpTransport.readIndication}.
 *
 * @module xcpUdp
 * @category XCP
 */

import dgram from 'dgram'
import dns from 'dns'
import net from 'net'
import { isCtoResponse } from './xcpProtocol'
import { XcpTraceHook } from './xcpTrace'
import { XcpTransport } from './xcpMaster'
import {
  awaitReadyWithTimeout,
  BoundedQueue,
  decodeEthDatagram,
  encodeEthPacket,
  MAX_INDICATION_QUEUE
} from './xcpEth'

export { decodeEthDatagram, encodeEthPacket }

function normalizeIp(ip: string): string {
  const lower = ip.toLowerCase()
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.slice(7)
    if (net.isIP(v4) === 4) return v4
  }
  if (net.isIP(ip) === 6) {
    try {
      const noZone = ip.split('%')[0]
      return new URL(`http://[${noZone}]`).hostname.slice(1, -1).toLowerCase()
    } catch {
      return lower
    }
  }
  return lower
}

/**
 * XCP transport over UDP, used to talk to an XCPlite (or any XCP-on-Ethernet) slave.
 * @category XCP
 */
export class XcpUdpTransport implements XcpTransport {
  private socket: dgram.Socket
  private txCounter = 0
  private responses: Buffer[] = []
  private indications = new BoundedQueue<Buffer>(MAX_INDICATION_QUEUE)
  private responseWaiters: Array<() => void> = []
  private indicationWaiters: Array<() => void> = []
  private closed = false
  private traceClosed = false
  private socketClosed = false
  private peerIp?: string
  private tail: Promise<unknown> = Promise.resolve()
  private readonly ready: Promise<void>

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly trace?: XcpTraceHook
  ) {
    const ipVersion = net.isIP(host)
    const isV6 = ipVersion === 6
    this.socket = dgram.createSocket(isV6 ? 'udp6' : 'udp4')

    const bindReady = new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.socket.off('listening', onListening)
        this.socket.off('error', onError)
        this.socket.off('close', onClose)
      }
      const onListening = () => {
        cleanup()
        resolve()
      }
      const onError = (err: Error) => {
        cleanup()
        reject(err)
      }
      const onClose = () => {
        cleanup()
        reject(new Error('XCP UDP transport is closed'))
      }
      this.socket.once('listening', onListening)
      this.socket.once('error', onError)
      this.socket.once('close', onClose)
    })

    if (ipVersion !== 0) {
      this.peerIp = normalizeIp(host)
      this.ready = bindReady
    } else {
      this.ready = Promise.all([
        bindReady,
        dns.promises.lookup(host, { family: isV6 ? 6 : 4 }).then((res) => {
          this.peerIp = normalizeIp(res.address)
        })
      ]).then(() => undefined)
    }
    this.ready.catch(() => undefined)

    this.socket.on('message', (msg, rinfo) => {
      if (this.closed) return
      if (rinfo.port !== this.port) return
      if (!this.peerIp || normalizeIp(rinfo.address) !== this.peerIp) return
      let gotResponse = false
      let gotIndication = false
      for (const packet of decodeEthDatagram(msg)) {
        this.trace?.rx(packet)
        if (isCtoResponse(packet)) {
          this.responses.push(packet)
          gotResponse = true
        } else {
          this.indications.push(packet)
          gotIndication = true
        }
      }
      if (gotResponse) this.wakeResponses()
      if (gotIndication) this.wakeIndications()
    })

    this.socket.on('error', () => {
      /* ready rejects on pre-bind error; post-bind errors surface on send/timeout */
    })

    this.socket.on('close', () => {
      this.socketClosed = true
      this.close()
    })

    this.socket.bind(0)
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
      await awaitReadyWithTimeout(
        this.ready,
        deadline - Date.now(),
        () => new Error('XCP UDP response timeout')
      )
    } else {
      await this.ready
    }
    if (this.closed) throw new Error('XCP UDP transport is closed')
  }

  private async sendPacket(payload: Buffer, deadline?: number): Promise<void> {
    await this.waitReady(deadline)
    const frame = encodeEthPacket(this.txCounter, payload)
    this.txCounter = (this.txCounter + 1) & 0xffff
    this.trace?.tx(payload)
    await new Promise<void>((resolve, reject) => {
      this.socket.send(frame, this.port, this.peerIp ?? this.host, (err) => {
        if (err) reject(err)
        else resolve()
      })
    })
  }

  private async takeResponse(deadline: number): Promise<Buffer> {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (this.responses.length > 0) return this.responses.shift() as Buffer
      if (this.closed) throw new Error('XCP UDP transport is closed')
      const left = deadline - Date.now()
      if (left <= 0) throw new Error('XCP UDP response timeout')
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
      if (this.closed) throw new Error('XCP UDP transport is closed')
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
      throw new Error('XCP UDP timeout must be > 0')
    }
    if (this.closed) throw new Error('XCP UDP transport is closed')
    const deadline = Date.now() + timeout
    return this.exclusive(async () => {
      if (this.closed) throw new Error('XCP UDP transport is closed')
      // Drop a stale RES left behind by a timed-out command. DAQ stays queued.
      this.responses = []
      await this.sendPacket(request, deadline)
      if (this.closed) throw new Error('XCP UDP transport is closed')
      return this.takeResponse(deadline)
    })
  }

  /** Wait for one DAQ, EVENT or SERV packet. Resolves `null` on timeout. */
  async readIndication(timeout = 1000): Promise<Buffer | null> {
    if (this.closed) throw new Error('XCP UDP transport is closed')
    return this.takeIndication(timeout)
  }

  async send(request: Buffer): Promise<void> {
    if (this.closed) throw new Error('XCP UDP transport is closed')
    await this.sendPacket(request)
  }

  close(): void {
    if (!this.closed) {
      this.closed = true
      this.wakeAll()
    }
    if (!this.socketClosed) {
      this.socketClosed = true
      try {
        this.socket.close()
      } catch {
        /* already closed */
      }
    }
    this.closeTrace()
  }
}
