import { CRC } from '../worker/crc'
import { OverflowStatus, TaskType, type OsEvent } from '../share/osEvent'
import type { ORTIFile } from 'src/renderer/src/database/ortiParse'
import { Transform, TransformCallback } from 'stream'

/*
V1 Fixed Frame (16 bytes):
|4 byte frame header (0x5A5B5C5D)|4byte timestamp (LSB)|2byte type id(LSB)|2byte type status(LSB)|1byte index|1byte type|1byte coreID|1byte CRC8/Reserved|

V2 Compact Frame (typical 6 bytes, SystemView-inspired LEB128 delta encoding):
|2 byte magic (0xA5 0x5A)|1 byte flags ((coreId&3)<<6 | (status&7)<<3 | (type&7))|1 byte seq|ULEB128 typeId|ULEB128 deltaTs|
*/
const FRAME_HEADER = Buffer.from([0x5a, 0x5b, 0x5c, 0x5d])
const FRAME_HEADER_SIZE = 4
const DATA_LENGTH = 12
const FRAME_LENGTH = FRAME_HEADER_SIZE + DATA_LENGTH
const V2_MAGIC_0 = 0xa5
const V2_MAGIC_1 = 0x5a
const V2_MIN_LENGTH = 6
const crc8 = CRC.buildInCrc('CRC8')!
const EVENT_LENGTH_WATERMARK = 2000

export function encodeUleb128(value: number): number[] {
  let v = Math.max(0, Math.floor(value))
  const out: number[] = []
  do {
    let byte = v & 0x7f
    v = Math.floor(v / 128)
    if (v > 0) byte |= 0x80
    out.push(byte)
  } while (v > 0)
  return out
}

export function decodeUleb128(
  buf: Buffer,
  offset: number
): { value: number; nextOffset: number } | null {
  let value = 0
  let mult = 1
  let pos = offset
  let count = 0
  while (pos < buf.length && count < 8) {
    const byte = buf[pos++]
    value += (byte & 0x7f) * mult
    if ((byte & 0x80) === 0) {
      return { value, nextOffset: pos }
    }
    mult *= 128
    count++
  }
  return null
}

/**
 * Encodes a single OS Trace event using the compact V2 binary format.
 * `deltaTs` is the tick delta from the previous frame on the same core (or absolute ts for the first frame).
 */
export function encodeV2Frame(params: {
  coreId: number
  type: number
  status: number
  typeId: number
  seq: number
  deltaTs: number
}): Buffer {
  const flags = ((params.coreId & 0x03) << 6) | ((params.status & 0x07) << 3) | (params.type & 0x07)
  const idBytes = encodeUleb128(params.typeId)
  const tsBytes = encodeUleb128(params.deltaTs)
  const out = Buffer.alloc(4 + idBytes.length + tsBytes.length)
  out[0] = V2_MAGIC_0
  out[1] = V2_MAGIC_1
  out[2] = flags
  out[3] = params.seq & 0xff
  let pos = 4
  for (const b of idBytes) out[pos++] = b
  for (const b of tsBytes) out[pos++] = b
  return out
}

export class V2StreamEncoder {
  private seqByCore = new Map<number, number>()
  private lastTsByCore = new Map<number, number>()

  encode(params: {
    coreId: number
    type: number
    status: number
    typeId: number
    ts: number
  }): Buffer {
    const seq = this.seqByCore.get(params.coreId) ?? 0
    const prevTs = this.lastTsByCore.get(params.coreId)
    const deltaTs = prevTs === undefined ? params.ts : Math.max(0, params.ts - prevTs)
    this.seqByCore.set(params.coreId, (seq + 1) & 0xff)
    this.lastTsByCore.set(params.coreId, params.ts)
    return encodeV2Frame({
      coreId: params.coreId,
      type: params.type,
      status: params.status,
      typeId: params.typeId,
      seq,
      deltaTs
    })
  }
}

export interface ParseCallbacks {
  onEvent: (osEvent: OsEvent, realTs: number) => void
  onError: (error: string) => void
  getEventLength: () => number
}

