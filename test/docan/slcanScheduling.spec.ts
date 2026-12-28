import { expect, it, vi } from 'vitest'
import { SLCAN_CAN } from '../../src/main/docan/slcan'
import { CAN_ID_TYPE } from '../../src/main/share/can'

const writes = vi.hoisted(() => [] as string[])
vi.mock('serialport', () => ({
  SerialPort: class {
    static async list() {
      return []
    }
    on() {}
    write(line: string, done?: () => void) {
      if (done) writes.push(line.slice(1, 4))
      done?.()
    }
    drain(done: () => void) {
      done()
    }
    close() {}
    flush() {}
  }
}))

it('keeps SLCAN writes serialized, with flow control and due periods ahead of queued data', async () => {
  const base = new SLCAN_CAN({
    id: 'slcan',
    handle: 'mock',
    vendor: 'slcan',
    name: 'slcan',
    canfd: false,
    bitrate: { freq: 500000, timeSeg1: 15, timeSeg2: 4, sjw: 1, preScaler: 1 }
  })
  const type = { idType: CAN_ID_TYPE.STANDARD, canfd: false, remote: false, brs: false }
  const data = Buffer.of(0)
  try {
    expect(base.transportTimeUs(type, 8)).toBe(220)
    expect(base.transportTimeUs({ ...type, canfd: true }, 64)).toBe(1340)
    expect(base.transportTimeUs({ ...type, remote: true }, 8)).toBe(60)
    await Promise.all([
      base.writeBase(0x101, type, data),
      base.writeBase(0x102, type, data),
      base.writeBase(0x510, type, data, { kind: 'periodic' }),
      base.writeBase(0x701, type, data, { kind: 'flowControl' })
    ])
    expect(writes).toEqual(['701', '510', '101', '102'])
    const pending = base.writeBase(0x500, type, data)
    base.close()
    await expect(pending).rejects.toThrow(/closed/)
  } finally {
    base.close()
  }
})
