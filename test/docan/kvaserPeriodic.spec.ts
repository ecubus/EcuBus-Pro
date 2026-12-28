import { EventEmitter } from 'events'
import { expect, it, vi } from 'vitest'
import { KVASER_CAN } from '../../src/main/docan/kvaser'
import { NativePeriodChannel } from '../../src/main/docan/nativePeriod'
import { CAN_ID_TYPE, type CanMessage } from '../../src/main/share/can'

const reads = vi.hoisted(() => [] as { flags: number; data: number; time: number }[])
vi.mock('../../src/main/docan/build/Release/kvaser.node', () => {
  class NumberRef {
    current = 0
    cast = () => this
    value = () => this.current
    getitem = () => this.current
  }
  return {
    default: {
      JSUINT32: NumberRef,
      JSUINT64: NumberRef,
      JSINT64: NumberRef,
      ByteArray: NumberRef,
      canMSG_TXACK: 0x40,
      canMSG_LOCAL_TXACK: 0x10000000,
      canERR_NOMSG: -2,
      SignalReadDrained: vi.fn(),
      canRead(
        _: number,
        id: NumberRef,
        data: NumberRef,
        dlc: NumberRef,
        flags: NumberRef,
        time: NumberRef
      ) {
        const next = reads.shift()
        if (!next) return -2
        id.current = 0x502
        data.current = next.data
        dlc.current = 1
        flags.current = next.flags
        time.current = next.time
        return 0
      }
    }
  }
})

it('keeps local periodic TXACK separate from one-shot writes of the same CAN ID', () => {
  const device = Object.create(KVASER_CAN.prototype) as KVASER_CAN
  const periods = new NativePeriodChannel(device)
  const canBase = vi.fn<(msg: CanMessage) => void>()
  const resolve = vi.fn()
  const msgType = { idType: CAN_ID_TYPE.STANDARD, brs: false, canfd: false, remote: false }
  const id = 0x502
  Object.assign(device, {
    info: { name: 'Kvaser', canfd: false },
    periods,
    event: new EventEmitter(),
    log: { canBase },
    timeOffset: 0,
    pendingBaseCmds: new Map([[device.getReadBaseId(id, msgType), [{ msgType, resolve }]]])
  })
  Object.assign(periods.api, {
    start: () => 'task',
    change: vi.fn(),
    stop: vi.fn(),
    delayUs: vi.fn()
  })
  periods.attach()
  device.startPeriodSend!(
    { id, dir: 'OUT', data: Buffer.from([1]), msgType: { ...msgType, uuid: 'script' } },
    20
  )

  reads.push({ flags: 0x10000000, data: 1, time: 33 })
  device.callback()
  expect(resolve).not.toHaveBeenCalled()
  expect(canBase.mock.calls[0][0]).toMatchObject({
    dir: 'OUT',
    ts: 33,
    msgType: { uuid: 'script' }
  })

  reads.push({ flags: 0x40, data: 2, time: 42 })
  device.callback()
  expect(resolve).toHaveBeenCalledWith(42)
  expect(canBase.mock.calls[1][0]).toMatchObject({ dir: 'OUT', ts: 42 })
})
