/**
 * XCP protocol codec (ASAM MCD-1 XCP).
 *
 * Pure, transport-agnostic helpers that build XCP master request packets (CTOs)
 * and parse slave response packets. The command/response byte layout follows the
 * ASAM XCP specification and is validated against the test vectors of the mature
 * open-source master {@link https://github.com/christoph2/pyxcp | pyXCP}.
 *
 * A "packet" here is the raw XCP PDU (starting with the command / response PID);
 * transport-specific framing (CAN id, Ethernet length/counter header, ...) is added
 * by the transport layer, not here.
 *
 * @module xcpProtocol
 * @category XCP
 */

import {
  AddressGranularity,
  BuildChecksumResponse,
  ByteOrder,
  ChecksumType,
  ConnectResponse,
  DaqElement,
  GET_VERSION_SUB,
  GetCommModeInfoResponse,
  GetDaqEventInfoResponse,
  GetDaqProcessorInfoResponse,
  GetDaqResolutionInfoResponse,
  GetIdResponse,
  GetPagProcessorInfoResponse,
  GetSeedResponse,
  GetStatusResponse,
  GetVersionResponse,
  ResourceFlags,
  StartStopDaqListResponse,
  XcpCommand,
  XcpErrorCode,
  XcpResponse
} from '../share/xcp'

export * from '../share/xcp'

/**
 * Return the size in bytes of one address-granularity element (1, 2, or 4).
 * @category XCP
 */
export function addressGranularitySize(ag: AddressGranularity): number {
  switch (ag) {
    case AddressGranularity.WORD:
      return 2
    case AddressGranularity.DWORD:
      return 4
    default:
      return 1
  }
}

function downloadAlignmentBytes(ag: AddressGranularity): Buffer {
  // DOWNLOAD / DOWNLOAD_NEXT / PROGRAM / PROGRAM_NEXT have a 2-byte header (PID + count).
  // For AG=DWORD (4 bytes), 2 alignment bytes are inserted so data starts at offset 4.
  return ag === AddressGranularity.DWORD ? Buffer.alloc(2) : Buffer.alloc(0)
}

function maxAlignmentBytes(ag: AddressGranularity): Buffer {
  // DOWNLOAD_MAX / PROGRAM_MAX have a 1-byte header (PID), followed by (AG - 1) alignment bytes.
  const n = addressGranularitySize(ag) - 1
  return n > 0 ? Buffer.alloc(n) : Buffer.alloc(0)
}

function countElements(data: Buffer, ag: AddressGranularity, cmdName: string): number {
  const gran = addressGranularitySize(ag)
  if (data.length % gran !== 0) {
    throw new Error(
      `XCP ${cmdName} payload length ${data.length} is not a multiple of address granularity ${gran}`
    )
  }
  const elements = data.length / gran
  if (elements > 255) {
    throw new Error(`XCP ${cmdName} element count ${elements} exceeds maximum 255`)
  }
  return elements
}

const errorMessages: Record<number, string> = {
  [XcpErrorCode.ERR_CMD_SYNCH]: 'command processor synchronization',
  [XcpErrorCode.ERR_CMD_BUSY]: 'command was not executed',
  [XcpErrorCode.ERR_DAQ_ACTIVE]: 'command rejected because DAQ is running',
  [XcpErrorCode.ERR_PGM_ACTIVE]: 'command rejected because PGM is running',
  [XcpErrorCode.ERR_CMD_UNKNOWN]: 'unknown command or not implemented',
  [XcpErrorCode.ERR_CMD_SYNTAX]: 'command syntax invalid',
  [XcpErrorCode.ERR_OUT_OF_RANGE]: 'command syntax valid but parameter out of range',
  [XcpErrorCode.ERR_WRITE_PROTECTED]: 'memory location is write protected',
  [XcpErrorCode.ERR_ACCESS_DENIED]: 'memory access denied',
  [XcpErrorCode.ERR_ACCESS_LOCKED]: 'selected resource is protected/locked',
  [XcpErrorCode.ERR_PAGE_NOT_VALID]: 'selected page not available',
  [XcpErrorCode.ERR_MODE_NOT_VALID]: 'selected page mode not available',
  [XcpErrorCode.ERR_SEGMENT_NOT_VALID]: 'selected segment not valid',
  [XcpErrorCode.ERR_SEQUENCE]: 'sequence error',
  [XcpErrorCode.ERR_DAQ_CONFIG]: 'DAQ configuration not valid',
  [XcpErrorCode.ERR_MEMORY_OVERFLOW]: 'memory overflow error',
  [XcpErrorCode.ERR_GENERIC]: 'generic error',
  [XcpErrorCode.ERR_VERIFY]: 'the slave internal program verify routine detects an error',
  [XcpErrorCode.ERR_RESOURCE_TEMPORARY_NOT_ACCESSIBLE]: 'resource temporarily not accessible'
}

