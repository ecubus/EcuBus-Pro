import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanBase } from '../../src/main/docan/base'
import {
  CAN_ADDR_FORMAT,
  CAN_ADDR_TYPE,
  CAN_ID_TYPE,
  type CanAddr,
  type CanMessage,
  type CanMsgType
} from '../../src/main/share/can'
import { CAN_TP, TP_ERROR_ID } from '../../src/main/docan/cantp'
import { PeriodicStopError, recordPeriodicStopError } from '../../src/main/docan/nativePeriod'
import {
  closeCanScheduler,
  frameTimeUs,
  refreshCanTxHook,
  startPeriodicCan,
  writeCanFrame
} from '../../src/main/docan/txScheduler'

const clock = vi.hoisted(() => ({ now: 0, alarms: new Map<() => void, number>() }))
vi.mock('../../src/main/share/can', async (original) => ({
  ...(await original<typeof import('../../src/main/share/can')>()),
  getTsUs: () => clock.now
}))
vi.mock('../../src/main/docan/build/Release/can_timer.node', () => ({
  default: {
    CanAlarm: class {
      constructor(private callback: () => void) {}
      arm(us: number) {
        clock.alarms.set(this.callback, clock.now + us)
      }
      close() {
        clock.alarms.delete(this.callback)
      }
    }
  }
}))

const type: CanMsgType = { idType: CAN_ID_TYPE.STANDARD, brs: false, remote: false, canfd: false }
const nm: CanMessage = { id: 0x510, msgType: type, dir: 'OUT', data: Buffer.alloc(8) }
const devices: CanBase[] = []

function setup() {
  const sent: { id: number; data: Buffer; ts: number }[] = []
  const event = new EventEmitter()
  const base = {
    event,
    info: { canfd: true, name: 'mock', bitrate: { freq: 500000 }, bitratefd: { freq: 2000000 } },
    setOption() {},
    getReadBaseId: (id: number) => String(id),
    writeBase(id: number, _type: CanMsgType, data: Buffer) {
      sent.push({ id, data, ts: clock.now })
      if ((data[0] & 0xf0) === 0x10 && id === 0x7e0) {
        event.emit(String(0x7e8), { ts: clock.now, data: Buffer.from([0x30, 0, 0]) })
      }
      return Promise.resolve(clock.now)
    }
  } as unknown as CanBase
  devices.push(base)
  return { base, sent }
}

async function advance(us: number) {
  clock.now += us
  for (const [callback, due] of [...clock.alarms]) {
    if (due <= clock.now) {
      clock.alarms.delete(callback)
      callback()
    }
  }
  await new Promise<void>((resolve) => setImmediate(resolve))
}

afterEach(() => {
  devices.splice(0).forEach(closeCanScheduler)
  expect(clock.alarms.size).toBe(0)
  clock.now = 0
})

