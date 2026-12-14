import fs from 'fs'
import { getTsUs } from '../share/can'
import winston, { format } from 'winston'
import {
  ASC_END,
  ASC_EOL,
  formatAscHeader,
  formatCanError,
  formatCanMessage,
  formatLinError,
  formatLinEvent,
  formatLinMessage
} from '../share/asc'

export { formatAscArbitrationId, formatCanMessage, isExtendedCanId } from '../share/asc'

let measurementOrigin: { startUs: number; wallMs: number } | undefined

/**
 * Wall-clock time (ms since epoch) of `global.startTs`, the origin of logged frame timestamps.
 * Sample once per measurement so Trace and lazily opened loggers share the same millisecond.
 */
export function getMeasurementStartMs(): number {
  const startUs = global.startTs
  if (typeof startUs !== 'number') return Date.now()
  if (measurementOrigin?.startUs !== startUs) {
    measurementOrigin = { startUs, wallMs: Math.round(Date.now() - (getTsUs() - startUs) / 1000) }
  }
  return measurementOrigin.wallMs
}

function ascFormat(method: string[]): winston.Logform.Format {
  return format((info: any, opts: any) => {
    if (typeof info.message === 'string') {
      return info
    }
    const method = info.message.method
    if (opts.method.indexOf(method) == -1) {
      return false
    }

    const channel = global.deviceIndexMap.get(info.message.deviceId) ?? 1
    const data = info.message.data
    const seconds = data.ts / 1000_000

    let messageLine = ''

    switch (method) {
      case 'canBase':
        messageLine = formatCanMessage(data, channel, seconds)
        break
      case 'linBase':
        messageLine = formatLinMessage(data, channel, seconds)
        break
      case 'linError':
        messageLine = formatLinError(data.msg, data.data, channel, seconds)
        break
      case 'linEvent':
        messageLine = formatLinEvent(data.msg, channel, seconds)
        break
      case 'canError':
        messageLine = formatCanError(channel, seconds)
        break
    }
    if (!messageLine) {
      return false
    }

    info[Symbol.for('message')] = messageLine
    return info
  })({
    method: method
  })
}

class FileTransport extends winston.transports.File {
  devices: string[]
  isinit = false
  closed = false
  private closePromise?: Promise<void>

  constructor(opts: winston.transports.FileTransportOptions, devices: string[]) {
    super(opts)
    this.devices = devices
  }

  log(info: any, callback: any) {
    if (this.closed) {
      callback()
      return
    }
    if (super.log) {
      if (this.isinit == false) {
        const header = formatAscHeader(new Date(getMeasurementStartMs()))
        super.log({ level: 'info', [Symbol.for('message')]: header }, () => {})
        this.isinit = true
      }

      super.log(info, callback)
    }
  }

  public waitForClose(): Promise<void> {
    return this.closePromise ?? Promise.resolve()
  }

  public close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    if (super.log) {
      if (!this.isinit) {
        const header = formatAscHeader(new Date(getMeasurementStartMs()))
        super.log({ level: 'info', [Symbol.for('message')]: header }, () => {})
        this.isinit = true
      }
      super.log({ level: 'info', [Symbol.for('message')]: ASC_END }, () => {})
    }
    const self = this as unknown as { _dest?: fs.WriteStream; _opening?: boolean }
    this.closePromise = new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      const waitDest = (dest?: fs.WriteStream) => {
        if (dest && !dest.closed && !dest.destroyed) {
          dest.once('close', finish)
          dest.once('error', finish)
        } else {
          setImmediate(finish)
        }
      }
      if (self._dest) {
        waitDest(self._dest)
      } else if (self._opening) {
        this.once('open', () => waitDest(self._dest))
        this.once('error', finish)
      } else {
        setImmediate(finish)
      }
    })
    if (super.close) {
      super.close()
    }
  }
}

export default (filePath: string, devices: string[], method: string[]) => {
  return new FileTransport(
    {
      format: ascFormat(method),
      filename: filePath,
      eol: ASC_EOL,
      options: {
        flags: 'w'
      },
      level: 'debug'
    },
    devices
  )
}