export class OsTraceParser {
  private leftBuffer: Buffer = Buffer.alloc(0)
  private leftCsvBuffer: string = ''
  private indexByCore: Map<number, number> = new Map()
  private lastRawTimestampByCore: Map<number, number> = new Map()
  private lastFullTimestampByCore: Map<number, number> = new Map()
  private tsOverflowByCore: Map<number, number> = new Map()
  private closeFlag = false
  private flushFlag = false

  constructor(
    private orti: ORTIFile,
    private callbacks: ParseCallbacks,
    private checkCRC = false,
    private emitOverflowEvents = true
  ) {}

  getRealTs(ts: number, coreID = 0) {
    const overflow = this.tsOverflowByCore.get(coreID) ?? 0
    return ts + overflow * 0x1_0000_0000
  }

  async delay(ms: number) {
    await new Promise((resolve) => setTimeout(resolve, ms))
  }
  close() {
    this.closeFlag = true
  }
  flush() {
    this.flushFlag = true
  }

  private emitParsedFrame(
    coreID: number,
    type: number,
    typeId: number,
    typeStatus: number,
    currentIndex: number,
    rawTs: number,
    rawHexForError: string
  ) {
    const prevFullTs = this.lastFullTimestampByCore.get(coreID)

    // Check index continuity per core
    const coreIndex = this.indexByCore.get(coreID)
    if (coreIndex == undefined) {
      this.indexByCore.set(coreID, currentIndex)
    } else {
      const expectedIndex = (coreIndex + 1) & 0xff
      if (currentIndex != expectedIndex) {
        const lostCount = (currentIndex - expectedIndex) & 0xff || 1
        this.callbacks.onError(
          `Index mismatch on core ${coreID}! Expected: ${expectedIndex}, Received: ${currentIndex}, Lost: ${lostCount}, Block: ${rawHexForError}`
        )
        if (this.emitOverflowEvents) {
          const gapStart = prevFullTs !== undefined ? prevFullTs : rawTs
          const gapRealTs = rawTs / this.orti.cpuFreq
          const overflowEvt: OsEvent = {
            index: currentIndex,
            database: this.orti.id,
            type: TaskType.OVERFLOW,
            id: 0,
            status: OverflowStatus.GAP,
            coreId: coreID,
            ts: rawTs,
            tsNs: Math.round((rawTs * 1000) / this.orti.cpuFreq),
            prevTs: gapStart,
            lostCount,
            comment: `Lost ${lostCount} frame(s) on Core ${coreID}`
          }
          this.callbacks.onEvent(overflowEvt, gapRealTs)
        }
      }
      this.indexByCore.set(coreID, currentIndex)
    }

    this.lastFullTimestampByCore.set(coreID, rawTs)

    const realTs = rawTs / this.orti.cpuFreq
    const osEvent: OsEvent = {
      index: currentIndex,
      database: this.orti.id,
      type: type,
      id: typeId,
      status: typeStatus,
      coreId: coreID,
      ts: rawTs,
      tsNs: Math.round((rawTs * 1000) / this.orti.cpuFreq),
      comment: ''
    }

    this.callbacks.onEvent(osEvent, realTs)
  }

