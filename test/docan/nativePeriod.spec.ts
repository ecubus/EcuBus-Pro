import { EventEmitter } from 'events'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Candle_CAN } from '../../src/main/docan/candle'
import {
  getPeriodicStopError,
  NativePeriodChannel,
  PeriodicStopError
} from '../../src/main/docan/nativePeriod'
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
  it.each([true, false])('reports skipped worker ticks once even when stop returns %s', (ok) => {
    const warn = vi.fn()
    vi.stubGlobal('sysLog', { warn })
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const device = Object.create(TOOMOSS_CAN.prototype) as TOOMOSS_CAN
    const { start, stop } = fixture(device)
    const id = device.startPeriodSend!(msg, 10)
    stop.mockImplementationOnce((_id, stats) => {
      stats.missed = 7
      return ok
    })
    expect(device.stopPeriodSend!(id)).toBe(ok)
    expect(device.stopPeriodSend!(id)).toBe(ok)
    expect(stop).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'Periodic CAN 0x502 on mock skipped 7 native ticks'
    )
    // A legacy binding returns void and ignores the stats object.
    start.mockReturnValueOnce('legacy')
    const other = device.startPeriodSend!({ ...msg, id: 0x503 }, 10)
    expect(device.stopPeriodSend!(other)).toBe(true)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('retains failed stops and echoes until the channel is reopened', () => {
    const device = Object.create(TOOMOSS_CAN.prototype) as TOOMOSS_CAN
    const { start, stop, change, error, periods, canBase } = fixture(device)
    start.mockReturnValueOnce('first').mockReturnValueOnce('second')
    const id = device.startPeriodSend!(msg, 10)
    const sibling = device.startPeriodSend!({ ...msg, data: Buffer.of(2) }, 20)
    stop.mockReturnValueOnce(false)
    expect(device.stopPeriodSend!(id)).toBe(false)
    expect(device.stopPeriodSend!(id)).toBe(false)
    expect(stop).toHaveBeenCalledExactlyOnceWith('first', { missed: 0 })
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.any(Number),
      new PeriodicStopError(msg.id).message
    )
    expect(() => device.changePeriodData!(id, Buffer.of(3))).toThrow(PeriodicStopError)
    expect(change).not.toHaveBeenCalled()
    expect(() => device.startPeriodSend!(msg, 10)).toThrow(PeriodicStopError)
    expect(start).toHaveBeenCalledTimes(2)
    expect(device.stopPeriodSend!(sibling)).toBe(true)
    expect(stop).toHaveBeenLastCalledWith('second', { missed: 0 })
    expect(periods.emitEcho(msg.id, msgType, msg.data, 123)).toBe(true)
    expect(canBase.mock.calls[0][0]).toMatchObject({ ...msg, ts: 123 })
    const extended = { ...msg, msgType: { ...msgType, idType: CAN_ID_TYPE.EXTENDED } }
    expect(device.startPeriodSend!(extended, 10)).toBe('task')
    expect(device.stopPeriodSend!('task')).toBe(true)
    const reopened = Object.create(TOOMOSS_CAN.prototype) as TOOMOSS_CAN
    fixture(reopened)
    expect(reopened.startPeriodSend!(msg, 10)).toBe('task')
    expect(reopened.stopPeriodSend!('task')).toBe(true)
  })

  it('preserves exceptions from native stop without retrying a consumed handle', () => {
    const device = Object.create(TOOMOSS_CAN.prototype) as TOOMOSS_CAN
    const { stop, error } = fixture(device)
    const id = device.startPeriodSend!(msg, 10)
    const cause = new Error('device disconnected')
    stop.mockImplementationOnce(() => {
      throw cause
    })
    expect(device.stopPeriodSend!(id)).toBe(false)
    expect(getPeriodicStopError(device, msg)?.cause).toBe(cause)
    expect(error).toHaveBeenCalledWith(expect.any(Number), expect.stringContaining(cause.message))
    expect(device.stopPeriodSend!(id)).toBe(false)
    expect(stop).toHaveBeenCalledOnce()
    expect(() => device.startPeriodSend!(msg, 10)).toThrow(PeriodicStopError)
  })

  it('blocks unconfirmed Kvaser buffer shutdown during enable but allows ordinary start retries', () => {
    const device = Object.create(TOOMOSS_CAN.prototype) as TOOMOSS_CAN
    const { start } = fixture(device)
    start.mockImplementationOnce(() => {
      throw new Error('device unavailable')
    })
    expect(() => device.startPeriodSend!(msg, 10)).toThrow('device unavailable')
    const cause = new Error('Cannot confirm Kvaser object buffer shutdown')
    start.mockImplementationOnce(() => {
      throw cause
    })
    expect(() => device.startPeriodSend!(msg, 10)).toThrow(PeriodicStopError)
    expect(getPeriodicStopError(device, msg)?.cause).toBe(cause)
    expect(() => device.startPeriodSend!(msg, 10)).toThrow(PeriodicStopError)
    expect(start).toHaveBeenCalledTimes(2)
    expect(device.startPeriodSend!({ ...msg, id: 0x503 }, 10)).toBe('task')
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
