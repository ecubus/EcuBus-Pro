import { EventEmitter } from 'events'
import { expect, it, vi } from 'vitest'
import { PEAK_TP, type CAN_MSG } from '../../src/main/docan/peak'
import { CAN_ID_TYPE } from '../../src/main/share/can'

const free = vi.hoisted(() => vi.fn())
vi.mock('../../src/main/docan/build/Release/peak.node', () => ({
  default: {
    PCANTP_MSGFLAG_LOOPBACK: 1,
    PCANTP_CAN_MSGTYPE_STANDARD: 0,
    PCANTP_CAN_MSGTYPE_EXTENDED: 2,
    PCANTP_CAN_MSGTYPE_FD: 4,
    PCANTP_CAN_MSGTYPE_BRS: 8,
    PCANTP_CAN_MSGTYPE_RTR: 1,
    CANTP_MsgDataFree_2016: free
  }
}))

it('does not free a pending PEAK one-shot frame on a different periodic echo', () => {
  const device = Object.create(PEAK_TP.prototype) as PEAK_TP
  const resolve = vi.fn()
  const emitEcho = vi.fn(() => true)
  const id = 0x502
  const msgType = { idType: CAN_ID_TYPE.STANDARD, brs: false, canfd: false, remote: false }
  const pending = { msgType, data: Buffer.of(2), msg: {}, resolve }
  Object.assign(device, {
    info: { name: 'PEAK' },
    event: new EventEmitter(),
    periods: { emitEcho },
    log: { canBase: vi.fn() },
    pendingBaseCmds: new Map([[`writeBase-${id}-0`, [pending]]])
  })
  const echo = (data: Buffer) =>
    ({
      canInfo: { canId: id, canMsgType: 0 },
      get: () => ({ flags: 1, data })
    }) as unknown as CAN_MSG
  device._processFrameReadMessage(echo(Buffer.of(1)), 33)
  expect(emitEcho).toHaveBeenCalledWith(id, msgType, Buffer.of(1), 33)
  expect(resolve).not.toHaveBeenCalled()
  expect(free).not.toHaveBeenCalled()

  device._processFrameReadMessage(echo(pending.data), 42)
  expect(resolve).toHaveBeenCalledWith(42)
  expect(free).toHaveBeenCalledWith(pending.msg)
  expect(emitEcho).toHaveBeenCalledOnce()
})
