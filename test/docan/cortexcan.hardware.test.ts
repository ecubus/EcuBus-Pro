import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/docan/build/Release/can_timer.node', () => ({ default: {} }))
vi.mock('../../src/main/log', () => ({
  CanLOG: class {
    canBase(): void {}
    error(): void {}
    close(): void {}
  }
}))

import type { CanBaseInfo, CanBitrate, CanDevice, CanMsgType } from '../../src/main/share/can'
import { CAN_ERROR_ID, CAN_ID_TYPE, CanError } from '../../src/main/share/can'
import { CORTEXCAN_CAN } from '../../src/main/docan/cortexcan'

const runHardware = process.platform === 'win32' && process.env.CORTEXCAN_HW === '1'

const nominal = (): CanBitrate => ({
  sjw: 1,
  timeSeg1: 15,
  timeSeg2: 4,
  preScaler: 12,
  freq: 500000,
  clock: '120'
})

const dataPhase = (): CanBitrate => ({
  sjw: 1,
  timeSeg1: 11,
  timeSeg2: 3,
  preScaler: 4,
  freq: 2000000,
  clock: '120'
})

function makeInfo(name: string, dev: CanDevice, canfd: boolean, silent = false): CanBaseInfo {
  return {
    id: name,
    name,
    handle: dev.handle,
    vendor: 'cortexcan',
    canfd,
    silent,
    bitrate: nominal(),
    bitratefd: canfd ? dataPhase() : undefined
  }
}

const CLASSIC: CanMsgType = {
  idType: CAN_ID_TYPE.STANDARD,
  brs: false,
  canfd: false,
  remote: false
}

