// Invoked only by run.cjs with its private pair of mock DLLs.
import assert from 'node:assert/strict'
import '../../setup'
import { getCanDevices, openCanDevice } from '../../../src/main/docan/can'
import { CAN_TP, CAN_TP_SOCKET } from '../../../src/main/docan/cantp'
import { startPeriodicCan } from '../../../src/main/docan/txScheduler'
import {
  CAN_ID_TYPE,
  CAN_ADDR_FORMAT,
  CAN_ADDR_TYPE,
  type CanAddr,
  type CanMessage,
  getTsUs,
  swapAddr
} from '../../../src/main/share/can'

assert(process.env.ETAS_TEST_DRIVER)
assert.equal(process.env.ECUBUS_BOA_DIR, process.env.ETAS_TEST_DRIVER)
const devices = await getCanDevices('etas')
assert.deepEqual(
  devices.map((device) => device.handle),
  [1, 2].map((port) => `ETAS://USB/ES582.1:12345678/CAN:${port}`)
)

for (const canfd of [false, true]) {
  const channels = devices.map(({ handle }, i) => {
    const channel = openCanDevice({
      id: 'etas' + i,
      handle,
      vendor: 'etas',
      name: 'etas' + i,
      database: 'dbc' + i,
      canfd,
      bitrate: { freq: 500000, timeSeg1: 7, timeSeg2: 2, preScaler: 1, sjw: 1 },
      bitratefd: { freq: 2000000, timeSeg1: 5, timeSeg2: 2, preScaler: 1, sjw: 1 }
    })
    assert(channel)
    return channel
  })
  const addr: CanAddr = {
    name: 'test',
    addrFormat: CAN_ADDR_FORMAT.NORMAL,
    addrType: CAN_ADDR_TYPE.PHYSICAL,
    idType: CAN_ID_TYPE.STANDARD,
    canfd,
    brs: canfd,
    remote: false,
    SA: '0x01',
    TA: '0x02',
    AE: '',
    canIdTx: '0x7e0',
    canIdRx: '0x7e8',
    nAs: 1000,
    nAr: 1000,
    nBs: 1000,
    nCr: 1000,
    stMin: 5,
    bs: 1,
    maxWTF: 0,
    dlc: 8,
    padding: true,
    paddingValue: '0x00'
  }
  const trace: CanMessage[] = []
  const tp: CAN_TP[] = []
  const sockets: CAN_TP_SOCKET[] = []
  try {
    await Promise.all(channels.map((c) => c.ready))
    channels.forEach((channel, i) => {
      channel.attachCanMessage((message) => trace.push(message))
      tp.push(new CAN_TP(channel))
      sockets.push(new CAN_TP_SOCKET(tp[i], i ? swapAddr(addr) : addr))
    })
    const request = Buffer.from('22f190', 'hex')
    const response = Buffer.from('62f19001020304050607', 'hex')
    const [tester, ecu] = sockets
    await tester.write(request)
    assert.deepEqual((await ecu.read(1500)).data, request)
    const [reply] = await Promise.all([tester.read(1500), ecu.write(response)])
    assert.deepEqual(reply.data, response)
    // Request, first frame, flow control, consecutive frame, each logged at both ends.
    assert.equal(trace.length, 8)
    for (const [i, channel] of channels.entries()) {
      const local = trace.filter((m) => m.device === channel.info.name)
      assert.deepEqual(
        local.map((m) => m.id),
        [0x7e0, 0x7e8, 0x7e0, 0x7e8]
      )
      assert(local.every((m) => m.database === 'dbc' + i && m.msgType.canfd === canfd))
    }

    // Hold the JS event loop across multiple deadlines. The mock records the
    // actual submissions, so the peer must see several pre-update frames too.
    const [tx, rx] = channels
    assert(tx.startPeriodSend)
    const msgType = { idType: CAN_ID_TYPE.EXTENDED, canfd, brs: canfd, remote: false }
    const id = 0x18daf110
    const data = Buffer.alloc(canfd ? 12 : 8, 1)
    const updated = Buffer.alloc(data.length, 2)
    trace.length = 0
    const before = getTsUs()
    tx.resetStartTs?.()
    const task = startPeriodicCan(tx, { id, dir: 'OUT', data, msgType }, 10000)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    task.update(updated)
    const blockedUs = getTsUs() - before
    const waitForUpdate = async (channel: typeof tx) => {
      const deadline = getTsUs() + 1000000
      while (getTsUs() < deadline) {
        const frame = await channel.readBase(id, msgType, 1000)
        if (frame.data.equals(updated)) return
      }
      assert.fail('Timed out waiting for updated CAN data')
    }
    await Promise.all([waitForUpdate(tx), waitForUpdate(rx)])
    task.stop()
    const original = trace.filter((m) => m.id === id && m.data.equals(data))
    const sent = original.filter((m) => m.dir === 'OUT')
    assert(sent.length >= 2)
    assert(original.filter((m) => m.dir === 'IN').length >= 2)
    assert(sent.every((m) => m.ts! >= 0 && m.database === 'dbc0'))
    assert(sent[1].ts! <= blockedUs)
    assert(sent[0].ts! < sent[1].ts!)
    assert.throws(() => task.update(data), /stopped/)
  } finally {
    sockets.forEach((socket) => socket.close())
    tp.forEach((transport) => transport.close(false))
    channels.forEach((channel) => channel.close())
  }
}
