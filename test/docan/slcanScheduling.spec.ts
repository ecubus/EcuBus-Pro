import { getEventListeners } from 'node:events'
import { expect, it, vi } from 'vitest'
import { CAN_TP, TP_ERROR_ID } from '../../src/main/docan/cantp'
import { SLCAN_CAN } from '../../src/main/docan/slcan'
import { startPeriodicCan } from '../../src/main/docan/txScheduler'
import * as can from '../../src/main/share/can'
import { CAN_ADDR_FORMAT, CAN_ADDR_TYPE, CAN_ID_TYPE, type CanAddr } from '../../src/main/share/can'

const writes = vi.hoisted(() => [] as string[])
const drainPort = vi.hoisted(() => vi.fn((done: () => void) => done()))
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

async function holdSerialWrite(base: SLCAN_CAN) {
  const blocked = new Promise<() => void>((resolve) => {
    drainPort.mockImplementationOnce((done) => resolve(done))
  })
  const pending = base.writeBase(0x100, type, Buffer.of(1))
  return { pending, resume: await blocked }
}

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
