import { SerialPort } from 'serialport'
import {
  CanAddr,
  CanBaseInfo,
  CanDevice,
  CanError,
  CAN_ERROR_ID,
  CanMessage,
  CanMsgType,
  CAN_ID_TYPE,
  getTsUs,
  getDlcByLen
} from '../../share/can'
import { EventEmitter } from 'events'
import { priorityQueue, type AsyncPriorityQueue } from 'async'
import { v4 } from 'uuid'
import { TpError, CanTp, TP_ERROR_ID } from '../cantp'
import { CanLOG } from '../../log'
import { CanBase, type CanTxOptions } from '../base'

// SLCAN Protocol Constants
const SLCAN_MTU = 40
const SLCAN_STD_ID_LEN = 3
const SLCAN_EXT_ID_LEN = 8
const SLCAN_BAUD_RATE = 1000000

// SLCAN Bitrate Commands
const SLCAN_BITRATE_COMMANDS: Record<number, string> = {
  10000: 'S0',
  20000: 'S1',
  50000: 'S2',
  100000: 'S3',
  125000: 'S4',
  250000: 'S5',
  500000: 'S6',
  750000: 'S7',
  800000: 'S8',
  83333: 'S9',
  1000000: 'S8'
}

// SLCAN CANFD Bitrate Commands
const SLCAN_CANFD_BITRATE_COMMANDS: Record<number, string> = {
  2000000: 'Y2',
  5000000: 'Y5'
}

// WeAct Studio USB2CANFD V2 (STM32G431, 60MHz FDCAN clock)
// https://github.com/WeActStudio/WeActStudio.USB2CANFDV2.SLCAN_Firmware
const WEACT_CAN_CLOCK = 60000000
const WEACT_BITRATE_COMMANDS: Record<number, string> = {
  10000: 'S0',
  20000: 'S1',
  50000: 'S2',
  100000: 'S3',
  125000: 'S4',
  250000: 'S5',
  500000: 'S6',
  800000: 'S7',
  1000000: 'S8',
  83333: 'S9',
  75000: 'SA',
  62500: 'SB',
  33333: 'SC',
  5000: 'SD'
}
const WEACT_CANFD_BITRATE_COMMANDS: Record<number, string> = {
  1000000: 'Y1',
  2000000: 'Y2',
  3000000: 'Y3',
  4000000: 'Y4',
  5000000: 'Y5'
}

// SLCAN error response (BEL), sent without a trailing CR
const SLCAN_ERR_BYTE = 0x07

type SlcanDeviceKind = 'canable1' | 'canable2' | 'weact'

/**
 * Build a custom `Sddxxyy`/`Yddxxyy` bit timing command for the WeAct firmware.
 * bitrate = clock / (div * (1 + seg1 + seg2)), sample point ~80%
 */
function weactCustomBitrateCmd(
  cmd: 'S' | 'Y',
  freq: number,
  limit: { div: number; seg1: [number, number]; seg2: [number, number] }
): string | undefined {
  const hex = (v: number) => v.toString(16).toUpperCase().padStart(2, '0')
  for (let div = 1; div <= limit.div; div++) {
    const total = WEACT_CAN_CLOCK / (div * freq)
    if (!Number.isInteger(total)) continue
    const seg2 = Math.max(limit.seg2[0], Math.round(total * 0.2))
    const seg1 = total - 1 - seg2
    if (seg2 > limit.seg2[1] || seg1 < limit.seg1[0] || seg1 > limit.seg1[1]) continue
    return cmd + hex(div) + hex(seg1) + hex(seg2)
  }
  return undefined
}

// Write operation interface
interface WriteOperation {
  id: number
  msgType: CanMsgType
  data: Buffer
  extra?: CanTxOptions
  clearWait?: () => void
  resolve: (value: number) => void
  reject: (reason: CanError) => void
}

