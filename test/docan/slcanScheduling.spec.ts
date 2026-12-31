import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAN_TP, TP_ERROR_ID } from '../../src/main/docan/cantp'
import { SLCAN_CAN } from '../../src/main/docan/slcan'
import { startPeriodicCan } from '../../src/main/docan/txScheduler'
import * as can from '../../src/main/share/can'
import { CAN_ADDR_FORMAT, CAN_ADDR_TYPE, CAN_ID_TYPE, type CanAddr } from '../../src/main/share/can'

const writes = vi.hoisted(() => [] as string[])
const drainPort = vi.hoisted(() => vi.fn((done: () => void) => done()))
vi.mock('../../src/main/docan/build/Release/can_timer.node', () => ({
  default: {
    CanAlarm: class {
      private timer?: NodeJS.Timeout
      constructor(private wake: () => void) {}
      arm(us: number) {
        this.close()
        this.timer = setTimeout(this.wake, Math.ceil(us / 1000))
      }
      close() {
        clearTimeout(this.timer)
      }
    }
  }
}))
vi.mock('serialport', () => ({
  SerialPort: class {
    static async list() {
      return []
    }
    on() {}
    write(line: string, done?: () => void) {
      if (done) writes.push(line.slice(1, 4))
      done?.()
    }
    drain(done: () => void) {
      drainPort(done)
    }
    close() {}
    flush() {}
  }
}))

const type = { idType: CAN_ID_TYPE.STANDARD, canfd: false, remote: false, brs: false }
const addr: CanAddr = {
  ...type,
  name: 'tester',
  addrFormat: CAN_ADDR_FORMAT.NORMAL,
  addrType: CAN_ADDR_TYPE.PHYSICAL,
  SA: '',
  TA: '',
  AE: '',
  canIdTx: '0x7e0',
  canIdRx: '0x7e8',
  nAs: 1000,
  nAr: 1000,
  nBs: 1000,
  nCr: 1000,
  stMin: 0,
  bs: 0,
  maxWTF: 0,
  dlc: 8,
  padding: false,
  paddingValue: '0'
}

function createBase() {
  writes.length = 0
  return new SLCAN_CAN({
    id: 'slcan',
    handle: 'mock',
    vendor: 'slcan',
    name: 'slcan',
    canfd: false,
    bitrate: { freq: 500000, timeSeg1: 15, timeSeg2: 4, sjw: 1, preScaler: 1 }
  })
}

async function holdSerialWrite(base: SLCAN_CAN, deadlineUs?: number) {
  const blocked = new Promise<() => void>((resolve) => {
    drainPort.mockImplementationOnce((done) => resolve(done))
  })
  const pending = base.writeBase(0x100, type, Buffer.of(1), { deadlineUs })
  return { pending, resume: await blocked }
}

describe('SLCAN queue deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'hrtime'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('discards stopped and expired periodic writes without reporting a CAN error', async () => {
    const base = createBase()
    const { pending, resume } = await holdSerialWrite(base)
    const submit = vi.spyOn(base, 'writeBase')
    const error = vi.spyOn(base.log, 'error')
    try {
      const frame: can.CanMessage = { id: 0x510, data: Buffer.of(1), msgType: type, dir: 'OUT' }
      const running = startPeriodicCan(base, frame, 10_000)
      const stopped = startPeriodicCan(base, { ...frame, id: 0x511 }, 15_000)
      vi.advanceTimersByTime(15)
      expect(submit.mock.calls.map(([id]) => id)).toEqual([0x510, 0x511])
      stopped.stop()
      // At 21 ms only the 10 ms task's first write has expired. The other must be cancelled.
      vi.advanceTimersByTime(6)
      resume()
      await Promise.all([pending, base.writeBase(0x101, type, Buffer.of(2))])
      expect(writes).toEqual(['100', '101'])
      await vi.advanceTimersByTimeAsync(9)
      expect(writes).toEqual(['100', '101', '510'])
      running.stop()
      expect(error).not.toHaveBeenCalled()
    } finally {
      resume()
      base.close()
      submit.mockRestore()
      error.mockRestore()
    }
  })

  it('expires behind a stalled drain using only the remaining scheduler budget', async () => {
    const base = createBase()
    const { pending, resume } = await holdSerialWrite(base)
    try {
      const deadlineUs = can.getTsUs() + 50_000
      vi.advanceTimersByTime(42)
      const expired = base.writeBase(0x501, type, Buffer.of(1), { deadlineUs })
      const direct = base.writeBase(0x502, type, Buffer.of(2))
      vi.advanceTimersByTime(7)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(1)
      await expect(expired).rejects.toMatchObject({ errorId: can.CAN_ERROR_ID.CAN_WRITE_TIMEOUT })
      expect(writes).toEqual(['100'])
      resume()
      await Promise.all([pending, direct, base.writeBase(0x503, type, Buffer.of(3))])
      expect(writes).toEqual(['100', '502', '503'])
    } finally {
      resume()
      base.close()
    }
  })

  it('stops timing a frame once the serial driver owns it, even during a slow drain', async () => {
    const base = createBase()
    const { pending, resume } = await holdSerialWrite(base, can.getTsUs() + 50_000)
    try {
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(100)
      resume()
      await expect(pending).resolves.toBeTypeOf('number')
      expect(writes).toEqual(['100'])
    } finally {
      resume()
      base.close()
    }
  })

  it('clears the ordinary wait timer when the channel closes', async () => {
    const base = createBase()
    const { pending, resume } = await holdSerialWrite(base)
    try {
      const queued = base.writeBase(0x501, type, Buffer.of(1), {
        deadlineUs: can.getTsUs() + 50_000
      })
      expect(vi.getTimerCount()).toBe(1)
      base.close()
      await expect(queued).rejects.toMatchObject({ errorId: can.CAN_ERROR_ID.CAN_BUS_CLOSED })
      expect(vi.getTimerCount()).toBe(0)
      resume()
      await pending
      expect(writes).toEqual(['100'])
    } finally {
      resume()
      base.close()
    }
  })
})