/** Human-readable text for an {@link XcpErrorCode}. Unknown codes stay "unknown". @category XCP */
export function xcpErrorMessage(code: number): string {
  return errorMessages[code] ?? 'unknown'
}

/**
 * Error thrown when the slave answers a command with an ERR (0xFE) response.
 * @category XCP
 */
export class XcpError extends Error {
  /** Standard XCP error code (second byte of the ERR response). */
  code: number
  /** Full raw response packet. */
  response: Buffer
  constructor(code: number, response: Buffer) {
    super(`XCP error 0x${code.toString(16).padStart(2, '0')}: ${xcpErrorMessage(code)}`)
    this.name = 'XcpError'
    this.code = code
    this.response = response
  }
}

/**
 * Pack an unsigned integer into `size` bytes using the given byte order.
 * @category XCP
 */
export function packUint(value: number, size: number, byteOrder: ByteOrder): Buffer {
  const buf = Buffer.alloc(size)
  if (byteOrder === ByteOrder.MOTOROLA) {
    buf.writeUIntBE(value, 0, size)
  } else {
    buf.writeUIntLE(value, 0, size)
  }
  return buf
}

/**
 * Unpack an unsigned integer from a buffer slice using the given byte order.
 * @category XCP
 */
export function unpackUint(
  buf: Buffer,
  offset: number,
  size: number,
  byteOrder: ByteOrder
): number {
  return byteOrder === ByteOrder.MOTOROLA
    ? buf.readUIntBE(offset, size)
    : buf.readUIntLE(offset, size)
}

function cmd(code: number, ...rest: number[]): Buffer {
  return Buffer.from([code & 0xff, ...rest.map((b) => b & 0xff)])
}

function concat(...parts: (Buffer | number[] | number)[]): Buffer {
  const bufs = parts.map((p) =>
    Buffer.isBuffer(p) ? p : Array.isArray(p) ? Buffer.from(p) : Buffer.from([p & 0xff])
  )
  return Buffer.concat(bufs)
}

/* -------------------------------------------------------------------------- */
/*  Standard (STD) commands                                                    */
/* -------------------------------------------------------------------------- */

/** Build a CONNECT request. `mode` 0 = normal, 1 = user-defined. @category XCP */
export function buildConnect(mode = 0): Buffer {
  return cmd(XcpCommand.CONNECT, mode)
}

/** Build a DISCONNECT request. @category XCP */
export function buildDisconnect(): Buffer {
  return cmd(XcpCommand.DISCONNECT)
}

/** Build a GET_STATUS request. @category XCP */
export function buildGetStatus(): Buffer {
  return cmd(XcpCommand.GET_STATUS)
}

/** Build a SYNCH request. @category XCP */
export function buildSynch(): Buffer {
  return cmd(XcpCommand.SYNCH)
}

/** Build a GET_COMM_MODE_INFO request. @category XCP */
export function buildGetCommModeInfo(): Buffer {
  return cmd(XcpCommand.GET_COMM_MODE_INFO)
}

/** Build a GET_ID request. @category XCP */
export function buildGetId(mode: number): Buffer {
  return cmd(XcpCommand.GET_ID, mode)
}

/**
 * Build a SET_REQUEST request. The session configuration id is transmitted MSB
 * first (Motorola) as mandated by the standard, independent of the slave byte order.
 * @category XCP
 */
export function buildSetRequest(mode: number, sessionConfigurationId: number): Buffer {
  return concat(
    XcpCommand.SET_REQUEST,
    mode,
    packUint(sessionConfigurationId, 2, ByteOrder.MOTOROLA)
  )
}

/** Build a GET_SEED request. @category XCP */
export function buildGetSeed(mode: number, resource: number): Buffer {
  return cmd(XcpCommand.GET_SEED, mode, resource)
}

/** Build an UNLOCK request. @category XCP */
export function buildUnlock(length: number, key: number[] | Buffer): Buffer {
  return concat(XcpCommand.UNLOCK, length, Buffer.from(key as number[]))
}