export class SLCAN_CAN extends CanBase {
  override get txConfirmation(): 'queued' {
    // Serial drain is not a CAN controller TX acknowledgement.
    return 'queued'
  }
  override transportTimeUs(type: CanMsgType, payloadLength: number) {
    // Command, identifier, DLC, hexadecimal payload and CR, at 8N1.
    const idChars = type.idType === CAN_ID_TYPE.EXTENDED ? SLCAN_EXT_ID_LEN : SLCAN_STD_ID_LEN
    const chars = 3 + idChars + (type.remote ? 0 : 2 * payloadLength)
    return Math.ceil((chars * 10 * 1e6) / SLCAN_BAUD_RATE) + (this.info.slcanDelay ?? 0) * 1000
  }
  id: string
  info: CanBaseInfo
  log: CanLOG
  event = new EventEmitter()
  private serialPort: SerialPort

  private readAbort = new AbortController()

  private rejectBaseMap = new Map<
    number,
    {
      reject: (reason: CanError) => void
      msgType: CanMsgType
    }
  >()
  private cnt = 0
  private startTime = getTsUs()

  private closed = false
  private rxBuffer = Buffer.alloc(0)
  private msgQueue: string[] = []

  // Write queue to serialize write operations
  private writeQueue: AsyncPriorityQueue<WriteOperation>
  private isWriting = false

  // Device kind by serial port path, filled by getValidDevices()
  private static deviceKinds = new Map<string, SlcanDeviceKind>()
  private kind?: SlcanDeviceKind
  private lastErrLogTs = 0

  constructor(baseInfo: CanBaseInfo) {
    super()
    this.info = baseInfo

    this.id = this.info.id
    this.log = new CanLOG('SLCAN', this.info.name, this.id, this.event)
    this.attachCanMessage(this.busloadCb)

    // Initialize write queue
    this.writeQueue = priorityQueue(async (operation: WriteOperation) => {
      await this.processWriteOperation(operation)
    }, 1) // Concurrency of 1 ensures serialized writes

    // Create and open serial port directly
    this.serialPort = new SerialPort({
      path: this.info.handle,
      baudRate: SLCAN_BAUD_RATE,
      dataBits: 8,
      parity: 'none',
      stopBits: 1,
      autoOpen: true
    })

    // Set up event handlers
    this.kind = SLCAN_CAN.deviceKinds.get(this.info.handle)

    if (this.kind) {
      this.initDevice()
    } else {
      // Device list not scanned yet (e.g. project opened directly), detect by VID/PID first.
      // Hold outgoing frames until the channel has been configured and opened.
      this.writeQueue.pause()
      SerialPort.list()
        .then((ports) => {
          const port = ports.find((p) => p.path === this.info.handle)
          const kind =
            (port && SLCAN_CAN.detectKind(port.vendorId, port.productId)?.kind) || 'canable2'
          this.kind = kind
          SLCAN_CAN.deviceKinds.set(this.info.handle, kind)
        })
        .catch(() => {
          this.kind = 'canable2'
        })
        .then(() => {
          if (this.closed) return
          try {
            this.initDevice()
          } catch (e) {
            this.log.error(this.getTs(), e instanceof Error ? e.message : String(e))
          }
          this.writeQueue.resume()
        })
    }

    // Start reading
    this.startReading()

    this.serialPort.on('error', (err) => {
      if (!this.closed) {
        this.log.error(this.getTs(), `Serial port error: ${err.message}`)
        this.close(true, err.message)
      }
    })

    this.serialPort.on('close', () => {
      if (!this.closed) {
        this.log.error(this.getTs(), 'Serial port closed')
        this.close(true, 'Serial port closed')
      }
    })
  }

  private initDevice() {
    if (this.kind === 'weact') {
      this.initWeAct()
    } else {
      this.initCanable()
    }
  }

  static detectKind(
    vendorId?: string,
    productId?: string
  ): { kind: SlcanDeviceKind; name: string } | undefined {
    const vid = parseInt(vendorId ?? '0', 16)
    const pid = parseInt(productId ?? '0', 16)
    if (vid === 0xad50 && pid === 0x60c4) {
      // CANable 1.0 or similar ST USB CDC device
      return { kind: 'canable1', name: 'CANable 1.0' }
    } else if (vid === 0x16d0 && pid === 0x117e) {
      // CANable 2.0
      return { kind: 'canable2', name: 'CANable 2.0' }
    } else if (vid === 0x0483 && pid === 0x5740) {
      // WeAct Studio USB2CANFD V2 (STM32 virtual COM port)
      return { kind: 'weact', name: 'WeAct USB2CANFD' }
    }
    return undefined
  }

