import { SerialPort } from 'serialport'
import net from 'net'
import type { ORTIFile } from 'src/renderer/src/database/ortiParse'
import { Worker } from 'worker_threads'
import { OsEvent } from '../share/osEvent'
import { OsTraceLOG } from '../log'
import { getTsUs } from '../share/can'
import path from 'path'
import workerPath from './worker?modulePath'
import { OsTraceParser } from './parser'
import fs from 'fs'

export default class TraceItem {
  private serialPort?: SerialPort
  private tcpSocket?: net.Socket
  private worker?: Worker
  private parser?: OsTraceParser
  private log!: OsTraceLOG
  private systemTs: number = 0
  private offsetTs?: number
  private cnt = 0
  private closeFlag = false
  constructor(
    public orti: ORTIFile,
    projectPath: string
  ) {
    this.orti = orti
    let logFile = this.orti.recordFile?.name
    if (this.orti.recordFile?.enable && logFile) {
      if (!path.isAbsolute(logFile)) {
        logFile = path.join(projectPath, logFile)
      }
      logFile = path.resolve(logFile)
    }
    this.log = new OsTraceLOG(this.orti.name, this.orti.recordFile?.enable ? logFile : undefined)
    this.systemTs = getTsUs()

    if (this.orti.connector) {
      if (this.orti.connector.type === 'SerialPort') {
        // Create parser for serial port data
        this.parser = new OsTraceParser(this.orti, {
          onEvent: (osEvent, realTs) => {
            const ts = getTsUs() - this.systemTs
            if (this.offsetTs == undefined) {
              this.offsetTs = realTs - ts
            }
            this.cnt++
            // For serial port, emit immediately (no queue)
            this.log.osEvent(realTs - this.offsetTs, osEvent)
          },
          onError: (error) => {
            const ts = getTsUs() - this.systemTs
            this.log.error(ts, error)
          },
          getEventLength: () => {
            return 0
          }
        })

        this.serialPort = new SerialPort({
          path: this.orti.connector.device,
          baudRate: parseInt(this.orti.connector.options.baudRate),
          dataBits: parseInt(this.orti.connector.options.dataBits) as any,
          parity: this.orti.connector.options.parity as 'none' | 'even' | 'odd',
          stopBits: parseInt(this.orti.connector.options.stopBits) as any,
          autoOpen: true
        })
        this.serialPort.on('data', (data: Buffer) => {
          // Use synchronous parsing for serial port - no async issues
          // For serial port, process all available frames (no limit needed as data comes in small chunks)
          this.parser!.parseBinaryDataSync(data, Number.MAX_SAFE_INTEGER)
        })
      } else if (this.orti.connector.type === 'TCP') {
        this.parser = new OsTraceParser(this.orti, {
          onEvent: (osEvent, realTs) => {
            const ts = getTsUs() - this.systemTs
            if (this.offsetTs == undefined) {
              this.offsetTs = realTs - ts
            }
            this.cnt++
            this.log.osEvent(realTs - this.offsetTs, osEvent)
          },
          onError: (error) => {
            const ts = getTsUs() - this.systemTs
            this.log.error(ts, error)
          },
          getEventLength: () => {
            return 0
          }
        })

        const host = this.orti.connector.options.ipAddress || '127.0.0.1'
        const port = parseInt(this.orti.connector.options.port || '4567', 10)
        this.tcpSocket = net.createConnection({ host, port })
        this.tcpSocket.setNoDelay(true)
        this.tcpSocket.on('data', (data: Buffer) => {
          if (this.closeFlag) {
            return
          }
          this.parser!.parseBinaryDataSync(data, Number.MAX_SAFE_INTEGER)
        })
        this.tcpSocket.on('error', (err: Error) => {
          if (this.closeFlag) {
            return
          }
          const ts = getTsUs() - this.systemTs
          this.log.error(ts, `TCP connector (${host}:${port}) error: ${err.message}`)
        })
      } else if (
        this.orti.connector.type === 'BinaryFile' ||
        this.orti.connector.type === 'CSVFile'
      ) {
        let filePath = this.orti.connector.options.file
        if (!path.isAbsolute(filePath)) {
          filePath = path.join(projectPath, filePath)
        }
        if (!fs.existsSync(filePath)) {
          global.sysLog.error(`file ${filePath} not found`)
          return
        }

        // Create worker to handle file processing
        this.worker = new Worker(workerPath, {
          workerData: {
            orti: this.orti,
            filePath: filePath
          }
        })

        // Handle messages from worker
        this.worker.on('message', (message: any) => {
          if (this.closeFlag) {
            return
          }
          switch (message.type) {
            case 'event': {
              // Directly log the event received from worker
              const event = message.data
              for (const item of event) {
                this.log.osEvent(item.realTs, item.osEvent)
                this.cnt++
              }

              break
            }
            case 'offsetTs': {
              this.offsetTs = message.data
              break
            }
            case 'error': {
              const ts = getTsUs() - this.systemTs
              this.log.error(ts, message.data)
              break
            }
            case 'end':
              // File reading completed
              break
          }
        })

        this.worker.on('error', (error) => {
          const ts = getTsUs() - this.systemTs
          this.log.error(ts, `Worker error: ${error.message}`)
        })

        this.worker.on('exit', (code) => {
          if (code !== 0) {
            const ts = getTsUs() - this.systemTs
            this.log.error(ts, `Worker exited with code ${code}`)
          }
        })
      }
    }
  }
  getOffsetTs() {
    return this.offsetTs
  }
  async close() {
    this.log?.close()
    this.closeFlag = true
    this.parser?.close()
    const tasks: Promise<void>[] = []
    if (this.serialPort) {
      tasks.push(
        new Promise<void>((resolve) => {
          this.serialPort!.close(() => {
            resolve()
          })
        })
      )
    }
    if (this.tcpSocket) {
      tasks.push(
        new Promise<void>((resolve) => {
          this.tcpSocket!.removeAllListeners()
          this.tcpSocket!.destroy()
          resolve()
        })
      )
    }
    if (this.worker) {
      this.worker.postMessage({ type: 'close' })
      tasks.push(
        this.worker.terminate().then(() => {
          return
        })
      )
    }
    await Promise.all(tasks)
  }
}
