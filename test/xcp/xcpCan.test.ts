/**
 * XCP-on-CAN integration and unit tests.
 *
 * Drives {@link XcpMaster} through the real {@link XcpCanTransport} over the
 * `simulate` CAN backend and verifies framing (CAN-FD, padding, extended IDs),
 * live DAQ classification, CanError surfacing, and close semantics.
 */
import EventEmitter from 'events'
import { describe, beforeAll, afterAll, expect, it } from 'vitest'
import { SIMULATE_CAN } from 'src/main/docan/simulate'
import { CanBase } from 'src/main/docan/base'
import { CAN_ERROR_ID, CAN_ID_TYPE, CanError, CanMsgType } from 'src/main/share/can'
import { XcpCanTransport } from 'src/main/xcp/xcpCan'
import { XcpMaster } from 'src/main/xcp/xcpMaster'
import { XcpTraceHook } from 'src/main/xcp/xcpTrace'
import { XCP_CMD_ID, XCP_RESP_ID, startXcpSlave, defineXcpCanSessionTests } from './xcpCanHarness'

function makeBase(handle: number, canfd = false): CanBase {
  return new SIMULATE_CAN({
    handle,
    name: `xcp-sim-${handle}`,
    vendor: 'simulate',
    canfd,
    bitrate: { freq: 500000, timeSeg1: 0x0f, timeSeg2: 0x04, sjw: 0x01, preScaler: 0x01 },
    bitratefd: { freq: 2000000, timeSeg1: 0x0f, timeSeg2: 0x04, sjw: 0x01, preScaler: 0x01 },
    id: `xcp-bus-${handle}`
  } as any) as unknown as CanBase
}

function makeFakeBase(canfd = true) {
  const event = new EventEmitter()
  const sent: Array<{ id: number; msgType: CanMsgType; data: Buffer }> = []
  const base = {
    event,
    info: { name: 'fake-can', canfd },
    getReadBaseId(id: number, msgType: CanMsgType) {
      return `${id}-${msgType.idType}-${msgType.canfd ? 'fd' : 'cc'}`
    },
    async writeBase(id: number, msgType: CanMsgType, data: Buffer) {
      sent.push({ id, msgType: { ...msgType }, data: Buffer.from(data) })
      return 100
    }
  } as unknown as CanBase
  return { base, event, sent }
}

describe('XCP-on-CAN over the simulate backend (end-to-end)', () => {
  let masterBase: CanBase
  let slaveBase: CanBase
  let stopSlave: () => void
  let master: XcpMaster

  beforeAll(() => {
    masterBase = makeBase(0)
    slaveBase = makeBase(1)
    stopSlave = startXcpSlave(slaveBase)
    const transport = new XcpCanTransport(masterBase, {
      name: 'ecu',
      canIdCmd: XCP_CMD_ID,
      canIdResp: XCP_RESP_ID,
      padding: true
    })
    master = new XcpMaster(transport, 3000)
  })

  afterAll(() => {
    master.close()
    stopSlave()
    masterBase.close()
    slaveBase.close()
  })

  defineXcpCanSessionTests(() => master)
})

describe('XCP-on-CAN extended IDs over simulate backend', () => {
  it('round-trips CONNECT with 29-bit extended identifiers', async () => {
    const masterBase = makeBase(2)
    const slaveBase = makeBase(3)
    const extCmd = 0x18da00f1
    const extResp = 0x18daf100
    const extMsgType: CanMsgType = {
      idType: CAN_ID_TYPE.EXTENDED,
      brs: false,
      canfd: false,
      remote: false
    }
    const received: Buffer[] = []
    const stopSlave = startXcpSlave(slaveBase, {
      cmdId: extCmd,
      respId: extResp,
      msgType: extMsgType,
      onRequest: (buf) => received.push(Buffer.from(buf))
    })
    const transport = new XcpCanTransport(masterBase, {
      name: 'ecu-ext',
      canIdCmd: extCmd,
      canIdResp: extResp,
      extended: true,
      padding: false
    })
    const master = new XcpMaster(transport, 3000)
    try {
      const res = await master.connect()
      expect(res.maxCto).toBe(255)
      // padding: false -> exact 2-byte CONNECT command
      expect(received[0].length).toBe(2)
    } finally {
      master.close()
      stopSlave()
      masterBase.close()
      slaveBase.close()
    }
  })
})

