import { EventEmitter } from 'events'
import { deepEqual, equal, ok, rejects } from 'node:assert/strict'
import { afterEach, describe, it, vi } from 'vitest'
import { CansubError, openChannel } from '@csselectronics/node-client'
import type { CanFrame, OpenChannelOptions, TxFrame } from '@csselectronics/node-client'
import { CANSUB_CAN, toTiming } from '../../src/main/docan/cansub'
import {
  CAN_ERROR_ID,
  CAN_ID_TYPE,
  CanError,
  CanMessage,
  CanMsgType
} from '../../src/main/share/can'

vi.mock('@csselectronics/node-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@csselectronics/node-client')>()),
  openChannel: vi.fn()
}))

/** Stands in for an open CANsub channel; echoes sent frames like the device with txConfirm. */
class FakeChannel extends EventEmitter {
  isOpen = true
  sent: TxFrame[] = []
  closeCalls = 0
  send(frame: TxFrame) {
    this.sent.push(frame)
    setImmediate(() =>
      this.emit('frames', [
        rxFrame({ ...frame, ide: frame.is_extended, epoch: 2, is_tx: true, data: frame.data })
      ])
    )
  }
  async close() {
    this.closeCalls++
    if (!this.isOpen) return
    this.isOpen = false
    this.emit('close', { code: 1000, reason: '', byClient: true })
  }
}

function rxFrame(f: Partial<CanFrame> & { arbitration_id: number; epoch: number }): CanFrame {
  const data = f.data ?? new Uint8Array(0)
  return {
    ide: false,
    len: data.length,
    is_tx: false,
    is_fd: false,
    is_brs: false,
    is_rtr: false,
    is_error: false,
    ...f,
    data
  } as CanFrame
}

const classic: CanMsgType = {
  idType: CAN_ID_TYPE.STANDARD,
  canfd: false,
  brs: false,
  remote: false
}
const fdBrs: CanMsgType = { idType: CAN_ID_TYPE.EXTENDED, canfd: true, brs: true, remote: false }

const mockOpen = vi.mocked(openChannel)
let device: CANSUB_CAN | undefined

function open(canfd = false, handle = 1) {
  device = new CANSUB_CAN({
    id: 'cansub-test',
    name: 'CANSUB_0',
    handle,
    vendor: 'cansub',
    canfd,
    bitrate: { freq: 500000, timeSeg1: 63, timeSeg2: 16, sjw: 4, preScaler: 2, clock: '80' },
    bitratefd: { freq: 2000000, timeSeg1: 15, timeSeg2: 4, sjw: 4, preScaler: 2, clock: '80' },
    cansubHost: ' 192.168.1.20 '
  })
  return device
}

function fakeOpen() {
  const fake = new FakeChannel()
  mockOpen.mockResolvedValueOnce(fake as any)
  return fake
}