  // Synchronous core function for parsing V1 (16B fixed) and V2 (compact LEB128 delta) binary data
  // Returns: hasMore - indicates if there's more complete data to process
  parseBinaryDataSync(data: Buffer, maxFrames: number): boolean {
    if (data.length > 0) {
      this.leftBuffer = this.leftBuffer.length > 0 ? Buffer.concat([this.leftBuffer, data]) : data
    }

    while (this.leftBuffer.length >= 2 && !this.closeFlag) {
      // Find earliest V1 (5A 5B 5C 5D) or V2 (A5 5A) sync header
      let headerIndex = -1
      let headerVersion: 1 | 2 = 1
      const len = this.leftBuffer.length
      for (let i = 0; i <= len - 2; i++) {
        const b0 = this.leftBuffer[i]
        if (
          b0 === FRAME_HEADER[0] &&
          i + 3 < len &&
          this.leftBuffer[i + 1] === FRAME_HEADER[1] &&
          this.leftBuffer[i + 2] === FRAME_HEADER[2] &&
          this.leftBuffer[i + 3] === FRAME_HEADER[3]
        ) {
          headerIndex = i
          headerVersion = 1
          break
        }
        if (b0 === V2_MAGIC_0 && this.leftBuffer[i + 1] === V2_MAGIC_1) {
          headerIndex = i
          headerVersion = 2
          break
        }
      }

      if (headerIndex === -1) {
        // Keep trailing bytes that could be start of a split sync header
        const keep = Math.min(3, this.leftBuffer.length)
        this.leftBuffer = this.leftBuffer.subarray(this.leftBuffer.length - keep)
        break
      }

      if (headerIndex > 0) {
        this.leftBuffer = this.leftBuffer.subarray(headerIndex)
      }

      if (headerVersion === 2) {
        if (this.leftBuffer.length < V2_MIN_LENGTH) {
          break
        }
        const flags = this.leftBuffer[2]
        const currentIndex = this.leftBuffer[3]
        const idDecoded = decodeUleb128(this.leftBuffer, 4)
        if (!idDecoded) {
          if (this.leftBuffer.length >= 16) {
            // Malformed varint, skip magic byte and resync
            this.leftBuffer = this.leftBuffer.subarray(1)
            continue
          }
          break
        }
        const tsDecoded = decodeUleb128(this.leftBuffer, idDecoded.nextOffset)
        if (!tsDecoded) {
          if (this.leftBuffer.length >= idDecoded.nextOffset + 10) {
            this.leftBuffer = this.leftBuffer.subarray(1)
            continue
          }
          break
        }

        const type = flags & 0x07
        const typeStatus = (flags >> 3) & 0x07
        const coreID = (flags >> 6) & 0x03
        const typeId = idDecoded.value
        const deltaTs = tsDecoded.value

        const frameHex = this.leftBuffer.subarray(0, tsDecoded.nextOffset).toString('hex')
        this.leftBuffer = this.leftBuffer.subarray(tsDecoded.nextOffset)

        const prevFull = this.lastFullTimestampByCore.get(coreID)
        const rawTs = prevFull === undefined ? deltaTs : prevFull + deltaTs

        this.emitParsedFrame(coreID, type, typeId, typeStatus, currentIndex, rawTs, frameHex)

        if (this.callbacks.getEventLength() >= maxFrames) {
          break
        }
        continue
      }

      // V1 fixed 16-byte frame
      if (this.leftBuffer.length < FRAME_LENGTH) {
        break
      }

      const block = this.leftBuffer.subarray(FRAME_HEADER_SIZE, FRAME_LENGTH)

      const rawTimestamp32 = block.readUInt32LE(0)
      const typeId = block.readUInt16LE(4)
      const typeStatus = block.readUInt16LE(6)
      const currentIndex = block.readUInt8(8)
      const type = block.readUInt8(9)
      const coreID = block.readUInt8(10)
      const receivedCRC = block.readUInt8(11)

      let isValidFrame = true
      if (this.checkCRC) {
        const calculatedCRC = crc8.compute(block.subarray(0, 11))
        if (calculatedCRC !== receivedCRC) {
          this.callbacks.onError(
            `CRC mismatch! Expected: ${calculatedCRC}, Received: ${receivedCRC}, Index: ${currentIndex}`
          )
          isValidFrame = false
        }
      } else {
        if (type > 7) {
          this.callbacks.onError(`Invalid type value: ${type}, Index: ${currentIndex}`)
          isValidFrame = false
        }
      }

      if (!isValidFrame) {
        this.leftBuffer = this.leftBuffer.subarray(1)
        continue
      }

      this.leftBuffer = this.leftBuffer.subarray(FRAME_LENGTH)

      // Detect timestamp overflow using raw 32-bit timestamp per core
      const coreLastRawTimestamp = this.lastRawTimestampByCore.get(coreID)
      if (coreLastRawTimestamp != undefined && rawTimestamp32 < coreLastRawTimestamp) {
        this.tsOverflowByCore.set(coreID, (this.tsOverflowByCore.get(coreID) ?? 0) + 1)
      }
      this.lastRawTimestampByCore.set(coreID, rawTimestamp32)

      const rawTs = this.getRealTs(rawTimestamp32, coreID)
      this.emitParsedFrame(
        coreID,
        type,
        typeId,
        typeStatus,
        currentIndex,
        rawTs,
        block.toString('hex')
      )

      if (this.callbacks.getEventLength() >= maxFrames) {
        break
      }
    }

    return this.leftBuffer.length >= V2_MIN_LENGTH
  }