  private initWeAct() {
    const nominalCmd =
      WEACT_BITRATE_COMMANDS[this.info.bitrate.freq] ??
      weactCustomBitrateCmd('S', this.info.bitrate.freq, {
        div: 255,
        seg1: [2, 255],
        seg2: [2, 128]
      })
    if (!nominalCmd) {
      throw new CanError(
        CAN_ERROR_ID.CAN_PARAM_ERROR,
        { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false },
        undefined,
        `Unsupported CAN bitrate: ${this.info.bitrate.freq} Hz`
      )
    }
    let dataCmd: string | undefined
    if (this.info.canfd && this.info.bitratefd) {
      dataCmd =
        WEACT_CANFD_BITRATE_COMMANDS[this.info.bitratefd.freq] ??
        weactCustomBitrateCmd('Y', this.info.bitratefd.freq, {
          div: 32,
          seg1: [1, 32],
          seg2: [1, 16]
        })
      if (!dataCmd) {
        throw new CanError(
          CAN_ERROR_ID.CAN_PARAM_ERROR,
          { idType: CAN_ID_TYPE.STANDARD, canfd: true, brs: false, remote: false },
          undefined,
          `Unsupported CANFD bitrate: ${this.info.bitratefd.freq} Hz`
        )
      }
    }
    // Channel must be closed before changing bitrate/mode (it may be left open by a previous session)
    this.serialPort.write('C\r')
    this.serialPort.write(nominalCmd + '\r')
    if (dataCmd) {
      this.serialPort.write(dataCmd + '\r')
    }
    this.serialPort.write(this.info.silent ? 'M1\r' : 'M0\r')
    this.serialPort.write('O\r')
  }

  private initCanable() {
    // Set CAN bitrate
    const bitrateCmd = SLCAN_BITRATE_COMMANDS[this.info.bitrate.freq]
    if (bitrateCmd) {
      this.serialPort.write(bitrateCmd + '\r')
    } else {
      // Throw error for unsupported bitrate
      throw new CanError(
        CAN_ERROR_ID.CAN_PARAM_ERROR,
        { idType: CAN_ID_TYPE.STANDARD, canfd: false, brs: false, remote: false },
        undefined,
        `Unsupported CAN bitrate: ${this.info.bitrate.freq} Hz`
      )
    }

    // Set CANFD bitrate if supported
    if (this.info.canfd && this.info.bitratefd) {
      const canfdBitrateCmd = SLCAN_CANFD_BITRATE_COMMANDS[this.info.bitratefd.freq]
      if (canfdBitrateCmd) {
        this.serialPort.write(canfdBitrateCmd + '\r')
      } else {
        // Throw error for unsupported CANFD bitrate
        throw new CanError(
          CAN_ERROR_ID.CAN_PARAM_ERROR,
          { idType: CAN_ID_TYPE.STANDARD, canfd: true, brs: false, remote: false },
          undefined,
          `Unsupported CANFD bitrate: ${this.info.bitratefd.freq} Hz`
        )
      }
    }

    // Open CAN port
    this.serialPort.write('O\r')
  }

  static getValidDevices(): Promise<CanDevice[]> {
    return new Promise((r, j) => {
      const devices: CanDevice[] = []

      // Get available serial ports
      SerialPort.list()
        .then((ports) => {
          ports.forEach((port, index) => {
            // Check if this is a supported SLCAN device based on vendor and product IDs
            const detected = SLCAN_CAN.detectKind(port.vendorId, port.productId)

            if (detected) {
              SLCAN_CAN.deviceKinds.set(port.path, detected.kind)
              devices.push({
                label: `${port.path} (${detected.name})`,
                id: port.path,
                handle: port.path,
                busy: false,
                serialNumber: port.serialNumber
              })
            }
          })
          r(devices)
        })
        .catch((err) => {
          j(err)
        })
    })
  }