/** Build a SET_MTA request. @category XCP */
export function buildSetMta(
  address: number,
  addressExtension = 0,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(XcpCommand.SET_MTA, 0, 0, addressExtension, packUint(address, 4, byteOrder))
}

/** Build an UPLOAD request. @category XCP */
export function buildUpload(count: number): Buffer {
  return cmd(XcpCommand.UPLOAD, count)
}

/** Build a SHORT_UPLOAD request. @category XCP */
export function buildShortUpload(
  count: number,
  address: number,
  addressExtension = 0,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(
    XcpCommand.SHORT_UPLOAD,
    count,
    0,
    addressExtension,
    packUint(address, 4, byteOrder)
  )
}

/** Build a BUILD_CHECKSUM request. @category XCP */
export function buildBuildChecksum(blockSize: number, byteOrder = ByteOrder.INTEL): Buffer {
  return concat(XcpCommand.BUILD_CHECKSUM, 0, 0, 0, packUint(blockSize, 4, byteOrder))
}

/** Build a TRANSPORT_LAYER_CMD request. @category XCP */
export function buildTransportLayerCmd(subCommand: number, data: number[] | Buffer): Buffer {
  return concat(XcpCommand.TRANSPORT_LAYER_CMD, subCommand, Buffer.from(data as number[]))
}

/** Build a USER_CMD request. @category XCP */
export function buildUserCmd(subCommand: number, data: number[] | Buffer): Buffer {
  return concat(XcpCommand.USER_CMD, subCommand, Buffer.from(data as number[]))
}

/** Build a GET_VERSION request (second command level 0xC0 0x00). @category XCP */
export function buildGetVersion(): Buffer {
  return cmd(XcpCommand.GET_VERSION, GET_VERSION_SUB)
}

/* -------------------------------------------------------------------------- */
/*  Calibration / paging (CAL_PAG) commands                                    */
/* -------------------------------------------------------------------------- */

/** Build a DOWNLOAD request. @category XCP */
export function buildDownload(
  data: number[] | Buffer,
  ag: AddressGranularity = AddressGranularity.BYTE
): Buffer {
  const d = Buffer.from(data as number[])
  const elements = countElements(d, ag, 'DOWNLOAD')
  return concat(XcpCommand.DOWNLOAD, elements, downloadAlignmentBytes(ag), d)
}

/**
 * Build a DOWNLOAD request in block mode, where `numberOfElements` describes the
 * total remaining block size rather than the payload length of this packet.
 * @category XCP
 */
export function buildDownloadBlock(
  numberOfElements: number,
  data: number[] | Buffer,
  ag: AddressGranularity = AddressGranularity.BYTE
): Buffer {
  const d = Buffer.from(data as number[])
  countElements(d, ag, 'DOWNLOAD')
  return concat(XcpCommand.DOWNLOAD, numberOfElements, downloadAlignmentBytes(ag), d)
}

/** Build a DOWNLOAD_NEXT request (block mode). @category XCP */
export function buildDownloadNext(
  remainingBlockLength: number,
  data: number[] | Buffer,
  ag: AddressGranularity = AddressGranularity.BYTE
): Buffer {
  const d = Buffer.from(data as number[])
  countElements(d, ag, 'DOWNLOAD_NEXT')
  return concat(XcpCommand.DOWNLOAD_NEXT, remainingBlockLength, downloadAlignmentBytes(ag), d)
}

/** Build a DOWNLOAD_MAX request. @category XCP */
export function buildDownloadMax(
  data: number[] | Buffer,
  ag: AddressGranularity = AddressGranularity.BYTE
): Buffer {
  const d = Buffer.from(data as number[])
  countElements(d, ag, 'DOWNLOAD_MAX')
  return concat(XcpCommand.DOWNLOAD_MAX, maxAlignmentBytes(ag), d)
}

/** Build a SHORT_DOWNLOAD request. @category XCP */
export function buildShortDownload(
  address: number,
  addressExtension: number,
  data: number[] | Buffer,
  byteOrder = ByteOrder.INTEL,
  ag: AddressGranularity = AddressGranularity.BYTE
): Buffer {
  const d = Buffer.from(data as number[])
  const elements = countElements(d, ag, 'SHORT_DOWNLOAD')
  return concat(
    XcpCommand.SHORT_DOWNLOAD,
    elements,
    0,
    addressExtension,
    packUint(address, 4, byteOrder),
    d
  )
}

