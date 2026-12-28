import { EventEmitter } from 'events'
import { expect, it, vi } from 'vitest'
import type { CanBase } from '../../src/main/docan/base'
import { CAN_TP } from '../../src/main/docan/cantp'
import { closeCanScheduler, frameTimeUs, startPeriodicCan } from '../../src/main/docan/txScheduler'
import {
  CAN_ADDR_FORMAT,
  CAN_ADDR_TYPE,
  CAN_ID_TYPE,
  type CanAddr,
  type CanMsgType
} from '../../src/main/share/can'

const clock = vi.hoisted(() => ({ now: 0, events: new Map<() => void, number>() }))
vi.mock('../../src/main/share/can', async (original) => ({
  ...(await original<typeof import('../../src/main/share/can')>()),
  getTsUs: () => clock.now
}))
vi.mock('../../src/main/docan/build/Release/can_timer.node', () => ({
  default: {
    CanAlarm: class {
      constructor(private wake: () => void) {}
      arm(delay: number) {
        clock.events.set(this.wake, clock.now + delay)
      }
      close() {
        clock.events.delete(this.wake)
      }
    }
  }
}))

const classic: CanMsgType = {
  idType: CAN_ID_TYPE.STANDARD,
  canfd: false,
  brs: false,
  remote: false
}
const cycles = [
  { id: 0x501, phase: 0, period: 4000 },
  { id: 0x502, phase: 125, period: 6000 },
  { id: 0x503, phase: 625, period: 9000 }
]
const downloadId = 0x7e0

// Model a single FIFO shared by ISO-TP and the periodic senders. The adapter
// may report success at enqueue, but that cannot change a frame's wire time.
function makeChannel(canfd: boolean, confirmation: 'queued' | 'echo') {
  const event = new EventEmitter()
  const wire: { id: number; data: Buffer; start: number; end: number }[] = []
  let available = 0
  let lastDownloadEnd = 0
  const base = {
    event,
    info: { canfd, bitrate: { freq: 500000 }, bitratefd: { freq: 2000000 } },
    txConfirmation: confirmation,
    setOption() {},
    getReadBaseId: (id: number) => String(id),
    writeBase(id: number, type: CanMsgType, data: Buffer) {
      const start = Math.max(clock.now, available)
      const end = start + frameTimeUs(base.info, type, data.length)
      wire.push({ id, data, start, end })
      available = end
      if (id === downloadId) {
        lastDownloadEnd = end
        if ((data[0] & 0xf0) === 0x10) {
          // FC cannot arrive before the FF has physically left the adapter.
          available += frameTimeUs(base.info, type, 8)
          clock.events.set(() => {
            event.emit(String(0x7e8), { ts: clock.now, data: Buffer.of(0x30, 0, 0) })
          }, available)
        }
      }
      if (confirmation === 'queued') return Promise.resolve(clock.now)
      return new Promise<number>((resolve) => clock.events.set(() => resolve(end), end))
    }
  } as unknown as CanBase
  return { base, wire, lastEnd: () => lastDownloadEnd }
}

// Advance directly to the next driver completion, ECU response or timer wake.
// A macrotask boundary lets all synchronous enqueue acknowledgements settle.
async function advance() {
  const next = Math.min(...clock.events.values())
  if (!Number.isFinite(next) || next < clock.now) throw new Error('No valid next CAN event')
  clock.now = next
  for (const [run, time] of [...clock.events]) {
    if (time !== next || clock.events.get(run) !== next) continue
    clock.events.delete(run)
    run()
  }
  await new Promise<void>((resolve) => setImmediate(resolve))
}

it.each([
  { canfd: false, confirmation: 'queued' },
  { canfd: false, confirmation: 'echo' },
  { canfd: true, confirmation: 'queued' },
  { canfd: true, confirmation: 'echo' }
] as const)(
  'keeps three periodic deadlines on the wire during a 4095-byte $confirmation download, FD=$canfd',
  async ({ canfd, confirmation }) => {
    const { base, wire, lastEnd } = makeChannel(canfd, confirmation)
    const tp = new CAN_TP(base)
    const addr: CanAddr = {
      ...classic,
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
    const payload = Buffer.from(Array.from({ length: 4095 }, (_, i) => (i * 31) & 255))
    payload[0] = 0x36
    try {
      for (const { id, phase, period } of cycles) {
        clock.now = phase
        startPeriodicCan(base, { id, msgType: classic, data: Buffer.alloc(8), dir: 'OUT' }, period)
      }
      let done = false
      let failed: unknown
      const transfer = tp.writeTp(addr, payload).then(
        () => {
          done = true
        },
        (error) => {
          failed = error
        }
      )
      // Queued-only drivers may finish the promise with frames still on the bus.
      for (let i = 0; i < 3000; i++) {
        if (failed) throw failed
        if (done && Math.min(...clock.events.values()) > lastEnd()) break
        await advance()
      }
      expect(done, 'download starved').toBe(true)
      await transfer

      const frames = wire.filter((f) => f.id === downloadId)
      expect(frames).toHaveLength(canfd ? 66 : 586)
      expect(frames[0].data.subarray(0, 2)).toEqual(Buffer.of(0x1f, 0xff))
      expect(frames.slice(1).map((f) => f.data[0])).toEqual(
        frames.slice(1).map((_, i) => 0x20 | ((i + 1) & 15))
      )
      const bytes = Buffer.concat(frames.map((f, i) => f.data.subarray(i ? 1 : 2)))
      expect(bytes.subarray(0, payload.length)).toEqual(payload)

      const slot = frameTimeUs(base.info, addr, canfd ? 64 : 8)
      for (const { id, phase, period } of cycles) {
        const ticks = wire.filter((f) => f.id === id)
        expect(ticks).toHaveLength(Math.floor((lastEnd() - phase) / period))
        // Two periodic frames occasionally overlap. The one already on the wire
        // must finish, but earlier download frames may not build a long backlog.
        const late = ticks.map((f, i) => f.start - (phase + (i + 1) * period))
        expect(Math.min(...late)).toBeGreaterThanOrEqual(0)
        expect(Math.max(...late)).toBeLessThanOrEqual(slot)
      }
      const gaps = frames.slice(1).map((f, i) => f.start - frames[i].end)
      expect(Math.max(...gaps)).toBeLessThanOrEqual(5 * slot)
      // The payload alone must occupy most of the transfer, leaving room for
      // three periodic streams, FC and partial slots before each deadline.
      const occupied = frames.reduce((sum, f) => sum + f.end - f.start, 0)
      expect(occupied / (lastEnd() - frames[0].start)).toBeGreaterThan(0.68)
    } finally {
      tp.close(false)
      closeCanScheduler(base)
      clock.events.clear()
      clock.now = 0
    }
  }
)