  static getLibVersion(): string {
    return '0.9'
  }
  private startReading(): void {
    if (!this.serialPort) return

    this.serialPort.on('data', (data: Buffer) => {
      // Error responses (BEL) have no trailing CR, strip them so they don't corrupt the next frame
      if (data.includes(SLCAN_ERR_BYTE)) {
        data = Buffer.from(data.filter((b) => b !== SLCAN_ERR_BYTE))
        const ts = this.getTs()
        if (ts - this.lastErrLogTs > 1000000) {
          this.lastErrLogTs = ts
          this.log.error(ts, 'SLCAN device returned error (command rejected or transmit failed)')
        }
      }
      this.rxBuffer = Buffer.concat([this.rxBuffer, data])
      this.processRxBuffer()
    })
  }

  private processRxBuffer(): void {
    while (this.rxBuffer.length > 0) {
      const crIndex = this.rxBuffer.indexOf('\r')
      if (crIndex === -1) break

      const line = this.rxBuffer.subarray(0, crIndex).toString('ascii')
      this.rxBuffer = this.rxBuffer.subarray(crIndex + 1)

      if (line.length > 0) {
        this.parseMessage(line)
      }
    }
  }

  private parseMessage(line: string): void {
    if (line.length < 4) return
    const command = line[0]
    // const data = line.slice(1)

    switch (command) {
      case 'T': // Standard CAN data frame
      case 't': // Standard CAN data frame
      case 'R': // Extended CAN remote frame
      case 'r': // Standard CAN remote frame
      case 'D': // Extended CANFD data frame
      case 'd': // Standard CANFD data frame
      case 'B': // Extended CANFD data frame with BRS
      case 'b': // Standard CANFD data frame with BRS
        this.parseCanMessage(line)
        break
      case 'z': // CANFD data frame (alternative format)
      case 'Z': // Extended CANFD data frame (alternative format)
        this.parseCanFdMessage(line)
        break
      case '7': // Error frame
        this.log.error(this.getTs(), 'CAN error frame received')
        break
      case 'A': // Acknowledgement
        // Handle ACK if needed
        break
      default:
        // Unknown command, ignore
        break
    }
  }