/** Build a MODIFY_BITS request. @category XCP */
export function buildModifyBits(
  shiftValue: number,
  andMask: number,
  xorMask: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(
    XcpCommand.MODIFY_BITS,
    shiftValue,
    packUint(andMask, 2, byteOrder),
    packUint(xorMask, 2, byteOrder)
  )
}

/** Build a SET_CAL_PAGE request. @category XCP */
export function buildSetCalPage(mode: number, segment: number, page: number): Buffer {
  return cmd(XcpCommand.SET_CAL_PAGE, mode, segment, page)
}

/** Build a GET_CAL_PAGE request. @category XCP */
export function buildGetCalPage(mode: number, segment: number): Buffer {
  return cmd(XcpCommand.GET_CAL_PAGE, mode, segment)
}

/** Build a GET_PAG_PROCESSOR_INFO request. @category XCP */
export function buildGetPagProcessorInfo(): Buffer {
  return cmd(XcpCommand.GET_PAG_PROCESSOR_INFO)
}

/** Build a GET_SEGMENT_INFO request. @category XCP */
export function buildGetSegmentInfo(
  mode: number,
  segmentNumber: number,
  segmentInfo: number,
  mappingIndex: number
): Buffer {
  return cmd(XcpCommand.GET_SEGMENT_INFO, mode, segmentNumber, segmentInfo, mappingIndex)
}

/** Build a GET_PAGE_INFO request. @category XCP */
export function buildGetPageInfo(segmentNumber: number, pageNumber: number): Buffer {
  return cmd(XcpCommand.GET_PAGE_INFO, 0, segmentNumber, pageNumber)
}

/** Build a SET_SEGMENT_MODE request. @category XCP */
export function buildSetSegmentMode(mode: number, segmentNumber: number): Buffer {
  return cmd(XcpCommand.SET_SEGMENT_MODE, mode, segmentNumber)
}

/** Build a GET_SEGMENT_MODE request. @category XCP */
export function buildGetSegmentMode(segmentNumber: number): Buffer {
  return cmd(XcpCommand.GET_SEGMENT_MODE, 0, segmentNumber)
}

/** Build a COPY_CAL_PAGE request. @category XCP */
export function buildCopyCalPage(
  srcSegment: number,
  srcPage: number,
  dstSegment: number,
  dstPage: number
): Buffer {
  return cmd(XcpCommand.COPY_CAL_PAGE, srcSegment, srcPage, dstSegment, dstPage)
}

/* -------------------------------------------------------------------------- */
/*  Data acquisition (DAQ) commands                                            */
/* -------------------------------------------------------------------------- */

/** Build a SET_DAQ_PTR request. @category XCP */
export function buildSetDaqPtr(
  daqListNumber: number,
  odtNumber: number,
  odtEntryNumber: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(
    XcpCommand.SET_DAQ_PTR,
    0,
    packUint(daqListNumber, 2, byteOrder),
    odtNumber,
    odtEntryNumber
  )
}

/** Build a WRITE_DAQ request. @category XCP */
export function buildWriteDaq(
  bitOffset: number,
  size: number,
  addressExtension: number,
  address: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(
    XcpCommand.WRITE_DAQ,
    bitOffset,
    size,
    addressExtension,
    packUint(address, 4, byteOrder)
  )
}

/** Build a SET_DAQ_LIST_MODE request. @category XCP */
export function buildSetDaqListMode(
  mode: number,
  daqListNumber: number,
  eventChannelNumber: number,
  prescaler: number,
  priority: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(
    XcpCommand.SET_DAQ_LIST_MODE,
    mode,
    packUint(daqListNumber, 2, byteOrder),
    packUint(eventChannelNumber, 2, byteOrder),
    prescaler,
    priority
  )
}

/** Build a GET_DAQ_LIST_MODE request. @category XCP */
export function buildGetDaqListMode(daqListNumber: number, byteOrder = ByteOrder.INTEL): Buffer {
  return concat(XcpCommand.GET_DAQ_LIST_MODE, 0, packUint(daqListNumber, 2, byteOrder))
}

/** Build a START_STOP_DAQ_LIST request. @category XCP */
export function buildStartStopDaqList(
  mode: number,
  daqListNumber: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(XcpCommand.START_STOP_DAQ_LIST, mode, packUint(daqListNumber, 2, byteOrder))
}