it('keeps SLCAN writes serialized, with flow control and due periods ahead of queued data', async () => {
  const base = createBase()
  const data = Buffer.of(0)
  try {
    expect(base.transportTimeUs(type, 8)).toBe(220)
    expect(base.transportTimeUs({ ...type, canfd: true }, 64)).toBe(1340)
    expect(base.transportTimeUs({ ...type, remote: true }, 8)).toBe(60)
    await Promise.all([
      base.writeBase(0x101, type, data),
      base.writeBase(0x102, type, data),
      base.writeBase(0x510, type, data, { kind: 'periodic' }),
      base.writeBase(0x701, type, data, { kind: 'flowControl' })
    ])
    expect(writes).toEqual(['701', '510', '101', '102'])
    const { signal } = new AbortController()
    const pending = base.writeBase(0x500, type, data, { signal })
    base.close()
    await expect(pending).rejects.toThrow(/closed/)
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  } finally {
    base.close()
  }
})

it.each([false, true])(
  'discards ISO-TP frames that expire in the serial queue (periodic scheduler=%s)',
  async (periodic) => {
    const base = createBase()
    const tp = new CAN_TP(base)
    const task = periodic
      ? startPeriodicCan(
          base,
          { id: 0x510, data: Buffer.alloc(8), msgType: type, dir: 'OUT' },
          60_000_000
        )
      : undefined
    const { pending, resume } = await holdSerialWrite(base)
    try {
      const data = tp.sendCanFrame({ ...addr, nAs: 10 }, Buffer.of(0x21, 1))
      const fc = tp.sendFC({ ...addr, canIdTx: '0x7e8', nAr: 10 }, 0, false)
      await Promise.all([
        expect(data).rejects.toMatchObject({ errorId: TP_ERROR_ID.TP_TIMEOUT_A }),
        expect(fc).rejects.toMatchObject({ errorId: TP_ERROR_ID.TP_TIMEOUT_A })
      ])
      expect(writes).toEqual(['100'])
      const next = tp.sendCanFrame({ ...addr, canIdTx: '0x7e1' }, Buffer.of(1))
      resume()
      await Promise.all([pending, next])
      expect(writes).toEqual(['100', '7e1'])
    } finally {
      resume()
      task?.stop()
      tp.close()
    }
  }
)

it('checks the deadline at serial dispatch even before the timeout callback runs', async () => {
  const base = createBase()
  const tp = new CAN_TP(base)
  const { pending, resume } = await holdSerialWrite(base)
  const start = can.getTsUs()
  const now = vi.spyOn(can, 'getTsUs').mockReturnValue(start)
  try {
    const data = tp.sendCanFrame(addr, Buffer.of(0x21, 1))
    const fc = tp.sendFC(addr, 0, false)
    // The serial drain completes in a microtask before timers get another turn.
    now.mockReturnValue(start + 1_000_001)
    resume()
    await Promise.all([
      pending,
      expect(data).rejects.toMatchObject({ errorId: TP_ERROR_ID.TP_TIMEOUT_A }),
      expect(fc).rejects.toMatchObject({ errorId: TP_ERROR_ID.TP_TIMEOUT_A })
    ])
    await tp.sendCanFrame({ ...addr, canIdTx: '0x7e1' }, Buffer.of(1))
    expect(writes).toEqual(['100', '7e1'])
  } finally {
    now.mockRestore()
    tp.close()
  }
})

it('cancels queued data and flow control on TP shutdown without closing the shared channel', async () => {
  const base = createBase()
  const tp = new CAN_TP(base)
  const { pending, resume } = await holdSerialWrite(base)
  try {
    const data = tp.sendCanFrame(addr, Buffer.of(0x21, 1))
    const fc = tp.sendFC(addr, 0, false)
    tp.close(false)
    await Promise.all([
      expect(data).rejects.toMatchObject({ errorId: TP_ERROR_ID.TP_BUS_CLOSED }),
      expect(fc).rejects.toMatchObject({ errorId: TP_ERROR_ID.TP_BUS_CLOSED })
    ])
    resume()
    await Promise.all([pending, base.writeBase(0x111, type, Buffer.of(1))])
    expect(writes).toEqual(['100', '111'])
  } finally {
    resume()
    base.close()
  }
})

it('rejects cancelled writes even while serial drain remains blocked', async () => {
  const base = createBase()
  const { pending, resume } = await holdSerialWrite(base)
  try {
    const controller = new AbortController()
    const { signal } = controller
    const queued = base.writeBase(0x501, type, Buffer.of(1), { signal })
    controller.abort()
    await expect(queued).rejects.toThrow(/closed/)
    await expect(base.writeBase(0x502, type, Buffer.of(2), { signal })).rejects.toThrow(/closed/)
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
    resume()
    await pending
    expect(writes).toEqual(['100'])
  } finally {
    resume()
    base.close()
  }
})
