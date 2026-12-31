import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAN_TP, CAN_TP_SOCKET } from '../../src/main/docan/cantp'
import { ETAS_CAN } from '../../src/main/docan/etas'
import * as runtime from '../../src/main/docan/etas/runtime'
import { startPeriodicCan } from '../../src/main/docan/txScheduler'
import {
  CAN_ADDR_FORMAT,
  CAN_ADDR_TYPE,
  CAN_ERROR_ID,
  CAN_ID_TYPE,
  type CanAddr,
  type CanBaseInfo,
  type CanMessage,
  getTsUs
} from '../../src/main/share/can'

const boa = vi.hoisted(() => ({
  getVersion: vi.fn(),
  enumerate: vi.fn(),
  open: vi.fn(),
  bindPeriods: vi.fn(),
  getTiming: vi.fn(),
  send: vi.fn(),
  close: vi.fn()
}))
vi.mock('../../src/main/docan/build/Release/etas.node', () => ({ default: boa }))

const usb = 'ETAS://USB/ES582.1:00112233/CAN:'
const classic = { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false }
const fd = { ...classic, idType: CAN_ID_TYPE.EXTENDED, canfd: true, brs: true }
const devices: ETAS_CAN[] = []

function adapter(channel = 1, options: Partial<CanBaseInfo> = {}) {
  const device = new ETAS_CAN({
    id: `device-${channel}`,
    name: `ETAS_${channel}`,
    handle: usb + channel,
    database: `dbc-${channel}`,
    vendor: 'etas',
    canfd: false,
    bitrate: { freq: 500000, timeSeg1: 13, timeSeg2: 2, sjw: 1, preScaler: 1 },
    bitratefd: { freq: 2000000, timeSeg1: 7, timeSeg2: 2, sjw: 1, preScaler: 1 },
    ...options
  })
  devices.push(device)
  return device
}

function frame(id: number, data: number[], flags = 0, timestamp = 1_000_000) {
  return { id, data: Buffer.from(data), flags, timestamp }
}

async function periodicAdapter() {
  const start = vi.fn(() => 'task')
  const change = vi.fn()
  const stop = vi.fn()
  boa.bindPeriods.mockImplementationOnce((_, api) => {
    Object.assign(api, { start, change, stop, delayUs: () => 10000 })
  })
  const device = adapter()
  await device.ready
  const [channel, api] = boa.bindPeriods.mock.calls[0]
  expect(channel).toBe(1)
  return { device, api, start, change, stop }
}

beforeEach(() => {
  boa.open.mockResolvedValue(1)
})