  private parseCanMessage(line: string): void {
    const command = line[0]
    const data = line.slice(1)

    // Parse ID
    let idLength = 3 // Standard ID
    let isExtended = false
    let isRemote = false
    let isCanFd = false
    let hasBrs = false

    if (command >= 'A' && command <= 'Z') {
      isExtended = true
      idLength = 8
    }

    if (command === 'r' || command === 'R') {
      isRemote = true
    }

    if (command === 'd' || command === 'D' || command === 'b' || command === 'B') {
      isCanFd = true
      if (command === 'b' || command === 'B') {
        hasBrs = true
      }
    }

    if (data.length < idLength + 1) {
      this.log.error(this.getTs(), `Data too short: ${data.length} expected: ${idLength + 1}`)
      return
    }

    const idHex = data.slice(0, idLength)
    const dlcHex = data.slice(idLength, idLength + 1)
    const dataHex = data.slice(idLength + 1)

    // Validate hex strings
    if (!/^[0-9A-Fa-f]+$/.test(idHex)) {
      this.log.error(this.getTs(), `Invalid ID hex: ${idHex}`)
      return
    }

    if (!/^[0-9A-Fa-f]+$/.test(dlcHex)) {
      this.log.error(this.getTs(), `Invalid DLC hex: ${dlcHex}`)
      return
    }

    if (!/^[0-9A-Fa-f]*$/.test(dataHex)) {
      this.log.error(this.getTs(), `Invalid data hex: ${dataHex}`)
      return
    }

    const canId = parseInt(idHex, 16)
    const dlc = parseInt(dlcHex, 16)

    // Validate parsed values
    if (isNaN(canId)) {
      this.log.error(this.getTs(), `Failed to parse CAN ID: ${idHex}`)
      return
    }

    if (isNaN(dlc)) {
      this.log.error(this.getTs(), `Failed to parse DLC: ${dlcHex}`)
      return
    }

    // Validate DLC range
    if (dlc > 0xf) {
      this.log.error(this.getTs(), `DLC out of range: ${dlc} (max 15)`)
      return
    }

    if (!isCanFd && dlc > 8) {
      this.log.error(this.getTs(), `Standard CAN DLC out of range: ${dlc} (max 8)`)
      return
    }

    // Convert DLC to actual length
    let dataLength = dlc
    if (isCanFd && dlc > 8) {
      switch (dlc) {
        case 0x9:
          dataLength = 12
          break
        case 0xa:
          dataLength = 16
          break
        case 0xb:
          dataLength = 20
          break
        case 0xc:
          dataLength = 24
          break
        case 0xd:
          dataLength = 32
          break
        case 0xe:
          dataLength = 48
          break
        case 0xf:
          dataLength = 64
          break
        default:
          this.log.error(this.getTs(), `Invalid CANFD DLC: ${dlc}`)
          return
      }
    }

    // Remote frames carry only the DLC, no data bytes
    if (isRemote) {
      dataLength = 0
    }

    // Validate data length
    if (dataHex.length < dataLength * 2) {
      this.log.error(
        this.getTs(),
        `Data hex too short: ${dataHex.length} expected: ${dataLength * 2} for ${dataLength} bytes`
      )
      return
    }

    // Parse data bytes - each byte is represented by 2 hex characters
    const messageData = Buffer.alloc(dataLength)
    for (let i = 0; i < dataLength && i * 2 < dataHex.length; i++) {
      const byteHex = dataHex.slice(i * 2, i * 2 + 2)
      if (byteHex.length === 2) {
        const byteValue = parseInt(byteHex, 16)
        if (isNaN(byteValue)) {
          this.log.error(this.getTs(), `Failed to parse data byte ${i}: ${byteHex}`)
          return
        }
        messageData[i] = byteValue
      } else {
        this.log.error(this.getTs(), `Incomplete data byte ${i}: ${byteHex}`)
        return
      }
    }

    const ts = this.getTs()

    const message: CanMessage = {
      dir: 'IN',
      id: canId,
      data: messageData,
      ts: ts,
      msgType: {
        idType: isExtended ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
        canfd: isCanFd,
        brs: hasBrs,
        remote: isRemote
      },
      device: this.info.name,
      database: this.info.database
    }

    this.log.canBase(message)
    this.event.emit(this.getReadBaseId(canId, message.msgType), message)
  }

  private parseCanFdMessage(line: string): void {
    // Alternative CANFD format parsing
    // Implementation similar to parseCanMessage but for 'z'/'Z' format
    this.parseCanMessage(line)
  }

  close(isReset = false, msg?: string) {
    if (this.closed) return
    if (!isReset) {
      this.closed = true
      this._close()
    }
    try {
      this.readAbort.abort()

      // Reject queued writes before clearing them so no task stays busy forever.
      this.writeQueue.remove(({ data: item }) => {
        item.clearWait?.()
        item.reject(
          new CanError(
            isReset ? CAN_ERROR_ID.CAN_BUS_ERROR : CAN_ERROR_ID.CAN_BUS_CLOSED,
            item.msgType,
            item.data,
            msg
          )
        )
        return true
      })
      this.writeQueue.kill()

      for (const [key, value] of this.rejectBaseMap) {
        value.reject(
          new CanError(
            isReset ? CAN_ERROR_ID.CAN_BUS_ERROR : CAN_ERROR_ID.CAN_BUS_CLOSED,
            value.msgType,
            undefined,
            msg
          )
        )
      }
      this.rejectBaseMap.clear()

      if (!isReset) {
        this.log.close()

        this.serialPort.write('C\r') // Close CAN port
        this.serialPort.flush()
        this.serialPort.close()

        this.event.emit('close', msg)
      }
    } catch (e) {
      // Ignore errors during close
    }
  }

  setOption(option: string, value: any): any {
    return this._setOption(option, value)
  }