/** Build a START_STOP_SYNCH request. @category XCP */
export function buildStartStopSynch(mode: number): Buffer {
  return cmd(XcpCommand.START_STOP_SYNCH, mode)
}

/** Build a GET_DAQ_CLOCK request. @category XCP */
export function buildGetDaqClock(): Buffer {
  return cmd(XcpCommand.GET_DAQ_CLOCK)
}

/** Build a READ_DAQ request. @category XCP */
export function buildReadDaq(): Buffer {
  return cmd(XcpCommand.READ_DAQ)
}

/** Build a GET_DAQ_PROCESSOR_INFO request. @category XCP */
export function buildGetDaqProcessorInfo(): Buffer {
  return cmd(XcpCommand.GET_DAQ_PROCESSOR_INFO)
}

/** Build a GET_DAQ_RESOLUTION_INFO request. @category XCP */
export function buildGetDaqResolutionInfo(): Buffer {
  return cmd(XcpCommand.GET_DAQ_RESOLUTION_INFO)
}

/** Build a GET_DAQ_LIST_INFO request. @category XCP */
export function buildGetDaqListInfo(daqListNumber: number, byteOrder = ByteOrder.INTEL): Buffer {
  return concat(XcpCommand.GET_DAQ_LIST_INFO, 0, packUint(daqListNumber, 2, byteOrder))
}

/** Build a GET_DAQ_EVENT_INFO request. @category XCP */
export function buildGetDaqEventInfo(
  eventChannelNumber: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(XcpCommand.GET_DAQ_EVENT_INFO, 0, packUint(eventChannelNumber, 2, byteOrder))
}

/** Build a CLEAR_DAQ_LIST request. @category XCP */
export function buildClearDaqList(daqListNumber: number, byteOrder = ByteOrder.INTEL): Buffer {
  return concat(XcpCommand.CLEAR_DAQ_LIST, 0, packUint(daqListNumber, 2, byteOrder))
}

/** Build a FREE_DAQ request. @category XCP */
export function buildFreeDaq(): Buffer {
  return cmd(XcpCommand.FREE_DAQ)
}

/** Build an ALLOC_DAQ request. @category XCP */
export function buildAllocDaq(daqCount: number, byteOrder = ByteOrder.INTEL): Buffer {
  return concat(XcpCommand.ALLOC_DAQ, 0, packUint(daqCount, 2, byteOrder))
}

/** Build an ALLOC_ODT request. @category XCP */
export function buildAllocOdt(
  daqListNumber: number,
  odtCount: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(XcpCommand.ALLOC_ODT, 0, packUint(daqListNumber, 2, byteOrder), odtCount)
}

/** Build an ALLOC_ODT_ENTRY request. @category XCP */
export function buildAllocOdtEntry(
  daqListNumber: number,
  odtNumber: number,
  odtEntriesCount: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(
    XcpCommand.ALLOC_ODT_ENTRY,
    0,
    packUint(daqListNumber, 2, byteOrder),
    odtNumber,
    odtEntriesCount
  )
}

/** Build a WRITE_DAQ_MULTIPLE request. @category XCP */
export function buildWriteDaqMultiple(elements: DaqElement[], byteOrder = ByteOrder.INTEL): Buffer {
  const parts: Buffer[] = [Buffer.from([XcpCommand.WRITE_DAQ_MULTIPLE, elements.length & 0xff])]
  for (const e of elements) {
    parts.push(concat(e.bitOffset, e.size, packUint(e.address, 4, byteOrder), e.addressExt, 0))
  }
  return Buffer.concat(parts)
}

/* -------------------------------------------------------------------------- */
/*  Programming (PGM) commands                                                 */
/* -------------------------------------------------------------------------- */

/** Build a PROGRAM_START request. @category XCP */
export function buildProgramStart(): Buffer {
  return cmd(XcpCommand.PROGRAM_START)
}

/** Build a PROGRAM_CLEAR request. @category XCP */
export function buildProgramClear(
  mode: number,
  clearRange: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(XcpCommand.PROGRAM_CLEAR, mode, 0, 0, packUint(clearRange, 4, byteOrder))
}

/** Build a PROGRAM request. @category XCP */
export function buildProgram(
  numberOfElements: number,
  data: number[] | Buffer,
  ag: AddressGranularity = AddressGranularity.BYTE
): Buffer {
  const d = Buffer.from(data as number[])
  countElements(d, ag, 'PROGRAM')
  return concat(XcpCommand.PROGRAM, numberOfElements, downloadAlignmentBytes(ag), d)
}