describe('XcpCanTransport framing, errors, live DAQ, and close semantics', () => {
  it('pads CAN-FD frames to the smallest legal CAN-FD length with and without padding', async () => {
    const { base, sent } = makeFakeBase(true)

    // padding: false still rounds > 8 up to legal CAN-FD lengths (12, 16, 64)
    const noPad = new XcpCanTransport(base, {
      canIdCmd: 0x7e0,
      canIdResp: 0x7e1,
      canfd: true,
      padding: false,
      paddingValue: 0xaa
    })
    try {
      await noPad.send(Buffer.alloc(5, 0x01))
      await noPad.send(Buffer.alloc(9, 0x02))
      await noPad.send(Buffer.alloc(13, 0x03))
      await noPad.send(Buffer.alloc(49, 0x04))
      expect(sent.map((s) => s.data.length)).toEqual([5, 12, 16, 64])
      expect(sent[1].data[9]).toBe(0xaa)
      await expect(noPad.send(Buffer.alloc(65, 0x05))).rejects.toThrow(/64/)
    } finally {
      noPad.close()
    }

    // padding: true with dlc: 12 pads short frames up to 12
    sent.length = 0
    const padded = new XcpCanTransport(base, {
      canIdCmd: 0x7e0,
      canIdResp: 0x7e1,
      canfd: true,
      brs: true,
      padding: true,
      dlc: 12,
      paddingValue: 0x55
    })
    try {
      await padded.send(Buffer.from([0xff, 0x00]))
      await padded.send(Buffer.alloc(13, 0x07))
      expect(sent.map((s) => s.data.length)).toEqual([12, 16])
      expect(sent[0].data[2]).toBe(0x55)
      expect(sent[0].msgType.brs).toBe(true)
      expect(sent[0].msgType.canfd).toBe(true)
    } finally {
      padded.close()
    }
  })

  it('enforces classic CAN 8-byte limit and respects padding: false', async () => {
    const { base, sent } = makeFakeBase(false)
    const transport = new XcpCanTransport(base, {
      canIdCmd: 0x7e0,
      canIdResp: 0x7e1,
      canfd: false,
      padding: false
    })
    try {
      await transport.send(Buffer.from([0xff, 0x00]))
      expect(sent[0].data.length).toBe(2)
      await expect(transport.send(Buffer.alloc(9, 0x01))).rejects.toThrow(/8/)
    } finally {
      transport.close()
    }
  })

  it('traces DAQ live, separates request() from readIndication(), and surfaces CanError', async () => {
    const { base, event } = makeFakeBase(true)
    const traceEvents: Array<{ dir: 'tx' | 'rx'; data: Buffer }> = []
    let traceClosed = 0
    const trace: XcpTraceHook = {
      tx(packet) {
        traceEvents.push({ dir: 'tx', data: Buffer.from(packet) })
      },
      rx(packet) {
        traceEvents.push({ dir: 'rx', data: Buffer.from(packet) })
      },
      close() {
        traceClosed++
      }
    }

    const transport = new XcpCanTransport(
      base,
      { canIdCmd: 0x7e0, canIdResp: 0x7e1, padding: false },
      trace
    )
    const rxId = base.getReadBaseId(0x7e1, {
      idType: CAN_ID_TYPE.STANDARD,
      brs: false,
      canfd: false,
      remote: false
    })

    // Rejects timeout <= 0 before sending
    await expect(transport.request(Buffer.from([0xff]), 0)).rejects.toThrow(/timeout/i)

    // Emit DAQ before anyone calls readIndication -> traced live immediately
    event.emit(rxId, { data: Buffer.from([0x00, 0x12, 0x34]), ts: 10 })
    expect(traceEvents).toHaveLength(1)
    expect(traceEvents[0].dir).toBe('rx')

    // Drain that DAQ, then start waiting on next indication while sending a request
    const daq1 = await transport.readIndication(500)
    expect(Array.from(daq1!)).toEqual([0x00, 0x12, 0x34])

    const indPromise = transport.readIndication(1000)
    const reqPromise = transport.request(Buffer.from([0xfd]), 1000)
    // Emit RES asynchronously after writeBase sends the request -> resolves independently
    setTimeout(() => {
      event.emit(rxId, { data: Buffer.from([0xff, 0x00]), ts: 20 })
    }, 5)
    const res = await reqPromise
    expect(Array.from(res)).toEqual([0xff, 0x00])

    // CanError surfaces to waiting indication and request
    const busErr = new CanError(CAN_ERROR_ID.CAN_BUS_ERROR, {
      idType: CAN_ID_TYPE.STANDARD,
      brs: false,
      canfd: false,
      remote: false
    })
    event.emit(rxId, busErr)
    await expect(indPromise).rejects.toBe(busErr)

    // close() wakes pending request with closed error and closes trace once
    const pendingReq = transport.request(Buffer.from([0xfd]), 2000)
    transport.close()
    transport.close()
    await expect(pendingReq).rejects.toThrow(/closed/i)
    await expect(transport.request(Buffer.from([0xfd]), 500)).rejects.toThrow(/closed/i)
    expect(traceClosed).toBe(1)
  })

  it('normalizes plain Uint8Array RX payloads into Buffer instances for XcpMaster', async () => {
    const { base, event } = makeFakeBase(false)
    const transport = new XcpCanTransport(base, {
      name: 'u8',
      canIdCmd: 0x51,
      canIdResp: 0x50
    })
    const master = new XcpMaster(transport, 1000)
    const rxId = base.getReadBaseId(0x50, {
      idType: CAN_ID_TYPE.STANDARD,
      brs: false,
      canfd: false,
      remote: false
    })
    try {
      const connectPromise = master.connect(0)
      setTimeout(() => {
        // Simulate worker_threads structured clone delivering a plain Uint8Array
        event.emit(rxId, {
          data: new Uint8Array([0xff, 0x05, 0x00, 8, 8, 0, 0x11, 0x11]),
          ts: 100
        })
      }, 5)
      const info = await connectPromise
      expect(info.maxCto).toBe(8)
      expect(info.maxDto).toBe(8)
      expect(info.resource.calpag).toBe(true)
    } finally {
      master.close()
    }
  })
})
