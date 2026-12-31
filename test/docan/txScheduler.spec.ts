import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CanBase } from '../../src/main/docan/base'
import {
  CAN_ADDR_FORMAT,
  CAN_ADDR_TYPE,
  CAN_ERROR_ID,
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

async function runUntil(target: number) {
  while (clock.now < target) {
    const next = Math.min(target, ...clock.alarms.values())
    expect(next).toBeGreaterThan(clock.now)
    await advance(next - clock.now)
  }
}

afterEach(() => {
  devices.splice(0).forEach(closeCanScheduler)
  vi.unstubAllGlobals()
  expect(clock.alarms.size).toBe(0)
  clock.now = 0
})

describe('CAN TX scheduling', () => {
  it('warns only when a channel crosses capacity, including padded FD and serial time', () => {
    const warn = vi.fn()
    vi.stubGlobal('sysLog', { warn })
    const { base } = setup()
    base.transportTimeUs = (_type, length) => length * 100
    const frame = { ...nm, msgType: { ...type, canfd: true, brs: true } }
    const task = startPeriodicCan(base, frame, 1200)
    expect(warn).not.toHaveBeenCalled()
    task.update(Buffer.alloc(9)) // DLC 9 occupies 12 data bytes.
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/mock.*100\.0%/))
    task.update(Buffer.alloc(16))
    const other = startPeriodicCan(base, nm, 5000)
    other.stop()
    expect(warn).toHaveBeenCalledOnce()
    task.update(Buffer.of(1))
    task.update(Buffer.alloc(16))
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('133.3%'))
  })

  it.each([0, 1])(
    'limits a 197.6%% FIFO load and shares ticks at a %i us offset',
    async (offset) => {
      const warn = vi.fn()
      vi.stubGlobal('sysLog', { warn })
      const { base, sent } = setup()
      Object.defineProperty(base, 'txConfirmation', { value: 'queued' })
      base.info.bitrate.freq = 125000
      const a = startPeriodicCan(base, nm, 1000)
      expect(warn).not.toHaveBeenCalled()
      clock.now = offset
      const b = startPeriodicCan(base, { ...nm, id: 0x511 }, 1000)
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('197.6%'))
      await runUntil(1000 + offset)
      const ordinary = writeCanFrame(base, 0x111, type, nm.data)
      const cf = writeCanFrame(base, 0x7e0, type, nm.data, {
        signal: new AbortController().signal,
        deadlineUs: 30_000
      })
      await runUntil(50_000 + offset)
      expect(sent.map((frame) => frame.id)).toContain(0x111)
      expect(sent.map((frame) => frame.id)).toContain(0x7e0)
      await Promise.all([ordinary, cf])
      const slot = frameTimeUs(base.info, type, 8)
      let available = 0
      for (const frame of sent) {
        expect(available - frame.ts).toBeLessThanOrEqual(1000)
        available = Math.max(available, frame.ts) + slot
      }
      expect(warn).toHaveBeenCalledOnce()
      b.stop()
      for (const id of [0x510, 0x511]) {
        expect(sent.filter((frame) => frame.id === id).length).toBeGreaterThan(15)
      }
      const before = sent.length
      await runUntil(60_000)
      expect(sent.slice(before).map((frame) => frame.id)).toEqual(Array(10).fill(nm.id))
      a.stop()
      a.stop()
      expect(warn).toHaveBeenCalledTimes(3)
      for (const [id, count] of [
        [0x510, 60],
        [0x511, 50]
      ]) {
        const skipped = count - sent.filter((frame) => frame.id === id).length
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(`0x${id.toString(16)} on mock skipped ${skipped} JS ticks`)
        )
      }
      expect(clock.alarms.size).toBe(0)
    }
  )

  it.each([false, true])(
    'shares overloaded ticks across async hooks (reordered=%s)',
    async (reordered) => {
      const { base, sent } = setup()
      const ids = [0x510, 0x511, 0x512, 0x513, 0x514]
      base.txPendingNode = {
        async callTxPending({ id, data }: CanMessage) {
          if (reordered && id === ids[4]) await Promise.resolve()
          return data
        }
      } as any
      for (const id of ids) startPeriodicCan(base, { ...nm, id }, 1000)
      await runUntil(100_000)
      // At 500 kbit/s the queue admits four 8-byte frames per tick.
      expect(sent).toHaveLength(400)
      const counts = ids.map((id) => sent.filter((frame) => frame.id === id).length)
      expect(Math.min(...counts)).toBeGreaterThan(0)
      if (!reordered) expect(counts).toEqual([80, 80, 80, 80, 80])
    }
  )

  it.each(['slow', 'short'])(
    'protects a skipped sender with a %s TxPending response',
    async (mode) => {
      const { base, sent } = setup()
      const ids = [0x510, 0x511, 0x512, 0x513, 0x514]
      base.txPendingNode = {
        async callTxPending({ id, data }: CanMessage) {
          if (id !== ids[4]) return data
          if (mode === 'slow') {
            return new Promise<Buffer>((resolve) => {
              clock.alarms.set(() => resolve(data), clock.now + 1100)
            })
          }
          await Promise.resolve()
          return Buffer.of(42)
        }
      } as any
      for (const id of ids) startPeriodicCan(base, { ...nm, id }, 1000)
      await runUntil(60_100)
      for (const id of ids) {
        expect(sent.filter((m) => m.id === id).length).toBeGreaterThan(10)
      }
      let available = 0
      for (const frame of sent) {
        const slot = frameTimeUs(base.info, type, frame.data.length)
        expect(available - frame.ts).toBeLessThanOrEqual(3 * slot)
        available = Math.max(available, frame.ts) + slot
      }
    }
  )

  it('does not reserve every slot for a skipped sender whose hook stops responding', async () => {
    const { base, sent } = setup()
    base.info.bitrate.freq = 125000
    const stalled = new Set<number>()
    base.txPendingNode = {
      async callTxPending({ id, data }: CanMessage) {
        if (stalled.has(id)) return new Promise<Buffer>(() => {})
        return data
      }
    } as any
    const ids = [nm.id, 0x511]
    for (const id of ids) startPeriodicCan(base, { ...nm, id }, 1000)
    await runUntil(2000)
    for (const id of ids) {
      if (!sent.some((m) => m.ts === 2000 && m.id === id)) stalled.add(id)
    }
    expect(stalled.size).toBe(1)
    await runUntil(20_000)
    expect(sent.filter((m) => m.ts > 3000)).toHaveLength(17)
  })

  it('gives both classes a turn just below capacity without exceeding the FIFO lead', async () => {
    const { base, sent } = setup()
    Object.defineProperty(base, 'txConfirmation', { value: 'queued' })
    base.info.bitrate.freq = 125000
    const task = startPeriodicCan(base, nm, 1000)
    await advance(1000)
    const cf = writeCanFrame(base, 0x7e0, type, nm.data, {
      signal: new AbortController().signal,
      deadlineUs: 40_000
    })
    const ordinary = writeCanFrame(base, 0x111, type, nm.data)
    await runUntil(35_000)
    expect(sent.filter((m) => m.id !== nm.id).map((m) => m.id)).toEqual([0x111, 0x7e0])
    await Promise.all([cf, ordinary])
    let available = 0
    for (const frame of sent) {
      if (frame.id !== nm.id) expect(available - frame.ts).toBeLessThanOrEqual(1000)
      available = Math.max(available, frame.ts) + frameTimeUs(base.info, type, 8)
    }
    task.stop()
  })

  it('discards excess native queue estimates after recovery without counting JS skips', async () => {
    const warn = vi.fn()
    vi.stubGlobal('sysLog', { warn })
    const { base, sent } = setup()
    Object.defineProperty(base, 'txConfirmation', { value: 'queued' })
    base.info.bitrate.freq = 125000
    base.startPeriodSend = (frame) => String(frame.id)
    base.changePeriodData = vi.fn()
    base.stopPeriodSend = vi.fn()
    base.getPeriodDelayUs = () => 1000 - (clock.now % 1000)
    const a = startPeriodicCan(base, nm, 1000)
    const b = startPeriodicCan(base, { ...nm, id: 0x511 }, 1000)
    // Refresh projected deadlines as other scripts attach and detach.
    for (let tick = 1; tick <= 100; tick++) {
      clock.now = tick * 1000
      refreshCanTxHook(base)
    }
    b.stop()
    const next = writeCanFrame(base, 0x111, type, nm.data)
    await runUntil(115_000)
    expect(sent.map((frame) => frame.id)).toEqual([0x111])
    await next
    a.stop()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('expires ordinary requests behind a stalled driver and preserves the in-flight result', async () => {
    const { base, sent } = setup()
    base.startPeriodSend = () => 'native'
    base.changePeriodData = vi.fn()
    base.stopPeriodSend = vi.fn()
    const task = startPeriodicCan(base, nm, 200_000)
    let ack!: (ts: number) => void
    const original = base.writeBase
    base.writeBase = () =>
      new Promise<number>((resolve) => {
        ack = resolve
      })
    const inFlight = writeCanFrame(base, 1, type, nm.data)
    base.writeBase = original
    const first = writeCanFrame(base, 2, type, nm.data)
    const result = expect(first).rejects.toMatchObject({ errorId: CAN_ERROR_ID.CAN_WRITE_TIMEOUT })
    const diagnostic = writeCanFrame(base, 3, type, nm.data, {
      signal: new AbortController().signal,
      deadlineUs: 80_000
    })
    await advance(10_000)
    const last = writeCanFrame(base, 4, type, nm.data)
    expect([...clock.alarms.values()]).toEqual([50_000])
    await advance(40_000)
    await result
    expect([...clock.alarms.values()]).toEqual([60_000])
    ack(1)
    await Promise.all([inFlight, diagnostic, last])
    expect(sent.map((m) => m.id)).toEqual([3, 4])
    task.stop()
  })

  it('paces still-valid traffic after stopping overloaded tasks without replaying expired writes', async () => {
    const { base, sent } = setup()
    Object.defineProperty(base, 'txConfirmation', { value: 'queued' })
    base.info.bitrate.freq = 125000
    const tasks = [nm.id, 0x511].map((id) => startPeriodicCan(base, { ...nm, id }, 1000))
    await advance(1000)
    const expired = expect(
      writeCanFrame(base, 1, type, nm.data, { deadlineUs: 1500 })
    ).rejects.toMatchObject({ errorId: CAN_ERROR_ID.CAN_WRITE_TIMEOUT })
    const pending = Array.from({ length: 8 }, (_, i) => writeCanFrame(base, 2 + i, type, nm.data))
    clock.now = 1600
    tasks.forEach((task) => task.stop())
    await advance(0)
    await expired
    expect(sent).toHaveLength(2)
    await runUntil(15_000)
    await Promise.all(pending)
    expect(sent.slice(2).map((frame) => frame.id)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
    expect(sent.at(-1)!.ts - sent[2].ts).toBeGreaterThan(5000)
  })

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

  it('coalesces ticks into the live deadline when TxPending takes longer than the period', async () => {
    const { base, sent } = setup()
    const writes = vi.spyOn(base, 'writeBase')
    let finish!: (data: Buffer) => void
    const hook = vi.fn(
      () =>
        new Promise<Buffer>((resolve) => {
          finish = resolve
        })
    )
    base.txPendingNode = { callTxPending: hook } as any
    startPeriodicCan(base, nm, 10_000)
    for (let i = 0; i < 4; i++) {
      await runUntil(21_000 + i * 20_000)
      finish(Buffer.of(i))
      await advance(0)
    }
    expect(hook).toHaveBeenCalledTimes(4)
    expect(sent.map((m) => m.data[0])).toEqual([0, 1, 2, 3])
    expect(writes.mock.calls.map((call) => call[3]?.deadlineUs)).toEqual([
      30_000, 50_000, 70_000, 90_000
    ])
  })

  it('coalesces an overdue alarm even when the hook completes before the wake callback', async () => {
    const { base, sent } = setup()
    let finish!: (data: Buffer) => void
    base.txPendingNode = {
      callTxPending: () =>
        new Promise<Buffer>((resolve) => {
          finish = resolve
        })
    } as any
    startPeriodicCan(base, nm, 10_000)
    await advance(10_000)
    clock.now = 32_000
    finish(Buffer.of(1))
    await Promise.resolve()
    await advance(0)
    expect(sent).toHaveLength(1)
    expect([...clock.alarms.values()]).toEqual([40_000])
  })

  it('discards hook results superseded by a payload edit or stop', async () => {
    const { base, sent } = setup()
    let finish!: () => void
    base.txPendingNode = {
      callTxPending: ({ data }: CanMessage) =>
        new Promise<Buffer>((resolve) => {
          finish = () => resolve(data)
        })
    } as any
    const task = startPeriodicCan(base, nm, 10_000)
    await advance(10_000)
    task.update(Buffer.of(42))
    finish()
    await advance(0)
    await advance(10_000)
    // Reapplying identical bytes must not invalidate an ongoing script hook.
    task.update(Buffer.of(42))
    finish()
    await advance(0)
    await advance(10_000)
    task.stop()
    finish()
    await advance(0)
    expect(sent.map((m) => m.data[0])).toEqual([42])
  })

  it('ignores a late hook after switching owners and back while a new call is pending', async () => {
    const { base, sent } = setup()
    const pending: ((data: Buffer) => void)[] = []
    const owner = {
      callTxPending: () => new Promise<Buffer>((resolve) => pending.push(resolve))
    } as any
    base.txPendingNode = owner
    startPeriodicCan(base, nm, 1000)
    await advance(1000)
    base.txPendingNode = undefined
    refreshCanTxHook(base)
    base.txPendingNode = owner
    refreshCanTxHook(base)
    await advance(1000)
    expect(pending).toHaveLength(2)
    pending[0](Buffer.of(1))
    await advance(0)
    await advance(1000)
    expect(pending).toHaveLength(2)
    pending[1](Buffer.of(2))
    await advance(0)
    expect(sent.map((m) => m.data[0])).toEqual([2])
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