/** Build a PROGRAM_RESET request. @category XCP */
export function buildProgramReset(): Buffer {
  return cmd(XcpCommand.PROGRAM_RESET)
}

/** Build a GET_PGM_PROCESSOR_INFO request. @category XCP */
export function buildGetPgmProcessorInfo(): Buffer {
  return cmd(XcpCommand.GET_PGM_PROCESSOR_INFO)
}

/** Build a GET_SECTOR_INFO request. @category XCP */
export function buildGetSectorInfo(mode: number, sectorNumber: number): Buffer {
  return cmd(XcpCommand.GET_SECTOR_INFO, mode, sectorNumber)
}

/** Build a PROGRAM_PREPARE request. @category XCP */
export function buildProgramPrepare(codeSize: number, byteOrder = ByteOrder.INTEL): Buffer {
  return concat(XcpCommand.PROGRAM_PREPARE, 0, packUint(codeSize, 2, byteOrder))
}

/** Build a PROGRAM_FORMAT request. @category XCP */
export function buildProgramFormat(
  compressionMethod: number,
  encryptionMethod: number,
  programmingMethod: number,
  accessMethod: number
): Buffer {
  return cmd(
    XcpCommand.PROGRAM_FORMAT,
    compressionMethod,
    encryptionMethod,
    programmingMethod,
    accessMethod
  )
}

/** Build a PROGRAM_NEXT request. @category XCP */
export function buildProgramNext(
  remainingBlockLength: number,
  data: number[] | Buffer,
  ag: AddressGranularity = AddressGranularity.BYTE
): Buffer {
  const d = Buffer.from(data as number[])
  countElements(d, ag, 'PROGRAM_NEXT')
  return concat(XcpCommand.PROGRAM_NEXT, remainingBlockLength, downloadAlignmentBytes(ag), d)
}

/** Build a PROGRAM_MAX request. @category XCP */
export function buildProgramMax(
  data: number[] | Buffer,
  ag: AddressGranularity = AddressGranularity.BYTE
): Buffer {
  const d = Buffer.from(data as number[])
  countElements(d, ag, 'PROGRAM_MAX')
  return concat(XcpCommand.PROGRAM_MAX, maxAlignmentBytes(ag), d)
}

/** Build a PROGRAM_VERIFY request. @category XCP */
export function buildProgramVerify(
  mode: number,
  verificationType: number,
  verificationValue: number,
  byteOrder = ByteOrder.INTEL
): Buffer {
  return concat(
    XcpCommand.PROGRAM_VERIFY,
    mode,
    packUint(verificationType, 2, byteOrder),
    packUint(verificationValue, 4, byteOrder)
  )
}

/* -------------------------------------------------------------------------- */
/*  Response parsing                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Validate a response packet: throw {@link XcpError} on an ERR (0xFE) packet,
 * throw an Error on an empty packet or any PID other than RES (0xFF),
 * otherwise return the payload (bytes after the response PID).
 * @category XCP
 */
export function checkResponse(response: Buffer): Buffer {
  if (response.length === 0) {
    throw new Error('empty XCP response')
  }
  if (response[0] === XcpResponse.ERR) {
    throw new XcpError(response[1] ?? 0, response)
  }
  if (response[0] !== XcpResponse.RES) {
    throw new Error(
      `unexpected XCP response PID 0x${response[0].toString(16).padStart(2, '0')} (expected 0xFF)`
    )
  }
  return response.subarray(1)
}

function requireLength(payload: Buffer, minLen: number, cmdName: string): void {
  if (payload.length < minLen) {
    throw new Error(
      `XCP ${cmdName} response too short: expected at least ${minLen} payload bytes, got ${payload.length}`
    )
  }
}

/** Parse a CONNECT response packet. @category XCP */
export function parseConnectResponse(response: Buffer): ConnectResponse {
  const payload = checkResponse(response)
  requireLength(payload, 7, 'CONNECT')
  const resourceByte = payload[0]
  const commModeBasic = payload[1]
  const byteOrder: ByteOrder = commModeBasic & 0x01 ? ByteOrder.MOTOROLA : ByteOrder.INTEL
  const addressGranularity: AddressGranularity = (commModeBasic >> 1) & 0x03
  return {
    resource: {
      calpag: !!(resourceByte & 0x01),
      daq: !!(resourceByte & 0x04),
      stim: !!(resourceByte & 0x08),
      pgm: !!(resourceByte & 0x10),
      dbg: !!(resourceByte & 0x20)
    },
    commModeBasic: {
      optional: !!(commModeBasic & 0x80),
      slaveBlockMode: !!(commModeBasic & 0x40),
      addressGranularity,
      byteOrder
    },
    maxCto: payload[2],
    maxDto: unpackUint(payload, 3, 2, byteOrder),
    protocolLayerVersion: payload[5],
    transportLayerVersion: payload[6]
  }
}

