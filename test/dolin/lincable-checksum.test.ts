import { expect, it, vi } from 'vitest'
import { LinCable } from '../../src/main/dolin/ecubus'
import { LinChecksumType, LinDirection, LinMode } from 'src/main/share/lin'

vi.mock('../../src/main/dolin/base', () => ({ default: class {} }))
vi.mock('src/main/log', () => ({ LinLOG: class {} }))
vi.mock('src/main/share/can', () => ({ getTsUs: () => 0 }))
vi.mock('serialport', () => ({ SerialPort: class {} }))

it.each([
  [0x12, LinChecksumType.ENHANCED, 'S12e2a5c7\r'],
  [0x12, LinChecksumType.CLASSIC, 'S12c2a55a\r'],
  [0x3d, LinChecksumType.CLASSIC, 'S3dc2a55a\r']
] as const)('encodes slave entry for ID %i using %s', (id, type, expected) => {
  const write = vi.fn()
  // Exercise the encoder without opening a physical serial port.
  const cable: LinCable = Object.assign(Object.create(LinCable.prototype), {
    info: { mode: LinMode.SLAVE },
    slaveEntry: new Map(),
    serialPort: { write, drain: vi.fn() }
  })
  cable.setEntry(id, 1, LinDirection.SEND, type, Buffer.from([0xa5]), 0)
  expect(write).toHaveBeenCalledWith(expected)
})
