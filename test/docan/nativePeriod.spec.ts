import { EventEmitter } from 'events'
import { describe, expect, it, vi } from 'vitest'
import { Candle_CAN } from '../../src/main/docan/candle'
import { NativePeriodChannel } from '../../src/main/docan/nativePeriod'
import { TOOMOSS_CAN } from '../../src/main/docan/toomoss'
import { ZLG_CAN } from '../../src/main/docan/zlg'
import { CAN_ID_TYPE, type CanMessage } from '../../src/main/share/can'

vi.mock('../../src/main/docan/build/Release/candle.node', () => ({ default: {} }))
vi.mock('../../src/main/docan/build/Release/toomoss.node', () => ({ default: {} }))
vi.mock('../../src/main/docan/build/Release/zlg.node', () => ({ default: {} }))

const msgType = { idType: CAN_ID_TYPE.STANDARD, brs: false, canfd: false, remote: false }
const msg: CanMessage = {
  id: 0x502,
  dir: 'OUT',
  data: Buffer.of(0x42),
  name: 'NM',
  msgType: { ...msgType, uuid: 'script' }
}

function fixture(device: Candle_CAN | ZLG_CAN | TOOMOSS_CAN) {
  const canBase = vi.fn<(frame: CanMessage) => void>()
  const error = vi.fn()
  const resolve = vi.fn()
  const pending = { msgType, data: Buffer.of(7), resolve }
  Object.assign(device, {
    info: { name: 'mock' },
    tsOffset: 0,
    log: { canBase, error },
    event: new EventEmitter(),
    pendingBaseCmds: new Map([[device.getReadBaseId(msg.id, msgType), [pending]]])
  })
  const periods = new NativePeriodChannel(device, (ts) => ts * 10)
  Object.assign(device, { periods })
  periods.attach()
  expect(device.startPeriodSend).toBeUndefined()
  const start = vi.fn(() => 'task')
  const change = vi.fn()
  const stop = vi.fn()
  Object.assign(periods.api, { start, change, stop, delayUs: () => 500 })
  periods.attach()
  return { periods, start, change, stop, canBase, error, resolve, pending }
}

describe('native CAN periods', () => {
  it('reports a device that cannot confirm periodic shutdown', () => {
    const device = Object.create(TOOMOSS_CAN.prototype) as TOOMOSS_CAN
    const { stop, error } = fixture(device)
    const id = device.startPeriodSend!(msg, 10)
    stop.mockReturnValueOnce(false)
    expect(device.stopPeriodSend!(id)).toBe(false)
    expect(error).toHaveBeenCalledWith(expect.any(Number), expect.stringContaining('0x502'))
    device.stopPeriodSend!(id)
    expect(stop).toHaveBeenCalledOnce()
  })

  it('keeps SDK timestamps, data snapshots and script identity through changes and stop', () => {
    const device = Object.create(TOOMOSS_CAN.prototype) as TOOMOSS_CAN
    const { periods, start, change, stop, canBase, error } = fixture(device)
    const task = device.startPeriodSend!(msg, 2.5)
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ id: msg.id }), 0.0025)
    expect(device.getPeriodDelayUs!(task)).toBe(500)
    device.changePeriodData!(task, Buffer.of(1))
    expect(change).toHaveBeenCalledWith(task, Buffer.of(1))
    periods.api.notify!(task, null, msg.data, 123)
    expect(canBase.mock.calls[0][0]).toMatchObject({ ...msg, ts: 1230 })
    periods.api.notify!(task, 'driver busy')
    expect(error).toHaveBeenCalledWith(expect.any(Number), expect.stringContaining('driver busy'))
    device.stopPeriodSend!(task)
    device.stopPeriodSend!(task)
    periods.api.notify!(task, null, msg.data, 124)
    expect(stop).toHaveBeenCalledOnce()
    expect(canBase).toHaveBeenCalledOnce()
  })

  it.each(['candle', 'zlg'])(
    'separates %s one-shot and periodic echoes with the same CAN ID',
    (name) => {
      const device =
        name === 'zlg'
          ? (Object.create(ZLG_CAN.prototype) as ZLG_CAN)
          : (Object.create(Candle_CAN.prototype) as Candle_CAN)
      const { canBase, resolve, pending, start } = fixture(device)
      device.startPeriodSend!(msg, 10)
      expect(start).toHaveBeenCalledWith(expect.anything(), 0.01)
      function echo(data: Buffer, ts: number) {
        if (device instanceof ZLG_CAN) {
          device._read({ canId: msg.id, data, msgType: { ...msgType }, isEcho: true }, ts)
        } else {
          device.callback({ ID: msg.id, FrameType: 2, Data: data, TimeStamp: ts, DLC: data.length })
        }
      }
      echo(msg.data, 10)
      expect(canBase.mock.calls[0][0]).toMatchObject({ ...msg, ts: 10 })
      expect(resolve).not.toHaveBeenCalled()
      echo(pending.data, 20)
      expect(resolve).toHaveBeenCalledWith(20)
      if (device instanceof ZLG_CAN) {
        expect(device.txConfirmation).toBe('echo')
        device.canMiniBug = true
        expect(device.txConfirmation).toBe('queued')
      }
    }
  )
})