const FD: CanMsgType = {
  idType: CAN_ID_TYPE.STANDARD,
  brs: true,
  canfd: true,
  remote: false
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!runHardware)('CortexCAN hardware via native addon', () => {
  it('matches concurrent confirmations across tag wrap, negative ACK and channel stop', async () => {
    const { CortexCanDevice, listCortexCanDevices } = await import(
      '../../src/main/docan/cortexcan/native'
    )
    const { cortexcanTiming } = await import('../../src/main/docan/cortexcan/timing')
    const [board] = listCortexCanDevices()
    const [channel] = await CORTEXCAN_CAN.getValidDevices()
    const timing = cortexcanTiming(makeInfo('async', channel, true))
    const dev = new CortexCanDevice(board.path)
    const received = new Set<number>()
    let invalid = 0
    const off = dev.onEvent((ev) => {
      if (ev.kind !== 'RX') return
      const seq = ev.data.readUInt32LE(0)
      if (ev.channel !== 1 - (seq % 2) || ev.id !== 0x100 + (seq % 2) || received.has(seq))
        invalid++
      received.add(seq)
    })
    try {
      await dev.start(0, 2, timing)
      await dev.start(1, 2, timing)
      for (let batch = 0; batch < 80; batch++) {
        const writes = Array.from({ length: 8 }, (_, i) => {
          const frame = Buffer.alloc(64, i)
          frame.writeUInt32LE(batch * 8 + i)
          return dev.send(i % 2, 0x100 + (i % 2), 0x0c, frame)
        })
        // Invalid FD wire length: the firmware rejects just this request.
        const negative = expect(dev.send(0, 0x100, 0x0c, Buffer.alloc(9))).rejects.toMatchObject({
          code: -3
        })
        const [timestamps] = await Promise.all([Promise.all(writes), negative, dev.status(1)])
        expect(timestamps.every((ts) => Number.isFinite(ts) && ts >= 0)).toBe(true)
      }
      await sleep(100)
      expect(received.size).toBe(640)
      expect(invalid).toBe(0)
      await dev.stop(0)
      await expect(dev.send(0, 0x100, 0, Buffer.alloc(0))).rejects.toMatchObject({ code: -100 })
      await expect(dev.status(1)).resolves.toHaveProperty('txMsgs')
      await dev.start(0, 2, timing)
      await expect(
        dev.send(1, 0x101, 0x0c, Buffer.from([129, 2, 0, 0]))
      ).resolves.toBeGreaterThanOrEqual(0)
    } finally {
      off()
      dev.close()
    }
  }, 15000)

  it('exchanges classic and CAN FD frames between CH0 and CH1', async () => {
    const devices = await CORTEXCAN_CAN.getValidDevices()
    expect(devices.length).toBeGreaterThanOrEqual(2)
    const ch0 = devices.find((d) => String(d.handle).endsWith('|0'))
    const ch1 = devices.find(
      (d) => String(d.handle).endsWith('|1') && d.serialNumber === ch0?.serialNumber
    )
    expect(ch0).toBeTruthy()
    expect(ch1).toBeTruthy()

    let a: CORTEXCAN_CAN | undefined
    let b: CORTEXCAN_CAN | undefined
    try {
      a = new CORTEXCAN_CAN(makeInfo('CORTEXCAN_CH0', ch0!, false))
      b = new CORTEXCAN_CAN(makeInfo('CORTEXCAN_CH1', ch1!, false))
      await Promise.all([a.ready, b.ready])
      const baseA = await a.getStatus()
      const baseB = await b.getStatus()

      const classicData = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])
      const rxPromise = b.readBase(0x123, CLASSIC, 2000)
      const txTs = await a.writeBase(0x123, CLASSIC, classicData)
      const rx = await rxPromise
      expect(rx.data.equals(classicData)).toBe(true)
      expect(txTs).toBeGreaterThanOrEqual(0)

      const extType: CanMsgType = { ...CLASSIC, idType: CAN_ID_TYPE.EXTENDED }
      const rxExtPromise = a.readBase(0x18daf560, extType, 2000)
      await b.writeBase(0x18daf560, extType, Buffer.from([0xaa, 0xbb]))
      const rxExt = await rxExtPromise
      expect(rxExt.data.equals(Buffer.from([0xaa, 0xbb]))).toBe(true)

      const stA = await a.getStatus()
      const stB = await b.getStatus()
      expect(stA.txErrs - baseA.txErrs).toBe(0)
      expect(stA.rxOvfs - baseA.rxOvfs).toBe(0)
      expect(stB.txErrs - baseB.txErrs).toBe(0)
      expect(stB.rxOvfs - baseB.rxOvfs).toBe(0)
      expect(stA.txMsgs).toBeGreaterThan(baseA.txMsgs)

      a.close()
      b.close()
      a = undefined
      b = undefined
      await sleep(200)

      a = new CORTEXCAN_CAN(makeInfo('CORTEXCAN_CH0_FD', ch0!, true))
      b = new CORTEXCAN_CAN(makeInfo('CORTEXCAN_CH1_FD', ch1!, true))
      await Promise.all([a.ready, b.ready])
      const baseFd = await a.getStatus()

      const fd64 = Buffer.from(Array.from({ length: 64 }, (_, i) => i))
      const rxFdPromise = b.readBase(0x321, FD, 2000)
      await a.writeBase(0x321, FD, fd64)
      const rxFd = await rxFdPromise
      expect(rxFd.data.equals(fd64)).toBe(true)

      const fd12 = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
      const rxShortPromise = a.readBase(0x456, FD, 2000)
      await b.writeBase(0x456, FD, fd12)
      const rxShort = await rxShortPromise
      expect(rxShort.data.equals(fd12)).toBe(true)

      const stFd = await a.getStatus()
      expect(stFd.txErrs - baseFd.txErrs).toBe(0)
      expect(stFd.rxOvfs - baseFd.rxOvfs).toBe(0)

      a.close()
      b.close()
      a = undefined
      b = undefined
      await sleep(200)

      // Listen-only channel starts normally but rejects local transmission.
      a = new CORTEXCAN_CAN(makeInfo('CORTEXCAN_CH0_LISTEN', ch0!, false, true))
      await a.ready
      await expect(a.writeBase(0x111, CLASSIC, Buffer.from([1]))).rejects.toBeInstanceOf(CanError)
      try {
        await a.writeBase(0x111, CLASSIC, Buffer.from([1]))
      } catch (err) {
        expect((err as CanError).errorId).toBe(CAN_ERROR_ID.CAN_DRIVER_SILENT)
      }
    } finally {
      a?.close()
      b?.close()
    }
  }, 25000)
})