function parseResourceFlags(byte: number): ResourceFlags {
  return {
    calpag: !!(byte & 0x01),
    daq: !!(byte & 0x04),
    stim: !!(byte & 0x08),
    pgm: !!(byte & 0x10)
  }
}

/** Parse a GET_STATUS response packet. @category XCP */
export function parseGetStatusResponse(
  response: Buffer,
  byteOrder = ByteOrder.INTEL
): GetStatusResponse {
  const payload = checkResponse(response)
  requireLength(payload, 5, 'GET_STATUS')
  const sessionStatus = payload[0]
  return {
    sessionStatus: {
      storeCalRequest: !!(sessionStatus & 0x01),
      storeDaqRequest: !!(sessionStatus & 0x04),
      clearDaqRequest: !!(sessionStatus & 0x08),
      daqRunning: !!(sessionStatus & 0x40),
      resume: !!(sessionStatus & 0x80)
    },
    resourceProtectionStatus: parseResourceFlags(payload[1]),
    sessionConfigurationId: unpackUint(payload, 3, 2, byteOrder)
  }
}

/** Parse a GET_COMM_MODE_INFO response packet. @category XCP */
export function parseGetCommModeInfoResponse(response: Buffer): GetCommModeInfoResponse {
  const payload = checkResponse(response)
  requireLength(payload, 7, 'GET_COMM_MODE_INFO')
  const commModeOptional = payload[1]
  return {
    commModeOptional: {
      masterBlockMode: !!(commModeOptional & 0x01),
      interleavedMode: !!(commModeOptional & 0x02)
    },
    maxBs: payload[3],
    minSt: payload[4],
    queueSize: payload[5],
    xcpDriverVersionNumber: payload[6]
  }
}

/** Parse a GET_VERSION response packet. @category XCP */
export function parseGetVersionResponse(response: Buffer): GetVersionResponse {
  const payload = checkResponse(response)
  requireLength(payload, 5, 'GET_VERSION')
  return {
    protocolMajor: payload[1],
    protocolMinor: payload[2],
    transportMajor: payload[3],
    transportMinor: payload[4]
  }
}

/** Parse a GET_ID response packet. @category XCP */
export function parseGetIdResponse(response: Buffer, byteOrder = ByteOrder.INTEL): GetIdResponse {
  const payload = checkResponse(response)
  requireLength(payload, 7, 'GET_ID')
  const mode = payload[0]
  const length = unpackUint(payload, 3, 4, byteOrder)
  const parsed: GetIdResponse = { mode, length }
  // Mode bit 0: uncompressed identification is carried in this response,
  // starting at byte 8 of the packet (payload offset 7).
  if (mode & 0x01) {
    const available = Math.max(0, payload.length - 7)
    const n = Math.min(length, available)
    parsed.data = Array.from(payload.subarray(7, 7 + n))
  }
  return parsed
}

/** True for a command response (RES or ERR), false for DAQ / EVENT / SERV. @category XCP */
export function isCtoResponse(packet: Buffer): boolean {
  const pid = packet[0]
  return pid === XcpResponse.RES || pid === XcpResponse.ERR
}

/** Parse a GET_SEED response packet. @category XCP */
export function parseGetSeedResponse(response: Buffer): GetSeedResponse {
  const payload = checkResponse(response)
  requireLength(payload, 1, 'GET_SEED')
  const length = payload[0]
  return {
    length,
    seed: Array.from(payload.subarray(1, 1 + length))
  }
}

/** Parse an UNLOCK response packet into the current resource protection status. @category XCP */
export function parseUnlockResponse(response: Buffer): ResourceFlags {
  const payload = checkResponse(response)
  requireLength(payload, 1, 'UNLOCK')
  return parseResourceFlags(payload[0])
}

