import dgram from 'dgram'
import net from 'net'
import { describe, expect, it } from 'vitest'
import { decodeEthDatagram, encodeEthPacket, takeEthFrames } from 'src/main/xcp/xcpEth'
import { XcpUdpTransport } from 'src/main/xcp/xcpUdp'
import { XcpTcpTransport } from 'src/main/xcp/xcpTcp'
import { XcpTraceHook } from 'src/main/xcp/xcpTrace'

function makeTrace() {
  const events: Array<{ dir: 'tx' | 'rx'; data: Buffer }> = []
  let closeCount = 0
  const hook: XcpTraceHook = {
    tx(packet) {
      events.push({ dir: 'tx', data: Buffer.from(packet) })
    },
    rx(packet) {
      events.push({ dir: 'rx', data: Buffer.from(packet) })
    },
    close() {
      closeCount++
    }
  }
  return { hook, events, getCloseCount: () => closeCount }
}

async function createUdpEchoServer(): Promise<{
  server: dgram.Socket
  port: number
  close: () => Promise<void>
}> {
  const server = dgram.createSocket('udp4')
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.bind(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const addr = server.address()
  return {
    server,
    port: addr.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  }
}

async function createTcpServer(onConnection: (socket: net.Socket) => void): Promise<{
  server: net.Server
  port: number
  close: () => Promise<void>
}> {
  const sockets = new Set<net.Socket>()
  const server = net.createServer((sock) => {
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
    onConnection(sock)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const addr = server.address() as net.AddressInfo
  return {
    server,
    port: addr.port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy()
        server.close(() => resolve())
      })
  }
}

describe('XCP-on-Ethernet framing (encodeEthPacket / decodeEthDatagram / takeEthFrames)', () => {
  it('encodes 4-byte LE header and guards payload > 0xffff', () => {
    const pkt = encodeEthPacket(0x1234, Buffer.from([0xff, 0x00]))
    expect(pkt.readUInt16LE(0)).toBe(2)
    expect(pkt.readUInt16LE(2)).toBe(0x1234)
    expect(Array.from(pkt.subarray(4))).toEqual([0xff, 0x00])

    expect(() => encodeEthPacket(0, Buffer.alloc(0x10000))).toThrow(/65535/)
  })

  it('handles split chunks and coalesced frames in takeEthFrames', () => {
    const f1 = encodeEthPacket(1, Buffer.from([0xff, 0x01, 0x02]))
    const f2 = encodeEthPacket(2, Buffer.from([0x00, 0xaa, 0xbb, 0xcc]))
    const combined = Buffer.concat([f1, f2])

    // Split inside header of first frame
    const part1 = takeEthFrames(combined.subarray(0, 2))
    expect(part1).toEqual({ frames: [], offset: 0 })

    // Split inside payload of first frame
    const part2 = takeEthFrames(combined.subarray(0, 5))
    expect(part2).toEqual({ frames: [], offset: 0 })

    // Both frames coalesced
    const all = takeEthFrames(combined)
    expect(all.error).toBeUndefined()
    expect(all.offset).toBe(combined.length)
    expect(all.frames.map((b) => Array.from(b))).toEqual([
      [0xff, 0x01, 0x02],
      [0x00, 0xaa, 0xbb, 0xcc]
    ])
  })

  it('skips zero alignment padding to the next 4-byte boundary', () => {
    // 4-byte header + 1-byte payload = 5 bytes -> 3 zero padding bytes to reach offset 8
    const f1 = encodeEthPacket(0, Buffer.from([0xff]))
    const pad = Buffer.alloc(3, 0)
    const f2 = encodeEthPacket(1, Buffer.from([0xff, 0x42]))
    const buf = Buffer.concat([f1, pad, f2])

    const res = takeEthFrames(buf)
    expect(res.error).toBeUndefined()
    expect(res.offset).toBe(buf.length)
    expect(res.frames.map((b) => Array.from(b))).toEqual([[0xff], [0xff, 0x42]])

    const dgramPkts = decodeEthDatagram(buf)
    expect(dgramPkts.map((b) => Array.from(b))).toEqual([[0xff], [0xff, 0x42]])
  })

  it('reports a protocol error on aligned zero-length frame instead of wedging', () => {
    const valid = encodeEthPacket(0, Buffer.from([0xff, 0x01, 0x02, 0x03])) // 8 bytes (aligned)
    const zeroHeader = Buffer.from([0x00, 0x00, 0x01, 0x00])
    const res = takeEthFrames(Buffer.concat([valid, zeroHeader]))
    expect(res.frames.map((b) => Array.from(b))).toEqual([[0xff, 0x01, 0x02, 0x03]])
    expect(res.offset).toBe(8)
    expect(res.error).toMatch(/zero-length/i)
  })
})

describe('XcpUdpTransport (loopback)', () => {
  it('round-trips request/response, interleaves DAQ, and traces TX before RX', async () => {
    const { server, port, close } = await createUdpEchoServer()
    const trace = makeTrace()
    let counter = 0
    server.on('message', (msg, rinfo) => {
      const [req] = decodeEthDatagram(msg)
      if (!req) return
      // Send a DAQ indication first, then the CTO response in the same datagram
      const daq = encodeEthPacket(counter++, Buffer.from([0x00, 0x11, 0x22]))
      const res = encodeEthPacket(counter++, Buffer.from([0xff, req[0]]))
      server.send(Buffer.concat([daq, res]), rinfo.port, rinfo.address)
    })

    const transport = new XcpUdpTransport('127.0.0.1', port, trace.hook)
    try {
      const resp = await transport.request(Buffer.from([0xfd]), 1000)
      expect(Array.from(resp)).toEqual([0xff, 0xfd])

      const ind = await transport.readIndication(500)
      expect(ind).not.toBeNull()
      expect(Array.from(ind!)).toEqual([0x00, 0x11, 0x22])

      expect(trace.events[0].dir).toBe('tx')
      expect(trace.events[1].dir).toBe('rx')
    } finally {
      transport.close()
      transport.close()
      await close()
    }
    expect(trace.getCloseCount()).toBe(1)
  })

  it('ignores datagrams from unrelated peers', async () => {
    const { server, port, close } = await createUdpEchoServer()
    const rogue = await createUdpEchoServer()
    const transport = new XcpUdpTransport('127.0.0.1', port)
    try {
      server.on('message', (_msg, rinfo) => {
        // Rogue sends a fake response first; real peer responds shortly after
        const fake = encodeEthPacket(0, Buffer.from([0xff, 0xde, 0xad]))
        rogue.server.send(fake, rinfo.port, rinfo.address)
        setTimeout(() => {
          const real = encodeEthPacket(0, Buffer.from([0xff, 0xbe, 0xef]))
          server.send(real, rinfo.port, rinfo.address)
        }, 25)
      })
      const resp = await transport.request(Buffer.from([0xff, 0x00]), 1000)
      expect(Array.from(resp)).toEqual([0xff, 0xbe, 0xef])
    } finally {
      transport.close()
      await close()
      await rogue.close()
    }
  })

  it('allows request() while readIndication() is waiting, rejects timeout <= 0, handles timeout and close', async () => {
    const { server, port, close } = await createUdpEchoServer()
    const transport = new XcpUdpTransport('127.0.0.1', port)
    try {
      await expect(transport.request(Buffer.from([0xff]), 0)).rejects.toThrow(/timeout/i)
      await expect(transport.request(Buffer.from([0xff]), -10)).rejects.toThrow(/timeout/i)

      // Silent server -> timeout
      await expect(transport.request(Buffer.from([0xff]), 60)).rejects.toThrow(/timeout/i)

      // Independent readIndication and request
      server.on('message', (_msg, rinfo) => {
        server.send(encodeEthPacket(0, Buffer.from([0xff, 0x01])), rinfo.port, rinfo.address)
      })
      const indPromise = transport.readIndication(500)
      const res = await transport.request(Buffer.from([0xfd]), 500)
      expect(Array.from(res)).toEqual([0xff, 0x01])

      // Close while readIndication is still waiting -> closed error, not timeout
      transport.close()
      await expect(indPromise).rejects.toThrow(/closed/i)
    } finally {
      transport.close()
      await close()
    }
  })
})

describe('XcpTcpTransport (loopback)', () => {
  it('round-trips request/response with split TCP chunks and interleaved DAQ', async () => {
    let counter = 0
    const { port, close } = await createTcpServer((sock) => {
      let rx = Buffer.alloc(0)
      sock.on('data', (chunk) => {
        rx = Buffer.concat([rx, chunk])
        const { frames, offset } = takeEthFrames(rx)
        rx = rx.subarray(offset)
        for (const req of frames) {
          const daq = encodeEthPacket(counter++, Buffer.from([0x01, 0x55]))
          const res = encodeEthPacket(counter++, Buffer.from([0xff, req[0]]))
          const wire = Buffer.concat([daq, res])
          // Send split across two TCP writes
          sock.write(wire.subarray(0, 3))
          setTimeout(() => sock.write(wire.subarray(3)), 10)
        }
      })
    })

    const trace = makeTrace()
    const transport = new XcpTcpTransport('127.0.0.1', port, trace.hook)
    try {
      const indPromise = transport.readIndication(1000)
      const resp = await transport.request(Buffer.from([0xfd]), 1000)
      expect(Array.from(resp)).toEqual([0xff, 0xfd])
      const ind = await indPromise
      expect(ind).not.toBeNull()
      expect(Array.from(ind!)).toEqual([0x01, 0x55])
      expect(trace.events[0].dir).toBe('tx')
      expect(trace.events[1].dir).toBe('rx')
    } finally {
      transport.close()
      await close()
    }
    expect(trace.getCloseCount()).toBe(1)
  })

  it('rejects on timeout, close while waiting, and connect refused', async () => {
    // 1. Silent server -> timeout & close while waiting
    const { port, close } = await createTcpServer(() => {
      /* never reply */
    })
    const transport = new XcpTcpTransport('127.0.0.1', port)
    try {
      await expect(transport.request(Buffer.from([0xff]), 0)).rejects.toThrow(/timeout/i)
      await expect(transport.request(Buffer.from([0xff]), 60)).rejects.toThrow(/timeout/i)

      const pending = transport.request(Buffer.from([0xff]), 2000)
      setTimeout(() => transport.close(), 30)
      await expect(pending).rejects.toThrow(/closed/i)
    } finally {
      transport.close()
      await close()
    }

    // 2. Connect refused (port closed immediately)
    const dead = await createTcpServer(() => undefined)
    const deadPort = dead.port
    await dead.close()

    const refused = new XcpTcpTransport('127.0.0.1', deadPort)
    try {
      await expect(refused.request(Buffer.from([0xff]), 1000)).rejects.toThrow()
    } finally {
      refused.close()
    }
  })

  it('closes trace exactly once when the peer closes first', async () => {
    const { port, close } = await createTcpServer((sock) => {
      sock.once('data', () => {
        sock.destroy()
      })
    })
    const trace = makeTrace()
    const transport = new XcpTcpTransport('127.0.0.1', port, trace.hook)
    try {
      await expect(transport.request(Buffer.from([0xff]), 1000)).rejects.toThrow(/closed/i)
      // Calling close() after peer already closed must not double-close trace
      transport.close()
      expect(trace.getCloseCount()).toBe(1)
    } finally {
      transport.close()
      await close()
    }
  })

  it('closes transport on receive buffer overflow', async () => {
    const { port, close } = await createTcpServer((sock) => {
      sock.once('data', () => {
        // Send an incomplete 4096-byte frame exceeding the configured maxRxBuffer (1024)
        const header = Buffer.alloc(4)
        header.writeUInt16LE(4096, 0)
        header.writeUInt16LE(0, 2)
        sock.write(Buffer.concat([header, Buffer.alloc(2048, 0xaa)]))
      })
    })
    const trace = makeTrace()
    const transport = new XcpTcpTransport('127.0.0.1', port, trace.hook, { maxRxBuffer: 1024 })
    try {
      await expect(transport.request(Buffer.from([0xff]), 2000)).rejects.toThrow(/overflow|closed/i)
      expect(trace.getCloseCount()).toBe(1)
    } finally {
      transport.close()
      await close()
    }
  })
})
