import EventEmitter from 'events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SerialBaseInfo } from 'nodeCan/serial'

const ports: FakePort[] = []

class FakePort extends EventEmitter {
  isOpen = false
  constructor(
    public options: { path: string },
    done?: (err: Error | null) => void
  ) {
    super()
    ports.push(this)
    done?.(null)
  }

  open(cb: (err: Error | null) => void) {
    if (this.options.path === 'FAIL') {
      cb(new Error('access denied'))
      return
    }
    this.isOpen = true
    cb(null)
  }

  write(_data: Buffer, cb: (err: Error | null) => void) {
    cb(null)
  }

  close(cb?: () => void) {
    this.isOpen = false
    cb?.()
  }
}

vi.mock('serialport', () => ({
  SerialPort: FakePort
}))

const { openSerialDevice } = await import('src/main/serial')

function info(handle: string): SerialBaseInfo {
  return {
    id: 'serial-1',
    name: 'ECUBUS_Serial_0',
    vendor: 'ecubus',
    baudRate: 115200,
    dataBits: 8,
    stopBits: 1,
    parity: 'none',
    device: { label: handle, id: handle, handle }
  }
}

describe('cli serial device', () => {
  afterEach(() => {
    ports.length = 0
  })

  it('logs a port error instead of throwing it into the script write', async () => {
    const onClose = vi.fn()
    const logged = vi.spyOn(sysLog, 'error').mockImplementation(() => sysLog)
    const base = await openSerialDevice(info('COM7'), onClose)

    expect(() => base.event.emit('error', new Error('overrun'))).not.toThrow()
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('overrun'))
    expect(onClose).not.toHaveBeenCalled()

    base.attachSerialMessage(() => {
      throw new Error('script listener')
    })
    await expect(base.write(Buffer.from([0x01, 0x02]))).resolves.toEqual(expect.any(Number))
    await base.close()
    logged.mockRestore()
  })

  it('reports an unexpected close to the caller', async () => {
    const onClose = vi.fn()
    const base = await openSerialDevice(info('COM7'), onClose)
    ports[0].emit('close')
    expect(onClose).toHaveBeenCalledOnce()
    await base.close()
  })

  it('closes the port when open fails and does not call onClose', async () => {
    const onClose = vi.fn()
    await expect(openSerialDevice(info('FAIL'), onClose)).rejects.toThrow(/FAIL open error/)
    expect(ports[0].isOpen).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })
})