  // Async wrapper for stream usage
  async parseBinaryData(data: Buffer) {
    // First call with new data
    let result = this.parseBinaryDataSync(data, EVENT_LENGTH_WATERMARK)

    // Continue processing if there's more data in buffer
    while (result && !this.closeFlag) {
      // Check if we need to yield to prevent blocking

      await this.delay(50)

      // Process more frames from the leftBuffer (pass empty buffer since data is already in leftBuffer)
      result = this.parseBinaryDataSync(Buffer.alloc(0), EVENT_LENGTH_WATERMARK)
    }
  }

  async parseCsvData(data: string) {
    // Prepend any leftover data from previous chunk
    data = this.leftCsvBuffer + data

    // Split by newlines
    const lines = data.split('\n')

    // Keep the last line if it's incomplete (no trailing newline)
    this.leftCsvBuffer = data.endsWith('\n') ? '' : lines.pop() || ''

    // Process complete lines
    for (const line of lines) {
      if (this.closeFlag) {
        break
      }
      if (!line.trim()) continue // Skip empty lines

      const [timestamp, type, id, status, coreIDU] = line.split(',')

      // Validate data before parsing
      if (!timestamp || !type || !id || !status) continue
      const coreID = parseInt(coreIDU || '0')
      const coreIndex = this.indexByCore.get(coreID)
      const currentIndex = coreIndex == undefined ? 0 : (coreIndex + 1) & 0xff
      this.indexByCore.set(coreID, currentIndex)
      const osEvent: OsEvent = {
        index: currentIndex,
        database: this.orti.id,
        type: parseInt(type),
        id: parseInt(id),
        status: parseInt(status),
        coreId: coreID,
        ts: parseInt(timestamp),
        comment: ''
      }
      const realTs = osEvent.ts / this.orti.cpuFreq

      // Notify via callback
      this.callbacks.onEvent(osEvent, realTs)

      if (this.callbacks.getEventLength() >= EVENT_LENGTH_WATERMARK) {
        await this.delay(50)
      }
    }
  }
}

// Binary data parser stream
export class BinaryParserStream extends Transform {
  private parser: OsTraceParser

  constructor(orti: ORTIFile, callbacks: ParseCallbacks, checkCRC = false) {
    super({ objectMode: true })
    this.parser = new OsTraceParser(orti, callbacks, checkCRC)
  }

  _transform(chunk: Buffer, encoding: string, callback: (error?: Error | null) => void) {
    this.parser
      .parseBinaryData(chunk)
      .then(() => {
        callback()
      })
      .catch((error) => {
        callback(error as Error)
      })
  }
  _destroy(error: Error | null, callback: (error?: Error | null) => void) {
    this.parser.close()
    callback(error)
  }
  _flush(callback: TransformCallback): void {
    this.parser.flush()
    callback()
  }
}

// CSV data parser stream
export class CsvParserStream extends Transform {
  private parser: OsTraceParser

  constructor(orti: ORTIFile, callbacks: ParseCallbacks, checkCRC = false) {
    super({ objectMode: true, encoding: 'utf-8' })
    this.parser = new OsTraceParser(orti, callbacks, checkCRC)
  }

  _transform(chunk: string, encoding: string, callback: (error?: Error | null) => void) {
    this.parser
      .parseCsvData(chunk)
      .then(() => {
        callback()
      })
      .catch((error) => {
        callback(error as Error)
      })
  }
  //abort
  _destroy(error: Error | null, callback: (error?: Error | null) => void) {
    this.parser.close()
    callback(error)
  }
  _flush(callback: TransformCallback): void {
    this.parser.flush()
    callback()
  }
}