/** Parse a BUILD_CHECKSUM response packet. @category XCP */
export function parseBuildChecksumResponse(
  response: Buffer,
  byteOrder = ByteOrder.INTEL
): BuildChecksumResponse {
  const payload = checkResponse(response)
  requireLength(payload, 7, 'BUILD_CHECKSUM')
  return {
    checksumType: payload[0],
    checksum: unpackUint(payload, 3, 4, byteOrder)
  }
}

/** Parse a GET_CAL_PAGE response packet into the logical data page number. @category XCP */
export function parseGetCalPageResponse(response: Buffer): number {
  const payload = checkResponse(response)
  requireLength(payload, 3, 'GET_CAL_PAGE')
  return payload[2]
}

/** Parse a START_STOP_DAQ_LIST response packet. @category XCP */
export function parseStartStopDaqListResponse(response: Buffer): StartStopDaqListResponse {
  const payload = checkResponse(response)
  requireLength(payload, 1, 'START_STOP_DAQ_LIST')
  return { firstPid: payload[0] }
}

/**
 * Parse a GET_DAQ_CLOCK response packet into the receive timestamp.
 *
 * Legacy responses store a 32-bit timestamp at payload offset 3. XCP 1.4 extended
 * responses use the same offset for a 32-bit timestamp, or an 8-byte timestamp
 * when the payload-format field (payload byte 2) has the 64-bit slave format
 * (value 2). The full 64-bit value is returned when it is a safe integer;
 * otherwise the low 32 bits are returned so callers still see a moving clock.
 * @category XCP
 */
export function parseGetDaqClockResponse(response: Buffer, byteOrder = ByteOrder.INTEL): number {
  const payload = checkResponse(response)
  requireLength(payload, 7, 'GET_DAQ_CLOCK')
  const fmt = payload[2] & 0x03
  if (fmt === 2 && payload.length >= 11) {
    const hi =
      byteOrder === ByteOrder.MOTOROLA
        ? unpackUint(payload, 3, 4, byteOrder)
        : unpackUint(payload, 7, 4, byteOrder)
    const lo =
      byteOrder === ByteOrder.MOTOROLA
        ? unpackUint(payload, 7, 4, byteOrder)
        : unpackUint(payload, 3, 4, byteOrder)
    const full = hi * 0x100000000 + lo
    return Number.isSafeInteger(full) ? full : lo
  }
  return unpackUint(payload, 3, 4, byteOrder)
}

/** Parse a GET_DAQ_PROCESSOR_INFO response packet. @category XCP */
export function parseGetDaqProcessorInfoResponse(
  response: Buffer,
  byteOrder = ByteOrder.INTEL
): GetDaqProcessorInfoResponse {
  const payload = checkResponse(response)
  requireLength(payload, 7, 'GET_DAQ_PROCESSOR_INFO')
  return {
    properties: payload[0],
    maxDaq: unpackUint(payload, 1, 2, byteOrder),
    maxEvent: unpackUint(payload, 3, 2, byteOrder),
    minDaq: payload[5],
    keyByte: payload[6]
  }
}

/** Parse a GET_DAQ_RESOLUTION_INFO response packet. @category XCP */
export function parseGetDaqResolutionInfoResponse(
  response: Buffer,
  byteOrder = ByteOrder.INTEL
): GetDaqResolutionInfoResponse {
  const payload = checkResponse(response)
  requireLength(payload, 7, 'GET_DAQ_RESOLUTION_INFO')
  return {
    granularityDaq: payload[0],
    maxSizeDaq: payload[1],
    granularityStim: payload[2],
    maxSizeStim: payload[3],
    timestampMode: payload[4],
    timestampTicks: unpackUint(payload, 5, 2, byteOrder)
  }
}

/** Parse a GET_DAQ_EVENT_INFO response packet. @category XCP */
export function parseGetDaqEventInfoResponse(response: Buffer): GetDaqEventInfoResponse {
  const payload = checkResponse(response)
  requireLength(payload, 6, 'GET_DAQ_EVENT_INFO')
  return {
    properties: payload[0],
    maxDaqList: payload[1],
    nameLength: payload[2],
    timeCycle: payload[3],
    timeUnit: payload[4],
    priority: payload[5]
  }
}

/** Parse a GET_PAG_PROCESSOR_INFO response packet. @category XCP */
export function parseGetPagProcessorInfoResponse(response: Buffer): GetPagProcessorInfoResponse {
  const payload = checkResponse(response)
  requireLength(payload, 2, 'GET_PAG_PROCESSOR_INFO')
  return {
    maxSegments: payload[0],
    properties: payload[1]
  }
}
