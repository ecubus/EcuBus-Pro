import MycanAddon from '../build/Release/mycan.node'

export interface MycanTiming {
  nominal: number
  nominalSample: number
  nominalSjw: number
  data: number
  dataSample: number
  dataSjw: number
}

export interface MycanStatus {
  state: number
  txErr: number
  rxErr: number
  lec: number
  dlec: number
  txMsgs: number
  rxMsgs: number
  txErrs: number
  rxOvfs: number
}

export type MycanEvent =
  | {
      kind: 'RX'
      channel: number
      id: number
      flags: number
      data: Buffer
      timestamp: number
    }
  | ({ kind: 'STATUS'; channel: number } & MycanStatus)
  | {
      kind: 'ERROR'
      channel: number
      seq: number
      arg: number
      data: Buffer
      message?: string
    }
  | { kind: 'DISCONNECT' }

export type MycanEventListener = (event: MycanEvent) => void

export interface MycanDeviceInfo {
  path: string
  hardwareId: string
}

export class MycanNativeError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'MycanNativeError'
    this.code = code
  }
}

function toNativeError(error: unknown): MycanNativeError {
  if (error instanceof MycanNativeError) return error
  const code =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'number'
      ? (error as { code: number }).code
      : -1
  const message = error instanceof Error ? error.message : String(error)
  return new MycanNativeError(code, message)
}

/** One open MYCAN device handle (shared by its channels). */
export class MycanDevice {
  private readonly native: any
  private readonly listeners = new Set<MycanEventListener>()
  private closed = false

  constructor(path: string) {
    this.native = new MycanAddon.MycanDevice(path, (event: MycanEvent) => {
      for (const listener of [...this.listeners]) listener(event)
    })
  }

  onEvent(listener: MycanEventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async start(channel: number, flags: number, timing: MycanTiming): Promise<void> {
    this.checkOpen()
    try {
      await this.native.start(channel, flags, timing)
    } catch (error) {
      throw toNativeError(error)
    }
  }

  async stop(channel: number): Promise<void> {
    this.checkOpen()
    try {
      await this.native.stop(channel)
    } catch (error) {
      throw toNativeError(error)
    }
  }

  async send(channel: number, id: number, flags: number, data: Buffer): Promise<number> {
    this.checkOpen()
    try {
      return (await this.native.send(channel, id, flags, data)) as number
    } catch (error) {
      throw toNativeError(error)
    }
  }

  async status(channel: number): Promise<MycanStatus> {
    this.checkOpen()
    try {
      return (await this.native.status(channel)) as MycanStatus
    } catch (error) {
      throw toNativeError(error)
    }
  }

  async filter(channel: number, extended: boolean, id: number, mask: number): Promise<void> {
    this.checkOpen()
    try {
      await this.native.filter(channel, extended, id, mask)
    } catch (error) {
      throw toNativeError(error)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.listeners.clear()
    try {
      this.native.close()
    } catch {
      // Native handle may already be finalized during shutdown.
    }
  }

  private checkOpen(): void {
    if (this.closed) throw new MycanNativeError(-1, 'MYCAN device is closed')
  }
}

export function listMycanDevices(): MycanDeviceInfo[] {
  if (process.platform !== 'win32') return []
  return MycanAddon.listDevices() as MycanDeviceInfo[]
}

interface SharedDevice {
  device: MycanDevice
  refs: number
}

const openedDevices = new Map<string, SharedDevice>()

export function acquireMycanDevice(
  path: string,
  listener: MycanEventListener
): { device: MycanDevice; release: () => void } {
  let entry = openedDevices.get(path)
  if (!entry) {
    entry = { device: new MycanDevice(path), refs: 0 }
    openedDevices.set(path, entry)
  }
  entry.refs++
  const off = entry.device.onEvent(listener)
  let released = false
  return {
    device: entry.device,
    release: () => {
      if (released) return
      released = true
      off()
      entry.refs--
      if (entry.refs <= 0) {
        openedDevices.delete(path)
        entry.device.close()
      }
    }
  }
}

export function closeAllMycanDevices(): void {
  for (const entry of openedDevices.values()) entry.device.close()
  openedDevices.clear()
}

process.once('exit', closeAllMycanDevices)