describe('cansub', () => {
  afterEach(() => {
    device?.close()
    device = undefined
    mockOpen.mockReset()
  })

  it('maps bit timing and opens the channel with TX confirm and error frames', async () => {
    deepEqual(toTiming({ freq: 500000, timeSeg1: 63, timeSeg2: 16, sjw: 4, preScaler: 2 }), {
      brp: 2,
      seg1: 63,
      seg2: 16,
      sjw: 4
    })
    fakeOpen()
    await open(true).ready
    const options: OpenChannelOptions = mockOpen.mock.calls[0][0]
    deepEqual(options, {
      host: '192.168.1.20',
      channel: 1,
      timing: {
        timing: { brp: 2, seg1: 63, seg2: 16, sjw: 4 },
        timingData: { brp: 2, seg1: 15, seg2: 4, sjw: 4 }
      },
      errorFrames: true,
      txConfirm: true,
      syncTime: false
    })
  })

  it('receives with device timestamps, transmits on echo and closes', async () => {
    const fake = fakeOpen()
    const can = open(true)
    await can.ready

    const logged: CanMessage[] = []
    can.attachCanMessage((msg) => logged.push(msg))
    const errors: string[] = []
    vi.spyOn(can.log, 'error').mockImplementation((_ts, msg) => errors.push(String(msg)))

    const rxFirst = can.readBase(0x123, classic, 1000)
    const rxSecond = can.readBase(0x18ff50e5, fdBrs, 1000)
    fake.emit('frames', [
      rxFrame({ arbitration_id: 0x123, epoch: 1, data: Uint8Array.of(1, 2, 3) }),
      rxFrame({
        arbitration_id: 0x18ff50e5,
        epoch: 1.0015,
        ide: true,
        is_fd: true,
        is_brs: true,
        data: new Uint8Array(12).fill(0xaa)
      }),
      rxFrame({ arbitration_id: 1, epoch: 1.0016, is_error: true })
    ])
    const a = await rxFirst
    const b = await rxSecond
    deepEqual([...a.data], [1, 2, 3])
    equal(b.data.length, 12)
    equal(b.ts - a.ts, 1500)
    equal(logged.filter((m) => m.dir === 'IN').length, 2)
    equal(errors.length, 1)
    ok(errors[0].includes('ACK'))

    const ts = await can.writeBase(0x7df, classic, Buffer.from([2, 0x10, 1]))
    const out = logged.filter((m) => m.dir === 'OUT')
    equal(out.length, 1)
    equal(out[0].id, 0x7df)
    equal(out[0].ts, ts)
    equal(ts - a.ts, 1_000_000)
    // A 10-byte CAN FD payload goes out padded to 12 bytes.
    await can.writeBase(0x456, { ...classic, canfd: true, brs: true }, Buffer.alloc(10, 1))
    equal(fake.sent[1].data.length, 12)
    ok(fake.sent[1].is_fd && fake.sent[1].is_brs)

    await rejects(can.writeBase(0x1, { ...classic, canfd: true, remote: true }, Buffer.alloc(0)))
    can.close()
    equal(fake.closeCalls, 1)
    await rejects(can.writeBase(0x7df, classic, Buffer.from([1])), (err: unknown) => {
      return err instanceof CanError && err.errorId === CAN_ERROR_ID.CAN_BUS_CLOSED
    })
  })

  it('stops when the device closes the channel', async () => {
    const fake = fakeOpen()
    const can = open()
    await can.ready
    const closed = new Promise<string>((resolve) => can.event.once('close', resolve))
    const read = can.readBase(0x123, classic, 5000)
    fake.isOpen = false
    fake.emit('close', { code: 1006, reason: '', byClient: false })
    ok((await closed).includes('closed by the device'))
    await rejects(read, (err: unknown) => {
      return err instanceof CanError && err.errorId === CAN_ERROR_ID.CAN_BUS_CLOSED
    })
  })

  it('waits for a channel that was closed a moment ago', async () => {
    mockOpen.mockRejectedValueOnce(new CansubError('CHANNEL_BUSY', 'CAN1 is in use'))
    fakeOpen()
    await open().ready
    equal(mockOpen.mock.calls.length, 2)
  })

  it('reports an open failure and emits close', async () => {
    mockOpen.mockRejectedValueOnce(new CansubError('CONNECTION', 'Cannot resolve nope.local'))
    const can = open(false, 2)
    const closed = new Promise<string>((resolve) => can.event.once('close', resolve))
    await rejects(can.ready, /CANsub 192\.168\.1\.20 CAN2: Cannot resolve nope\.local/)
    ok((await closed).includes('Cannot resolve'))
    equal(mockOpen.mock.calls.length, 1)
  })

  it('closes a channel that finishes opening after close()', async () => {
    const fake = new FakeChannel()
    let finish: (value: any) => void = () => undefined
    mockOpen.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const can = open()
    can.close()
    finish(fake)
    await rejects(can.ready)
    equal(fake.closeCalls, 1)
  })
})
