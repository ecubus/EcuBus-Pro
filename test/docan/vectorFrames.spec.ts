import { EventEmitter } from 'events'
import { describe, expect, it, vi } from 'vitest'
import { VECTOR_CAN } from '../../src/main/docan/vector'
import { CAN_ID_TYPE, type CanMessage } from '../../src/main/share/can'

const nextEvent = vi.hoisted(() => vi.fn())
vi.mock('../../src/main/docan/build/Release/vector.node', () => {
  class Events {
    cast() {
      return this
    }
    getitem = nextEvent
  }
  return {
    default: {
      XLEVENT: Events,
      XLCANRXEVENT: Events,
      UINT32: class {
        assign = vi.fn()
        value = () => 1
      },
      UINT8ARRAY: {
        frompointer: (data: Buffer) => ({ getitem: (i: number) => data.readUInt8(i) })
      },
      xlReceive: () => 0,
      xlCanReceive: () => 0
    }
  }
})

const payload = Buffer.from(Array.from({ length: 64 }, (_, i) => i + 1))

async function receive(
  fdPort: boolean,
  dlc: number,
  flags: number,
  kind: 'rx' | 'tx' | 'periodic' = 'rx'
) {
  const tx = kind !== 'rx'
  const id = 0x123
  const msg = { canId: id, dlc, msgFlags: flags, data: payload }
  nextEvent.mockReturnValueOnce(
    fdPort
      ? {
          tag: tx ? 0x0404 : 0x0400,
          timeStampSync: 123000,
          tagData: tx ? { canTxOkMsg: msg } : { canRxOkMsg: msg }
        }
      : {
          tag: 1,
          timeStamp: 123000,
          tagData: {
            msg: { id, dlc, flags: flags | (tx ? 0x40 : 0), data: payload.subarray(0, 8) }
          }
        }
  )
  // Run one real callback without opening an XL port or starting the next receive loop.
  const device = Object.create(VECTOR_CAN.prototype) as VECTOR_CAN
  const canBase = vi.fn<(message: CanMessage) => void>()
  const pending = new Map()
  Object.assign(device, {
    info: { canfd: fdPort, name: 'Vector' },
    PortHandle: { value: () => 0 },
    tsOffset: 0,
    log: { canBase },
    event: new EventEmitter(),
    periodIds: kind === 'periodic' ? { [id]: { msg: { name: 'periodic' } } } : {},
    pendingBaseCmds: pending,
    callback: vi.fn(),
    callbackFd: vi.fn()
  })
  const msgType = {
    idType: CAN_ID_TYPE.STANDARD,
    canfd: !!(flags & 1),
    brs: !!(flags & 2),
    remote: !!(flags & 0x10)
  }
  const key = device.getReadBaseId(id, msgType)
  const confirm = vi.fn()
  if (kind === 'tx') pending.set(key, [{ msgType, resolve: confirm, extra: { name: 'tx' } }])
  const onFrame = vi.fn()
  device.event.on(key, onFrame)
  const callback = fdPort ? VECTOR_CAN.prototype.callbackFd : VECTOR_CAN.prototype.callback
  await callback.call(device)
  expect(canBase).toHaveBeenCalledOnce()
  const message = canBase.mock.calls[0][0]
  expect(onFrame).toHaveBeenCalledWith(message)
  if (kind === 'tx') expect(confirm).toHaveBeenCalledWith(123)
  expect(message).toMatchObject({ id, dir: tx ? 'OUT' : 'IN', ts: 123 })
  return message
}

describe('Vector XL CAN events', () => {
  it.each([
    [0, 0, 1],
    [2, 2, 5],
    [8, 8, 3],
    [9, 12, 7],
    [15, 64, 1]
  ])('reads FD DLC %i as %i bytes with flags %i', async (dlc, length, flags) => {
    const frame = await receive(true, dlc, flags)
    expect(frame.data).toEqual(payload.subarray(0, length))
    expect(frame.dlc).toBe(dlc)
    expect(frame.msgType).toMatchObject({ canfd: true, brs: !!(flags & 2), esi: !!(flags & 4) })
  })

  it.each([true, false])('limits classic frames and preserves RTR on FD port = %s', async (fd) => {
    for (const [dlc, flags, length] of [
      [2, 0, 2],
      [15, 0, 8],
      [5, 0x10, 0]
    ]) {
      const frame = await receive(fd, dlc, flags)
      expect(frame.data).toEqual(payload.subarray(0, length))
      expect(frame.dlc).toBe(dlc)
      expect(frame.msgType).toMatchObject({ canfd: false, brs: false, remote: !!flags })
    }
  })

  it.each(['tx', 'periodic'] as const)(
    'preserves DLC and ESI on %s confirmations',
    async (kind) => {
      const frame = await receive(true, 2, 5, kind)
      expect(frame.data).toEqual(payload.subarray(0, 2))
      expect(frame).toMatchObject({ name: kind, dlc: 2, msgType: { esi: true, brs: false } })
      const remote = await receive(false, 5, 0x10, kind)
      expect(remote).toMatchObject({ name: kind, dlc: 5, msgType: { remote: true } })
      expect(remote.data).toHaveLength(0)
    }
  )
})