describe('CAN TX scheduling', () => {
  it('uses one alarm, dispatches the earliest deadline first and skips missed ticks without drift', async () => {
    const { base, sent } = setup()
    const other = startPeriodicCan(base, { ...nm, id: 1 }, 5000)
    const task = startPeriodicCan(base, nm, 2500)
    const update = Buffer.from([0xaa])
    task.update(update)
    update[0] = 0
    expect(clock.alarms.size).toBe(1)
    await advance(8400)
    expect(sent.map((m) => m.id)).toEqual([nm.id, 1])
    expect(sent[0].data[0]).toBe(0xaa)
    await advance(1599)
    expect(sent).toHaveLength(2)
    await advance(1)
    expect(sent).toHaveLength(4)
    other.stop()
    task.stop()
    task.stop()
    expect(() => task.update(update)).toThrow(/stopped/)
    expect(clock.alarms.size).toBe(0)
  })

  it('uses native deadlines, only holds a frame near the tick, and preserves TxPending hooks', async () => {
    const { base, sent } = setup()
    base.startPeriodSend = vi.fn(() => 'native')
    base.stopPeriodSend = vi.fn()
    base.changePeriodData = vi.fn()
    base.getPeriodDelayUs = () => 12500 - clock.now
    const task = startPeriodicCan(base, nm, 12500)
    expect(base.startPeriodSend).toHaveBeenCalledWith(nm, 12.5)
    task.update(Buffer.of(0xab))
    expect(base.changePeriodData).toHaveBeenCalledWith('native', Buffer.of(0xab))
    await writeCanFrame(base, 1, type, nm.data)
    expect(clock.alarms.size).toBe(0)
    clock.now = 12400
    const held = writeCanFrame(base, 2, type, nm.data)
    expect(sent.map((m) => m.id)).toEqual([1])
    base.txPendingNode = { callTxPending: async () => Buffer.of(42) } as any
    refreshCanTxHook(base)
    expect(base.stopPeriodSend).toHaveBeenCalledOnce()
    await advance(100)
    await held
    expect(sent.map((m) => m.id)).toEqual([1, nm.id, 2])
    expect(sent[1].data).toEqual(Buffer.of(42))
    base.txPendingNode = undefined
    refreshCanTxHook(base)
    expect(base.startPeriodSend).toHaveBeenCalledTimes(2)
    task.stop()
  })

  it('does not start a duplicate sender if the board cannot confirm shutdown', async () => {
    const { base, sent } = setup()
    base.startPeriodSend = () => 'native'
    base.stopPeriodSend = () => false
    base.changePeriodData = vi.fn()
    const task = startPeriodicCan(base, nm, 1000)
    base.txPendingNode = { callTxPending: async () => Buffer.of(42) } as any
    refreshCanTxHook(base)
    await advance(1000)
    expect(sent).toHaveLength(0)
    expect(() => task.update(Buffer.of(1))).toThrow(PeriodicStopError)
    expect(() => task.stop()).toThrow(PeriodicStopError)
    expect(() => startPeriodicCan(base, nm, 1000)).toThrow(PeriodicStopError)
  })

  it.each(['false', 'throw'])('remembers a failed stop (%s) after scheduler disposal', (mode) => {
    const { base } = setup()
    base.startPeriodSend = vi.fn(() => 'native')
    base.changePeriodData = vi.fn()
    base.stopPeriodSend = vi.fn().mockImplementationOnce(() => {
      if (mode === 'throw') throw new Error('device disconnected')
      return false
    })
    const task = startPeriodicCan(base, nm, 1000)
    expect(() => task.stop()).toThrow(/0x510.*reopen/)
    expect(() => task.stop()).toThrow(PeriodicStopError)
    expect(() => task.update(Buffer.of(2))).toThrow(PeriodicStopError)
    expect(() => startPeriodicCan(base, nm, 1000)).toThrow(PeriodicStopError)
    expect(base.stopPeriodSend).toHaveBeenCalledOnce()
    expect(base.startPeriodSend).toHaveBeenCalledOnce()

    const extended = { ...type, idType: CAN_ID_TYPE.EXTENDED }
    startPeriodicCan(base, { ...nm, msgType: extended }, 1000).stop()
    startPeriodicCan(base, { ...nm, id: 0x511 }, 1000).stop()
    expect(base.stopPeriodSend).toHaveBeenCalledTimes(3)
    closeCanScheduler(base)
    startPeriodicCan(setup().base, nm, 1000).stop()
  })

  it('does not resume software transmission when enabling a native buffer leaves it active', async () => {
    const { base, sent } = setup()
    base.txPendingNode = { callTxPending: async () => Buffer.of(42) } as any
    base.startPeriodSend = () => {
      throw recordPeriodicStopError(base, nm)
    }
    base.changePeriodData = vi.fn()
    base.stopPeriodSend = vi.fn()
    const task = startPeriodicCan(base, nm, 1000)
    base.txPendingNode = undefined
    refreshCanTxHook(base)
    await advance(1000)
    expect(sent).toHaveLength(0)
    expect(() => task.stop()).toThrow(PeriodicStopError)
    expect(() => startPeriodicCan(base, nm, 1000)).toThrow(PeriodicStopError)
  })

  it('closes remaining native tasks and rejects pending writes despite a failed stop', async () => {
    const { base } = setup()
    base.startPeriodSend = (frame) => String(frame.id)
    base.changePeriodData = vi.fn()
    base.stopPeriodSend = vi.fn((id) => id !== String(nm.id))
    base.writeBase = vi.fn(() => new Promise<number>(() => {}))
    const task = startPeriodicCan(base, nm, 1000)
    startPeriodicCan(base, { ...nm, id: 0x511 }, 1000)
    const pending = [1, 2].map((id) => writeCanFrame(base, id, type, nm.data))
    closeCanScheduler(base)
    expect(() => task.stop()).toThrow(PeriodicStopError)
    expect(base.stopPeriodSend).toHaveBeenCalledTimes(2)
    expect(base.writeBase).toHaveBeenCalledOnce()
    for (const write of pending) await expect(write).rejects.toThrow()
  })

  it('checks adjacent native deadlines without polling the SDK for each download frame', async () => {
    const { base, sent } = setup()
    base.startPeriodSend = (frame) => String(frame.id)
    base.stopPeriodSend = vi.fn()
    base.changePeriodData = vi.fn()
    const delay = vi.fn((id: string) => {
      const phase = id === String(nm.id) ? 0 : 125
      return 4000 - ((clock.now - phase) % 4000)
    })
    base.getPeriodDelayUs = delay
    startPeriodicCan(base, nm, 4000)
    clock.now = 125
    startPeriodicCan(base, { ...nm, id: 0x502 }, 4000)
    const signal = new AbortController().signal
    for (let i = 0; i < 8; i++) {
      await writeCanFrame(base, 0x7e0, type, nm.data, undefined, signal)
      clock.now += 300
    }
    expect(delay).toHaveBeenCalledTimes(2)
    expect(clock.alarms.size).toBe(0)
    clock.now = 3970
    const cf = writeCanFrame(base, 0x7e0, type, nm.data, undefined, signal)
    await advance(30)
    expect(sent).toHaveLength(8)
    await advance(125)
    await cf
    expect(sent[8].ts).toBe(4125)
    expect(delay).toHaveBeenCalledTimes(4)
    expect(clock.alarms.size).toBe(0)
  })

  it('bounds the wait for a download when no complete frame fits between periodic frames', async () => {
    const { base, sent } = setup()
    // The periodic frame takes just under 1 ms, leaving no full CF slot.
    base.info.bitrate.freq = 125000
    startPeriodicCan(base, nm, 1000)
    clock.now = 900
    const signal = new AbortController().signal
    const cf = writeCanFrame(base, 0x7e0, type, nm.data, undefined, signal)
    const slot = frameTimeUs(base.info, type, 8)
    for (let i = 0; !sent.some((msg) => msg.id === 0x7e0) && i < 10; i++) {
      await advance(Math.min(...clock.alarms.values()) - clock.now)
    }
    expect(sent.filter((msg) => msg.id === nm.id).length).toBeGreaterThan(1)
    expect(sent.at(-1)?.id).toBe(0x7e0)
    expect(await cf).toBeLessThanOrEqual(900 + slot * 4)
  })

  it('includes flow control and the transport time when calculating whether a frame fits', async () => {
    const { base, sent } = setup()
    base.transportTimeUs = vi.fn(() => 400)
    startPeriodicCan(base, nm, 2000)
    clock.now = 1300
    await writeCanFrame(base, 0x701, type, Buffer.of(0x30, 0, 0), { kind: 'flowControl' })
    const cf = writeCanFrame(base, 0x7e0, type, nm.data, undefined, new AbortController().signal)
    expect(sent.map((m) => m.id)).toEqual([0x701])
    await advance(700)
    await cf
    expect(sent.map((m) => m.id)).toEqual([0x701, nm.id, 0x7e0])
  })

  it('never queues an unbounded burst when a write is slow', async () => {
    const { base } = setup()
    let ack!: (n: number) => void
    base.writeBase = vi.fn(
      () =>
        new Promise<number>((r) => {
          ack = r
        })
    )
    startPeriodicCan(base, nm, 1000)
    await advance(1000)
    await advance(1000)
    expect(base.writeBase).toHaveBeenCalledOnce()
    ack(1)
    await advance(1000)
    await advance(1000)
    expect(base.writeBase).toHaveBeenCalledTimes(2)
    ack(2)
  })

  it('reserves a bounded slot for a pending NM hook and shares ordinary and diagnostic traffic', async () => {
    const { base, sent } = setup()
    let finish!: (value: Buffer) => void
    base.txPendingNode = {
      callTxPending: () =>
        new Promise<Buffer>((resolve) => {
          finish = resolve
        })
    } as any
    startPeriodicCan(base, nm, 10000)
    await advance(9900)
    const signal = new AbortController().signal
    const cf = writeCanFrame(base, 0x7e0, type, nm.data, undefined, signal)
    const first = writeCanFrame(base, 1, type, nm.data)
    const second = writeCanFrame(base, 2, type, nm.data)
    await advance(100)
    await advance(30)
    expect(sent).toHaveLength(0)
    finish(Buffer.of(1))
    await advance(0)
    await advance(frameTimeUs(base.info, type, 8))
    await Promise.all([cf, first, second])
    expect(sent.map((frame) => frame.id)).toEqual([nm.id, 1, 0x7e0, 2])
  })

  it('cancels a guarded ISO-TP write when N_As expires', async () => {
    const { base, sent } = setup()
    startPeriodicCan(base, nm, 10000)
    const tp = new CAN_TP(base)
    clock.now = 9990
    const addr = {
      ...type,
      canIdTx: '0x7e0',
      addrFormat: CAN_ADDR_FORMAT.NORMAL,
      nAs: 5
    } as CanAddr
    await expect(tp.sendCanFrame(addr, Buffer.of(0x21))).rejects.toThrow(/N_TIMEOUT_A/)
    await advance(1000)
    expect(sent.map((frame) => frame.id)).toEqual([nm.id])
    tp.close(false)
  })

  it('drops overdue diagnostic frames when the scheduler wakes before the timeout callback', async () => {
    const { base, sent } = setup()
    startPeriodicCan(base, nm, 10000)
    const tp = new CAN_TP(base)
    clock.now = 9990
    const addr = {
      ...type,
      canIdTx: '0x7e0',
      addrFormat: CAN_ADDR_FORMAT.NORMAL,
      nAs: 100
    } as CanAddr
    const expired = expect(tp.sendCanFrame(addr, Buffer.of(0x21))).rejects.toMatchObject({
      errorId: TP_ERROR_ID.TP_TIMEOUT_A
    })
    await advance(100_000)
    await expired
    await advance(1000)
    await writeCanFrame(base, 2, type, nm.data)
    expect(sent.map((frame) => frame.id)).toEqual([nm.id, nm.id, 2])
    tp.close(false)
  })

  it.each([false, true])(
    'interleaves NM through a 4095-byte BS=0 STmin=0 queued transfer, FD=%s',
    async (canfd) => {
      const { base, sent } = setup()
      Object.defineProperty(base, 'txConfirmation', { value: 'queued' })
      const addr: CanAddr = {
        ...type,
        canfd,
        brs: canfd,
        dlc: canfd ? 15 : 8,
        addrFormat: CAN_ADDR_FORMAT.NORMAL,
        addrType: CAN_ADDR_TYPE.PHYSICAL,
        SA: '',
        TA: '',
        AE: '',
        canIdTx: '0x7e0',
        canIdRx: '0x7e8',
        name: 'download',
        nAs: 1000,
        nAr: 1000,
        nBs: 1000,
        nCr: 1000,
        stMin: 0,
        bs: 0,
        maxWTF: 0,
        padding: true,
        paddingValue: '0x00'
      }
      const tp = new CAN_TP(base)
      const payload = Buffer.alloc(4095, 0x5a)
      payload[0] = 0x36
      startPeriodicCan(base, nm, 10000)
      let done = false
      const transfer = tp.writeTp(addr, payload).then(() => {
        done = true
      })
      // Drain the FF acknowledgement and synchronous flow control before
      // advancing to the first pending CAN wire slot.
      await advance(0)
      for (let i = 0; !done && i < 1400; i++) {
        await advance(Math.min(...clock.alarms.values()) - clock.now)
      }
      await transfer
      const frames = sent.filter((m) => m.id === 0x7e0)
      const ticks = sent.filter((m) => m.id === nm.id)
      expect(ticks.length).toBeGreaterThan(0)
      ticks.forEach((m, i) => expect(m.ts).toBe(10000 * (i + 1)))
      expect(frames.length).toBe(canfd ? 66 : 586)
      expect(
        Buffer.concat(frames.map((m, i) => m.data.subarray(i ? 1 : 2))).subarray(0, 4095)
      ).toEqual(payload)
      frames.slice(1).forEach((m, i) => expect(m.data[0]).toBe(0x20 | ((i + 1) & 15)))
      const wire = frameTimeUs(base.info, addr, canfd ? 64 : 8)
      // A FIFO adapter serializes the frames. Check modeled on-bus starts
      // as well as the host timestamps so queue growth cannot go unnoticed.
      let available = 0
      for (const frame of sent) {
        const isNm = frame.id === nm.id
        if (isNm) expect(available).toBeLessThanOrEqual(frame.ts)
        available = Math.max(frame.ts, available) + (isNm ? frameTimeUs(base.info, type, 8) : wire)
      }
      expect(clock.now).toBeLessThan(frames.length * wire * 1.1)
      tp.close(false)
    }
  )

  it('does not submit deferred frames after cancellation or close, even on another channel tick', async () => {
    const { base, sent } = setup()
    const second = setup()
    startPeriodicCan(base, nm, 1000)
    clock.now = 900
    const controller = new AbortController()
    const blocked = writeCanFrame(base, 2, type, nm.data, undefined, controller.signal)
    await writeCanFrame(second.base, 2, type, nm.data)
    expect(second.sent).toHaveLength(1)
    controller.abort()
    await expect(blocked).rejects.toThrow()
    const closing = writeCanFrame(base, 3, type, nm.data)
    closeCanScheduler(base)
    await expect(closing).rejects.toThrow()
    await advance(2000)
    expect(sent).toHaveLength(0)
  })

  it('applies the deadline to every frame and releases the queue when the last period stops', async () => {
    const { base, sent } = setup()
    Object.defineProperty(base, 'txConfirmation', { value: 'queued' })
    expect(() => startPeriodicCan(base, nm, 999)).toThrow()
    expect(() => startPeriodicCan(base, { ...nm, id: 0x800 }, 1000)).toThrow()
    expect(() => startPeriodicCan(base, { ...nm, data: Buffer.alloc(9) }, 1000)).toThrow()
    const fd = { ...nm, msgType: { ...type, canfd: true }, data: Buffer.alloc(9) }
    const task = startPeriodicCan(base, fd, 1000)
    clock.now = 950
    const pending = [1, 2, 3, 4, 5].map((id) => writeCanFrame(base, id, type, nm.data))
    expect(sent).toHaveLength(0)
    await advance(50)
    expect(sent[0].data).toHaveLength(12)
    expect(sent.map((m) => m.id)).toEqual([nm.id, 1, 2])
    task.stop()
    await Promise.all(pending)
    expect(sent.map((m) => m.id)).toEqual([nm.id, 1, 2, 3, 4, 5])
    expect(clock.alarms.size).toBe(0)
    await Promise.all([6, 7, 8].map((id) => writeCanFrame(base, id, type, nm.data)))
    expect(sent).toHaveLength(9)
  })
})