  getReadId(addr: CanAddr): string {
    return `read-${addr.canIdTx}-${addr.canIdRx}-${addr.addrFormat}-${addr.addrType}`
  }

  readBase(
    id: number,
    msgType: CanMsgType,
    timeout: number
  ): Promise<{ data: Buffer; ts: number }> {
    return new Promise<{ data: Buffer; ts: number }>(
      (
        resolve: (value: { data: Buffer; ts: number }) => void,
        reject: (reason: CanError) => void
      ) => {
        const cmdId = this.getReadBaseId(id, msgType)
        const cnt = this.cnt
        this.cnt++
        this.rejectBaseMap.set(cnt, { reject, msgType })

        this.readAbort.signal.addEventListener('abort', () => {
          if (this.rejectBaseMap.has(cnt)) {
            this.rejectBaseMap.delete(cnt)
            reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType))
          }
          this.event.off(cmdId, readCb)
        })

        const readCb = (val: any) => {
          clearTimeout(timer)
          if (this.rejectBaseMap.has(cnt)) {
            if (val instanceof CanError) {
              reject(val)
            } else {
              resolve({ data: val.data, ts: val.ts })
            }
            this.rejectBaseMap.delete(cnt)
          }
        }
        const timer = setTimeout(() => {
          this.event.off(cmdId, readCb)
          if (this.rejectBaseMap.has(cnt)) {
            this.rejectBaseMap.delete(cnt)
            reject(new CanError(CAN_ERROR_ID.CAN_READ_TIMEOUT, msgType))
          }
        }, timeout)
        this.event.once(cmdId, readCb)
      }
    )
  }

  writeBase(id: number, msgType: CanMsgType, data: Buffer, extra?: CanTxOptions): Promise<number> {
    if (msgType.canfd && data.length > 64) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data)
    }

    if (!msgType.canfd && data.length > 8) {
      throw new CanError(CAN_ERROR_ID.CAN_PARAM_ERROR, msgType, data)
    }

    return new Promise<number>((resolve, reject) => {
      const signal = extra?.signal
      if (this.closed || signal?.aborted) {
        reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, data))
        return
      }
      const operation: WriteOperation = { id, msgType, data, extra, resolve, reject }
      const cancel = (reason: CAN_ERROR_ID) => {
        // A stalled drain may keep the queue blocked indefinitely.
        this.writeQueue.remove((item) => item.data === operation)
        reject(new CanError(reason, msgType, data))
      }
      if (signal) {
        const onAbort = () => cancel(CAN_ERROR_ID.CAN_BUS_CLOSED)
        signal.addEventListener('abort', onAbort, { once: true })
        operation.clearWait = () => signal.removeEventListener('abort', onAbort)
      } else if (extra?.deadlineUs !== undefined && !extra.kind) {
        // Ordinary frames share one wait budget with the upstream scheduler.
        const remainingUs = extra.deadlineUs - getTsUs()
        if (remainingUs <= 0) {
          reject(new CanError(CAN_ERROR_ID.CAN_WRITE_TIMEOUT, msgType, data))
          return
        }
        const timer = setTimeout(
          () => cancel(CAN_ERROR_ID.CAN_WRITE_TIMEOUT),
          Math.ceil(remainingUs / 1000)
        )
        operation.clearWait = () => clearTimeout(timer)
      }
      const rank = extra?.kind === 'flowControl' ? 0 : extra?.kind === 'periodic' ? 1 : 2
      this.writeQueue.push(operation, rank)
    })
  }
  getTs(): number {
    return getTsUs() - this.startTime
  }
  private async processWriteOperation(operation: WriteOperation): Promise<void> {
    const { id, msgType, data, extra, resolve, reject } = operation
    // From serialPort.write onward the driver owns this transfer.
    operation.clearWait?.()
    if (this.closed || extra?.signal?.aborted) {
      reject(new CanError(CAN_ERROR_ID.CAN_BUS_CLOSED, msgType, data))
      return
    }
    // A drain can resume before an overdue timeout callback has run.
    if (extra?.deadlineUs !== undefined && getTsUs() >= extra.deadlineUs) {
      reject(new CanError(CAN_ERROR_ID.CAN_WRITE_TIMEOUT, msgType, data))
      return
    }

    try {
      const slcanMessage = this.formatSlcanMessage(id, msgType, data)

      // Write to serial port
      await new Promise<void>((writeResolve, writeReject) => {
        this.serialPort.write(slcanMessage + '\r', (err) => {
          if (err) {
            writeReject(new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, data, err.message))
          } else {
            writeResolve()
          }
        })
      })

      const ts = this.getTs()

      const message: CanMessage = {
        dir: 'OUT',
        id: id,
        data: data,
        ts: ts,
        msgType: msgType,
        device: this.info.name,
        database: extra?.database,
        name: extra?.name
      }
      this.log.canBase(message)
      this.event.emit(this.getReadBaseId(id, message.msgType), message)

      // Wait for drain to complete
      await new Promise<void>((drainResolve, drainReject) => {
        this.serialPort.drain((err) => {
          if (err) {
            drainReject(new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, data, err.message))
          } else {
            drainResolve()
          }
        })
      })

      if (this.info.slcanDelay) {
        await new Promise((resolve) => setTimeout(resolve, this.info.slcanDelay))
      }

      resolve(ts)
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      reject(
        error instanceof CanError
          ? error
          : new CanError(CAN_ERROR_ID.CAN_INTERNAL_ERROR, msgType, data, errorMessage)
      )
    }
  }

  private formatSlcanMessage(id: number, msgType: CanMsgType, data: Buffer): string {
    let command = 't' // Standard CAN data frame

    if (msgType.remote) {
      command = msgType.idType === CAN_ID_TYPE.EXTENDED ? 'R' : 'r'
    } else if (msgType.canfd) {
      if (msgType.brs) {
        command = msgType.idType === CAN_ID_TYPE.EXTENDED ? 'B' : 'b'
      } else {
        command = msgType.idType === CAN_ID_TYPE.EXTENDED ? 'D' : 'd'
      }
    } else {
      command = msgType.idType === CAN_ID_TYPE.EXTENDED ? 'T' : 't'
    }

    // Format ID
    const idHex =
      msgType.idType === CAN_ID_TYPE.EXTENDED
        ? id.toString(16).padStart(8, '0')
        : id.toString(16).padStart(3, '0')

    // Format DLC

    if (msgType.canfd && data.length > 8) {
      let maxLen = 64
      if (data.length > 8 && data.length <= 12) {
        maxLen = 12
      } else if (data.length > 12 && data.length <= 16) {
        maxLen = 16
      } else if (data.length > 16 && data.length <= 20) {
        maxLen = 20
      } else if (data.length > 20 && data.length <= 24) {
        maxLen = 24
      } else if (data.length > 24 && data.length <= 32) {
        maxLen = 32
      } else if (data.length > 32 && data.length <= 48) {
        maxLen = 48
      } else if (data.length > 48) {
        maxLen = 64
      } else {
        maxLen = data.length
      }
      data = Buffer.concat([data, Buffer.alloc(maxLen - data.length).fill(0)])
    }
    const dlc = getDlcByLen(data.length, msgType.canfd)

    const dlcHex = dlc.toString(16)

    // Remote frames carry only the DLC, no data bytes
    if (msgType.remote) {
      return command + idHex + dlcHex
    }

    // Format data
    const dataHex = Array.from(data)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')

    return command + idHex + dlcHex + dataHex
  }

  private msgTypeToNumber(msgType: CanMsgType): number {
    let result = 0
    if (msgType.idType === CAN_ID_TYPE.EXTENDED) {
      result |= 0x80000000
    }
    if (msgType.canfd) {
      result |= 0x40000000
    }
    if (msgType.brs) {
      result |= 0x20000000
    }
    if (msgType.remote) {
      result |= 0x10000000
    }
    return result
  }

  getReadBaseId(id: number, msgType: CanMsgType): string {
    const msgTypeNum = this.msgTypeToNumber(msgType)
    return `readBase-${id}-${msgTypeNum}`
  }
}