afterEach(() => {
  for (const device of devices.splice(0)) device.close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

describe('ETAS ES582', () => {
  it('reads the version without scanning and filters unrelated hardware and Vector XL', async () => {
    boa.getVersion.mockReturnValue('2.35.0')
    expect(ETAS_CAN.getLibVersion()).toBe('2.35.0')
    expect(boa.enumerate).not.toHaveBeenCalled()
    const other = 'ETAS://USB/ES582.2:abcd/CAN:2'
    boa.enumerate.mockResolvedValue([
      'ETAS://VIRTUAL:VXL/CANCARD:100/CAN:1',
      'ETAS://USB/ES581.4:00112233/CAN:1',
      usb + 1,
      usb + 1,
      usb + 2,
      usb + 3,
      other
    ])
    const found = await ETAS_CAN.getValidDevices()
    expect(found.map((device) => device.handle)).toEqual([usb + 1, usb + 2, other])
    expect(found[0]).toMatchObject({ id: usb + 1, serialNumber: '00112233' })
    expect(found[1].label).toContain('CAN 2')
    boa.enumerate.mockResolvedValueOnce([])
    expect(await ETAS_CAN.getValidDevices()).toEqual([])
    boa.enumerate.mockRejectedValueOnce(new Error('BOA not installed'))
    await expect(ETAS_CAN.getValidDevices()).rejects.toThrow('BOA not installed')
  })

  it('uses the same native BOA for desktop USB and virtual channels', async () => {
    vi.stubGlobal('process', Object.create(process, { type: { value: 'browser' } }))
    vi.spyOn(runtime, 'boaFramework').mockReturnValue('installed')
    const virtual = 'ETAS://ETH/ES523:VLoopBack/CAN:1'
    boa.enumerate.mockResolvedValueOnce([usb + 1, virtual])
    expect((await ETAS_CAN.getValidDevices()).map((d) => d.handle)).toEqual([usb + 1, virtual])
    expect(boa.enumerate.mock.calls).toEqual([['installed']])
    await adapter(1).ready
    await adapter(2, { handle: virtual }).ready
    expect(boa.open.mock.calls.map((args) => args[8])).toEqual(['installed', 'installed'])
  })

  it('lists ETAS loopback and simulation channels and opens the original BOA URI', async () => {
    const virtual = [
      'ETAS://ETH/ES523:VLoopBack/CAN:4',
      'ETAS://USB/ES581:VLoopBack/CAN:1',
      'ETAS://SIM/SimPeer:Demo:1/CAN:3',
      'ETAS://VIRTUAL:ETAS/Network:2/CAN:1'
    ]
    boa.enumerate.mockResolvedValue([
      ...virtual,
      virtual[0],
      usb + 1,
      'ETAS://ETH/ES523:12345/CAN:4',
      'ETAS://SIM/SimPeer:Demo:1/LIN:1'
    ])
    const devices = await ETAS_CAN.getValidDevices()
    expect(devices.map((device) => device.handle)).toEqual([usb + 1, ...virtual])
    for (const [index, handle] of virtual.entries()) {
      expect(devices[index + 1].label).toContain('Virtual')
      await adapter(index, { handle }).ready
      expect(boa.open.mock.calls[index][0]).toBe(handle)
    }
  })

  it('isolates timing, traffic, databases and teardown for channels on the same device', async () => {
    boa.open.mockResolvedValueOnce(11).mockResolvedValueOnce(12)
    const a = adapter(1)
    const b = adapter(2, { canfd: true })
    await Promise.all([a.ready, b.ready])
    const [first, second] = boa.open.mock.calls
    expect(first.slice(0, 6)).toEqual([usb + 1, 500000, 0, 875, 0, false])
    expect(second.slice(0, 6)).toEqual([usb + 2, 500000, 2000000, 875, 800, false])
    const trace: CanMessage[] = []
    a.attachCanMessage((msg) => trace.push(msg))
    b.attachCanMessage((msg) => trace.push(msg))
    const rxA = a.readBase(0x123, classic, 500)
    const rxB = b.readBase(0x123, classic, 500)
    first[6]([frame(0x123, [1])])
    second[6]([frame(0x123, [2]), frame(0x123, [3], 1 | 4 | 8, 1_000_025)])
    expect((await rxA).data).toEqual(Buffer.of(1))
    expect((await rxB).data).toEqual(Buffer.of(2))
    expect(trace).toHaveLength(3)
    expect(trace[0]).toMatchObject({ device: 'ETAS_1', database: 'dbc-1', dir: 'IN' })
    expect(trace[1]).toMatchObject({ device: 'ETAS_2', database: 'dbc-2', dir: 'IN' })
    expect(trace[2].msgType).toEqual(fd)
    expect(trace[2].ts! - trace[1].ts!).toBe(25)
    a.close()
    a.close()
    expect(boa.close).toHaveBeenCalledExactlyOnceWith(11)
    first[6]([frame(0x123, [4])])
    await b.writeBase(0x123, classic, Buffer.of(5))
    expect(boa.send).toHaveBeenCalledExactlyOnceWith(12, 0x123, 0, Buffer.of(5))
    expect(trace).toHaveLength(4)
  })

  it('logs one queued TX with the padded CAN FD payload and retains script metadata', async () => {
    const device = adapter(1, { canfd: true })
    const trace = vi.fn()
    device.attachCanMessage(trace)
    const payload = Buffer.alloc(9, 0xaa)
    const ts = await device.writeBase(0x18da10f1, { ...fd, uuid: 'seed' }, payload, {
      database: 'dbc-tx',
      name: 'speed'
    })
    expect(device.txConfirmation).toBe('queued')
    const padded = Buffer.concat([payload, Buffer.alloc(3)])
    expect(boa.send).toHaveBeenCalledExactlyOnceWith(1, 0x18da10f1, 1 | 4 | 8, padded)
    expect(trace).toHaveBeenCalledExactlyOnceWith({
      device: 'ETAS_1',
      dir: 'OUT',
      id: 0x18da10f1,
      data: padded,
      ts,
      msgType: { ...fd, uuid: 'seed' },
      database: 'dbc-tx',
      name: 'speed'
    })
    boa.send.mockImplementationOnce(() => {
      throw new Error('OCI_WriteCANDataEx failed')
    })
    await expect(device.writeBase(1, classic, Buffer.of(1))).rejects.toThrow('OCI_WriteCANDataEx')
    expect(trace).toHaveBeenCalledOnce()
  })

  it('publishes TX synchronously after the native queue accepts a frame', async () => {
    const device = adapter()
    await device.ready
    const trace = vi.fn()
    device.attachCanMessage(trace)
    boa.send.mockImplementationOnce(() => expect(trace).not.toHaveBeenCalled())
    const first = device.writeBase(0x123, classic, Buffer.of(1))
    expect(trace).toHaveBeenCalledOnce()
    await first
    device.close()
    await expect(device.writeBase(0x123, classic, Buffer.of(2))).rejects.toMatchObject({
      errorId: CAN_ERROR_ID.CAN_BUS_CLOSED
    })
    expect(boa.send).toHaveBeenCalledOnce()
    expect(trace).toHaveBeenCalledOnce()
  })

  it('preserves periodic RTR snapshots and stops the native task before closing BOA', async () => {
    const { device, api, start, change, stop } = await periodicAdapter()
    const trace: CanMessage[] = []
    device.attachCanMessage((msg) => trace.push(msg))
    const msgType = { ...classic, remote: true, uuid: 'script' }
    const msg: CanMessage = { id: 1, dir: 'OUT', data: Buffer.alloc(4), msgType, name: 'query' }
    const task = startPeriodicCan(device, msg, 10000)
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ remoteFrame: true }), 0.01)
    task.update(Buffer.alloc(6))
    expect(change).toHaveBeenCalledWith('task', Buffer.alloc(6))
    const ts = getTsUs()
    api.notify('task', null, msg.data, ts)
    api.notify('task', null, Buffer.alloc(6), ts + 10000)
    expect(trace[0]).toMatchObject({
      ...msg,
      data: Buffer.alloc(0),
      dlc: 4,
      device: 'ETAS_1',
      database: 'dbc-1'
    })
    expect(trace[1].dlc).toBe(6)
    expect(trace[1].ts! - trace[0].ts!).toBe(10000)
    device.close()
    expect(stop).toHaveBeenCalledExactlyOnceWith('task', expect.any(Object))
    expect(stop).toHaveBeenCalledBefore(boa.close)
    api.notify('task', null, msg.data, ts + 20000)
    expect(trace).toHaveLength(2)
    expect(boa.send).not.toHaveBeenCalled()
  })

  it('ignores old periodic timestamps and contains listener errors in the native callback', async () => {
    const { device, api } = await periodicAdapter()
    const errors = vi.spyOn(device.log, 'error').mockImplementation(() => undefined)
    device.attachCanMessage(() => {
      throw new Error('listener failed')
    })
    const msg: CanMessage = { id: 1, dir: 'OUT', data: Buffer.of(1), msgType: classic }
    startPeriodicCan(device, msg, 10000)
    const old = getTsUs() - 1
    device.resetStartTs()
    api.notify('task', null, msg.data, old)
    expect(errors).not.toHaveBeenCalled()
    const now = getTsUs()
    api.notify('task', null, msg.data, now)
    api.notify('task', null, msg.data, now + 10000)
    expect(errors).toHaveBeenCalledExactlyOnceWith(
      expect.any(Number),
      expect.stringContaining('listener failed')
    )
  })

  it('closes a failed receive callback without throwing into the native receiver', async () => {
    const device = adapter()
    await device.ready
    const onClose = vi.fn()
    device.event.on('close', onClose)
    device.attachCanMessage(() => {
      throw new Error('listener failed')
    })
    const receive = boa.open.mock.calls[0][6]
    expect(() => receive([frame(0x123, [1])])).not.toThrow()
    expect(onClose).toHaveBeenCalledExactlyOnceWith('ETAS receive failed: Error: listener failed')
    expect(boa.close).toHaveBeenCalledOnce()
  })

  it('routes low extended IDs separately and retains all 64 CAN FD bytes and ESI', async () => {
    const device = adapter(1, { canfd: true })
    await device.ready
    const trace: CanMessage[] = []
    device.attachCanMessage((msg) => trace.push(msg))
    const data = Array.from({ length: 64 }, (_, i) => i)
    const rx = device.readBase(0x11, fd, 500)
    boa.open.mock.calls[0][6]([frame(0x11, [0x11], 4 | 8), frame(0x11, data, 1 | 4 | 8 | 32)])
    expect((await rx).data).toEqual(Buffer.from(data))
    expect(trace[1].msgType).toEqual({ ...fd, esi: true })
    await device.writeBase(0x11, fd, Buffer.from(data))
    expect(boa.send).toHaveBeenCalledWith(1, 0x11, 1 | 4 | 8, Buffer.from(data))
  })

  it('preserves RTR DLC without displaying dummy payload bytes and keeps bus errors out of RX', async () => {
    const device = adapter()
    await device.ready
    const trace: CanMessage[] = []
    const errors = vi.spyOn(device.log, 'error').mockImplementation(() => undefined)
    device.attachCanMessage((msg) => trace.push(msg))
    await device.writeBase(1, { ...classic, remote: true }, Buffer.alloc(4))
    expect(boa.send).toHaveBeenCalledWith(1, 1, 2, Buffer.alloc(4))
    boa.open.mock.calls[0][6]([frame(1, [0, 0], 2), frame(7, [], 16), frame(7, [], 16)])
    expect(trace).toHaveLength(2)
    expect(trace[0]).toMatchObject({ dir: 'OUT', dlc: 4, data: Buffer.alloc(0) })
    expect(trace[1]).toMatchObject({ dir: 'IN', dlc: 2, data: Buffer.alloc(0) })
    expect(errors).toHaveBeenCalledOnce()
  })

  it('reports bus off even during a burst of other errors without emitting diagnostic frames', async () => {
    const device = adapter()
    await device.ready
    const trace = vi.fn()
    const errors = vi.spyOn(device.log, 'error').mockImplementation(() => undefined)
    device.attachCanMessage(trace)
    boa.open.mock.calls[0][6]([
      frame(1, [], 16),
      frame(2, [], 128),
      frame(3, [], 256),
      frame(3, [], 256)
    ])
    expect(errors.mock.calls.map(([, message]) => message)).toEqual([
      'ETAS bus error 0x1 (stuff) ETAS_1 count=1 actual=unavailable',
      'ETAS queue event 0x2',
      'ETAS bus off 0x3'
    ])
    expect(trace).not.toHaveBeenCalled()
  })

  it('reports the applied nominal timing and counts CRC independently from ACK', async () => {
    const warn = vi.spyOn(global.sysLog, 'warn')
    const requested = '1000000 bit/s SP=70% BTL=10 SJW=2 samples=3'
    const actual = '1000000 bit/s SP=70% BTL=10 SJW=2 samples=1'
    boa.getTiming.mockReturnValue({ requested, actual, adapted: true })
    const dev = adapter(1, {
      bitrate: { freq: 1000000, timeSeg1: 139, timeSeg2: 60, sjw: 2, preScaler: 1 }
    })
    await dev.ready
    const args = boa.open.mock.calls[0]
    expect(args.slice(1, 5)).toEqual([1000000, 0, 700, 0])
    expect(args[9]).toBe(2)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`requested ${requested}, actual ${actual} (OCI_WARN_PARAM_ADAPTED)`)
    )
    const errors = vi.spyOn(dev.log, 'error').mockImplementation(() => undefined)
    args[6]([
      frame(0x123, [0]),
      { ...frame(16, [], 16), errorFrameId: 0 },
      frame(16, [], 16),
      frame(4, [], 16),
      frame(16, [], 16, 2_000_001),
      frame(16, [], 16, 2_000_002)
    ])
    expect(errors.mock.calls.map(([, msg]) => msg)).toEqual([
      `ETAS bus error 0x10 (CRC) ETAS_1 ID=0x0 count=1 actual=${actual}`,
      `ETAS bus error 0x4 (ACK) ETAS_1 count=1 actual=${actual}`,
      `ETAS bus error 0x10 (CRC) ETAS_1 count=3 actual=${actual}`
    ])
    dev.close()
    expect(warn).toHaveBeenCalledWith('ETAS ETAS_1 RX=1 TX queued=0 CRC=4 ACK=1')
  })

  it('rejects an invalid classic CAN SJW and preserves FD and legacy defaults', async () => {
    const bitrate = { freq: 1000000, timeSeg1: 7, timeSeg2: 2, sjw: 3, preScaler: 1 }
    await expect(adapter(1, { bitrate }).ready).rejects.toThrow('SJW')
    expect(boa.open).not.toHaveBeenCalled()
    await adapter(1, { bitrate, canfd: true }).ready
    await adapter(2).ready
    expect(boa.open.mock.calls.map((args) => args[9])).toEqual([1, 1])
  })

  it('rejects bad handles and invalid FD configurations before attempting to open BOA', async () => {
    await expect(adapter(3).ready).rejects.toThrow('Invalid ES582 channel')
    await expect(adapter(1, { canfd: true, bitratefd: undefined }).ready).rejects.toThrow('bitrate')
    // 99.9% rounds to 100% at the BOA boundary.
    const bitrate = { freq: 500000, timeSeg1: 998, timeSeg2: 1, sjw: 1, preScaler: 1 }
    await expect(adapter(1, { bitrate }).ready).rejects.toThrow('sample point')
    expect(boa.open).not.toHaveBeenCalled()
  })

  it('rejects incompatible frames, invalid IDs and silent transmission', async () => {
    const a = adapter()
    const b = adapter(2, { canfd: true })
    const empty = Buffer.alloc(0)
    for (const invalid of [
      a.writeBase(1, fd, empty),
      a.writeBase(0x800, classic, empty),
      a.writeBase(1, classic, Buffer.alloc(9)),
      b.writeBase(1, { ...fd, remote: true }, empty),
      b.writeBase(1, { ...classic, brs: true }, empty),
      b.writeBase(0x20000000, fd, empty),
      b.writeBase(1, fd, Buffer.alloc(65))
    ]) {
      await expect(invalid).rejects.toMatchObject({ errorId: CAN_ERROR_ID.CAN_PARAM_ERROR })
    }
    const silent = adapter(1, { silent: true })
    await silent.ready
    expect(boa.open.mock.calls[2][5]).toBe(true)
    await expect(silent.writeBase(1, classic, empty)).rejects.toMatchObject({
      errorId: CAN_ERROR_ID.CAN_DRIVER_SILENT
    })
    expect(boa.send).not.toHaveBeenCalled()
  })

  it('aborts pending reads and forwards a fatal driver error only once', async () => {
    const device = adapter()
    await device.ready
    const onClose = vi.fn()
    device.event.on('close', onClose)
    await expect(device.readBase(1, classic, 5)).rejects.toMatchObject({
      errorId: CAN_ERROR_ID.CAN_READ_TIMEOUT
    })
    expect(device.event.listenerCount(device.getReadBaseId(1, classic))).toBe(0)
    const pending = device.readBase(1, classic, 500)
    const fail = boa.open.mock.calls[0][7]
    fail('USB disconnected')
    fail('duplicate error')
    await expect(pending).rejects.toThrow('USB disconnected')
    await expect(device.readBase(1, classic, 10)).rejects.toMatchObject({
      errorId: CAN_ERROR_ID.CAN_BUS_CLOSED
    })
    expect(onClose).toHaveBeenCalledExactlyOnceWith('USB disconnected')
    expect(boa.close).toHaveBeenCalledOnce()
  })

  it('closes a late native handle and never transmits after cancellation', async () => {
    let finish!: (handle: number) => void
    boa.open.mockReturnValueOnce(new Promise<number>((resolve) => (finish = resolve)))
    const device = adapter()
    const write = device.writeBase(1, classic, Buffer.of(1))
    device.close()
    await expect(device.ready).rejects.toThrow('closed')
    await expect(write).rejects.toMatchObject({ errorId: CAN_ERROR_ID.CAN_BUS_CLOSED })
    finish(33)
    await Promise.resolve()
    expect(boa.close).toHaveBeenCalledExactlyOnceWith(33)
    expect(boa.send).not.toHaveBeenCalled()
  })

  it('reports native open failures with the channel URI', async () => {
    boa.open.mockRejectedValueOnce(new Error('Channel busy'))
    await expect(adapter().ready).rejects.toThrow(`${usb}1: Channel busy`)
    expect(boa.close).not.toHaveBeenCalled()
  })

  it('identifies a driver timeout separately from user cancellation', async () => {
    vi.useFakeTimers()
    boa.enumerate.mockReturnValueOnce(new Promise(() => {}))
    boa.open.mockReturnValueOnce(new Promise(() => {}))
    const search = expect(ETAS_CAN.getValidDevices()).rejects.toThrow('BOA device search timed out')
    const opening = expect(adapter().ready).rejects.toThrow('BOA channel open timed out')
    await vi.advanceTimersByTimeAsync(10000)
    await Promise.all([search, opening])
  })

  const addr: CanAddr = {
    ...classic,
    name: 'tester',
    addrFormat: CAN_ADDR_FORMAT.NORMAL,
    addrType: CAN_ADDR_TYPE.PHYSICAL,
    SA: '0x00',
    TA: '0x01',
    AE: '',
    canIdTx: '0x7e0',
    canIdRx: '0x7e8',
    nAs: 500,
    nAr: 500,
    nBs: 500,
    nCr: 500,
    stMin: 0,
    bs: 0,
    maxWTF: 0,
    dlc: 8,
    padding: true,
    paddingValue: '0x00'
  }

  it('sends a segmented FD request when flow control arrives before send returns', async () => {
    const device = adapter(2, { canfd: true })
    await device.ready
    const tp = new CAN_TP(device)
    try {
      const receive = boa.open.mock.calls[0][6]
      boa.send.mockImplementationOnce(() => {
        receive([frame(0x7e8, [0x30, 0, 0, 0, 0, 0, 0, 0], 4 | 8)])
      })
      const request = Buffer.from('2ef19001020304050607', 'hex')
      await tp.writeTp({ ...addr, canfd: true, brs: true }, request)
      expect(boa.send.mock.calls).toEqual([
        [1, 0x7e0, 4 | 8, Buffer.from('100a2ef190010203', 'hex')],
        [1, 0x7e0, 4 | 8, Buffer.from('2104050607000000', 'hex')]
      ])
    } finally {
      tp.close(false)
    }
  })

  it('carries an ISO-TP read request and reassembles a segmented UDS response', async () => {
    const device = adapter()
    await device.ready
    const tp = new CAN_TP(device)
    const socket = new CAN_TP_SOCKET(tp, addr, { timeoutUntilResponseStart: true })
    try {
      await socket.write(Buffer.from('22f190', 'hex'))
      expect(boa.send.mock.calls[0][3]).toEqual(Buffer.from('0322f19000000000', 'hex'))
      const response = socket.read(500)
      const receive = boa.open.mock.calls[0][6]
      // Simulate an ECU that waits until the tester has sent flow control.
      boa.send.mockImplementationOnce(() => {
        setImmediate(() => receive([frame(0x7e8, [0x21, 4, 5, 6, 7, 0, 0, 0], 0, 1_000_500)]))
      })
      receive([frame(0x7e8, [0x10, 10, 0x62, 0xf1, 0x90, 1, 2, 3])])
      expect((await response).data).toEqual(Buffer.from('62f19001020304050607', 'hex'))
      expect(boa.send.mock.calls[1][3][0]).toBe(0x30)
    } finally {
      socket.close()
      tp.close(false)
    }
  })
})
