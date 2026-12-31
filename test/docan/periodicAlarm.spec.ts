import { EventEmitter, once } from 'node:events'
import { expect, it } from 'vitest'
import { CAN_SOCKET } from '../../src/main/docan/base'
import timers from '../../src/main/docan/build/Release/can_timer.node'
import { SIMULATE_CAN } from '../../src/main/docan/simulate'
import { startPeriodicCan } from '../../src/main/docan/txScheduler'
import { CAN_ID_TYPE, type CanMessage } from '../../src/main/share/can'

it('rearms an idle alarm and replaces long waits without duplicate callbacks', async () => {
  let count = 0
  const events = new EventEmitter()
  const alarm = new timers.CanAlarm(() => {
    count++
    events.emit('tick')
  })
  try {
    for (const us of [2500, 0, 1000, 0, 2500]) {
      const tick = once(events, 'tick', { signal: AbortSignal.timeout(1000) })
      const before = process.hrtime.bigint()
      alarm.arm(60_000_000)
      alarm.arm(us)
      await tick
      expect(process.hrtime.bigint() - before).toBeGreaterThanOrEqual(BigInt(us * 1000))
    }
    alarm.arm(60_000_000)
  } finally {
    alarm.close()
  }
  expect(count).toBe(5)
})

// Exercise the actual N-API one-shot alarm and transport, including an earlier
// deadline interrupting a pending long wait. No host jitter threshold in CI.
it('starts, updates and closes real native timer callbacks on a simulated channel', async () => {
  const base = new SIMULATE_CAN({
    id: 'periodic',
    handle: 4,
    vendor: 'simulate',
    name: 'periodic',
    canfd: false,
    bitrate: { freq: 500000, timeSeg1: 15, timeSeg2: 4, sjw: 1, preScaler: 1 }
  })
  const frame: CanMessage = {
    id: 0x510,
    msgType: { idType: CAN_ID_TYPE.STANDARD, canfd: false, remote: false, brs: false },
    data: Buffer.of(1),
    dir: 'OUT'
  }
  const socket = new CAN_SOCKET(base, frame.id, frame.msgType)
  try {
    startPeriodicCan(base, { ...frame, id: 0x601 }, 60000000)
    const task = startPeriodicCan(base, frame, 2500)
    expect((await socket.read(1000)).data).toEqual(Buffer.of(1))
    task.update(Buffer.of(2))
    expect((await socket.read(1000)).data).toEqual(Buffer.of(2))
    task.stop()
    await expect(socket.read(30)).rejects.toThrow(/timeout/)
  } finally {
    socket.close()
    base.close()
  }
  expect(() => startPeriodicCan(base, frame, 10000)).toThrow(/closed/)
})
