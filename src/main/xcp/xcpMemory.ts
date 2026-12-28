import {
  ByteOrder,
  addressGranularitySize,
  type ConnectResponse,
  type GetDaqResolutionInfoResponse,
  type StartStopDaqListResponse
} from './xcpProtocol'

type Address = { address: number; extension: number }
type Entry = Address & { size: number; bitOffset: number }
type DaqList = { mode: number; firstPid?: number; odts: Map<number, Entry[]> }

export interface XcpMemorySample extends Address {
  bytes: Buffer
  byteOrder: ByteOrder
  granularity: number
  ts: number
}

/** Observe one existing script handle. No transport access or independent reads. */
export class XcpMemory {
  private mta?: Address
  private byteOrder = ByteOrder.INTEL
  private granularity = 1
  private lists = new Map<number, DaqList>()
  private pointer?: { list: number; odt: number; index: number }
  private resolution?: GetDaqResolutionInfoResponse

  constructor(private publish: (sample: XcpMemorySample) => void) {}

  private list(id: number) {
    if (!this.lists.has(id)) this.lists.set(id, { mode: 0, odts: new Map() })
    return this.lists.get(id)!
  }

  private emit(target: Address, bytes: Buffer, ts: number) {
    if (!bytes.length) return
    this.publish({
      address: target.address,
      extension: target.extension & 0xff,
      bytes,
      ts,
      byteOrder: this.byteOrder,
      granularity: this.granularity
    })
  }

  /** Only successful commands establish address and ODT mappings. */
  completed(method: string, args: unknown[], result: unknown, ts: number) {
    // The master already validated the arguments for successful numeric commands.
    const [first, second, third, fourth] = args as number[]
    switch (method) {
      case 'connect': {
        const mode = (result as ConnectResponse).commModeBasic
        this.byteOrder = mode.byteOrder
        this.granularity = addressGranularitySize(mode.addressGranularity)
        this.reset()
        break
      }
      case 'disconnect':
      case 'programReset':
        this.reset()
        break
      case 'shortUpload':
        this.mta = undefined
        if (Buffer.isBuffer(result))
          this.emit({ address: second, extension: third ?? 0 }, result, ts)
        break
      case 'setMta':
        this.mta = { address: first, extension: second ?? 0 }
        break
      case 'upload':
      case 'uploadBytes':
        if (this.mta && Buffer.isBuffer(result)) {
          this.emit(this.mta, result, ts)
          this.mta.address += result.length / this.granularity
        }
        break
      case 'getDaqResolutionInfo':
        this.resolution = result as GetDaqResolutionInfoResponse
        break
      case 'freeDaq':
      case 'allocDaq':
        this.lists.clear()
        this.pointer = undefined
        break
      case 'clearDaqList':
      case 'allocOdt':
        this.lists.delete(first)
        this.pointer = undefined
        break
      case 'allocOdtEntry':
        this.list(first).odts.delete(second)
        this.pointer = undefined
        break
      case 'setDaqPtr':
        this.pointer = { list: first, odt: second, index: third }
        break
      case 'writeDaq': {
        if (!this.pointer) break
        const { list, odt, index } = this.pointer
        const odts = this.list(list).odts
        const entries = odts.get(odt) ?? []
        entries[index] = { bitOffset: first, size: second, extension: third, address: fourth }
        odts.set(odt, entries)
        this.pointer.index++
        break
      }
      case 'setDaqListMode':
        this.list(second).mode = first
        break
      case 'startStopDaqList':
        this.list(second).firstPid = first
          ? (result as StartStopDaqListResponse).firstPid
          : undefined
        break
      case 'readIndication':
        // Already observed when the transport received the DTO.
        break
      default:
        // Other commands (e.g. GET_ID, DOWNLOAD) may move or replace the MTA.
        this.mta = undefined
    }
  }

  failed(method: string) {
    if (method === 'readIndication') return
    this.mta = undefined
    if (/daq/i.test(method) || method === 'connect' || method === 'disconnect') this.reset()
  }

  reset() {
    this.mta = undefined
    this.pointer = undefined
    this.resolution = undefined
    this.lists.clear()
  }

  /** Payload excludes the identification field decoded by the existing trace hook. */
  daq = (listId: number | undefined, pid: number, payload: Buffer, ts: number) => {
    let list = listId == null ? undefined : this.lists.get(listId)
    let odt = pid
    if (listId == null) {
      for (const candidate of this.lists.values()) {
        if (candidate.firstPid == null || !candidate.odts.has(pid - candidate.firstPid)) continue
        if (list) return // ambiguous absolute PID
        list = candidate
        odt = pid - candidate.firstPid
      }
    }
    if (!list || list.mode & 0x82) return // PID off or STIM
    const entries = list.odts.get(odt)
    if (!entries) return
    let offset = 0
    const stamp = this.resolution?.timestampMode ?? 0
    if (odt === 0 && (list.mode & 0x10 || stamp & 8)) {
      offset = stamp & 7
      if (![1, 2, 4].includes(offset)) return
    }
    for (const entry of entries) {
      if (!entry || !entry.size || offset + entry.size > payload.length) return
      if (entry.bitOffset === 0xff || entry.bitOffset === 0) {
        this.emit(entry, payload.subarray(offset, offset + entry.size), ts)
      }
      offset += entry.size
    }
  }
}
