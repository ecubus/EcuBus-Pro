/**
 * Pure XCP (ASAM MCD-1 XCP) protocol enums and response interfaces shared
 * between the main process, renderer, and worker scripts.
 *
 * @module xcpTypes
 * @category XCP
 */

/**
 * XCP master-to-slave command codes (the first byte / PID of a CTO request).
 * @category XCP
 */
export enum XcpCommand {
  CONNECT = 0xff,
  DISCONNECT = 0xfe,
  GET_STATUS = 0xfd,
  SYNCH = 0xfc,
  GET_COMM_MODE_INFO = 0xfb,
  GET_ID = 0xfa,
  SET_REQUEST = 0xf9,
  GET_SEED = 0xf8,
  UNLOCK = 0xf7,
  SET_MTA = 0xf6,
  UPLOAD = 0xf5,
  SHORT_UPLOAD = 0xf4,
  BUILD_CHECKSUM = 0xf3,
  TRANSPORT_LAYER_CMD = 0xf2,
  USER_CMD = 0xf1,
  // Calibration / paging
  DOWNLOAD = 0xf0,
  DOWNLOAD_NEXT = 0xef,
  DOWNLOAD_MAX = 0xee,
  SHORT_DOWNLOAD = 0xed,
  MODIFY_BITS = 0xec,
  SET_CAL_PAGE = 0xeb,
  GET_CAL_PAGE = 0xea,
  GET_PAG_PROCESSOR_INFO = 0xe9,
  GET_SEGMENT_INFO = 0xe8,
  GET_PAGE_INFO = 0xe7,
  SET_SEGMENT_MODE = 0xe6,
  GET_SEGMENT_MODE = 0xe5,
  COPY_CAL_PAGE = 0xe4,
  // DAQ
  CLEAR_DAQ_LIST = 0xe3,
  SET_DAQ_PTR = 0xe2,
  WRITE_DAQ = 0xe1,
  SET_DAQ_LIST_MODE = 0xe0,
  GET_DAQ_LIST_MODE = 0xdf,
  START_STOP_DAQ_LIST = 0xde,
  START_STOP_SYNCH = 0xdd,
  GET_DAQ_CLOCK = 0xdc,
  READ_DAQ = 0xdb,
  GET_DAQ_PROCESSOR_INFO = 0xda,
  GET_DAQ_RESOLUTION_INFO = 0xd9,
  GET_DAQ_LIST_INFO = 0xd8,
  GET_DAQ_EVENT_INFO = 0xd7,
  FREE_DAQ = 0xd6,
  ALLOC_DAQ = 0xd5,
  ALLOC_ODT = 0xd4,
  ALLOC_ODT_ENTRY = 0xd3,
  // PGM
  PROGRAM_START = 0xd2,
  PROGRAM_CLEAR = 0xd1,
  PROGRAM = 0xd0,
  PROGRAM_RESET = 0xcf,
  GET_PGM_PROCESSOR_INFO = 0xce,
  GET_SECTOR_INFO = 0xcd,
  PROGRAM_PREPARE = 0xcc,
  PROGRAM_FORMAT = 0xcb,
  PROGRAM_NEXT = 0xca,
  PROGRAM_MAX = 0xc9,
  PROGRAM_VERIFY = 0xc8,
  WRITE_DAQ_MULTIPLE = 0xc7,
  // 0xC0 introduces the second command level (sub-command in the next byte)
  GET_VERSION = 0xc0
}

/** GET_VERSION second-level sub-command (0xC0 0x00). @category XCP */
export const GET_VERSION_SUB = 0x00

/**
 * Response / packet identifier codes (first byte of a slave DTO/CTO).
 * @category XCP
 */
export enum XcpResponse {
  /** Positive response. */
  RES = 0xff,
  /** Error response, second byte is an {@link XcpErrorCode}. */
  ERR = 0xfe,
  /** Event packet. */
  EV = 0xfd,
  /** Service request packet. */
  SERV = 0xfc
}

/**
 * Byte order of multi-byte parameters, negotiated in the CONNECT response.
 * @category XCP
 */
export enum ByteOrder {
  INTEL = 0,
  MOTOROLA = 1
}

/**
 * Address granularity of the slave (smallest addressable element), from CONNECT.
 * @category XCP
 */
export enum AddressGranularity {
  BYTE = 0,
  WORD = 1,
  DWORD = 2
}

/**
 * Checksum algorithm returned by BUILD_CHECKSUM.
 * @category XCP
 */
export enum ChecksumType {
  XCP_ADD_11 = 0x01,
  XCP_ADD_12 = 0x02,
  XCP_ADD_14 = 0x03,
  XCP_ADD_22 = 0x04,
  XCP_ADD_24 = 0x05,
  XCP_ADD_44 = 0x06,
  XCP_CRC_16 = 0x07,
  XCP_CRC_16_CITT = 0x08,
  XCP_CRC_32 = 0x09,
  XCP_USER_DEFINED = 0xff
}

/**
 * XCP standard error codes (ERR response second byte).
 * @category XCP
 */
export enum XcpErrorCode {
  ERR_CMD_SYNCH = 0x00,
  ERR_CMD_BUSY = 0x10,
  ERR_DAQ_ACTIVE = 0x11,
  ERR_PGM_ACTIVE = 0x12,
  ERR_CMD_UNKNOWN = 0x20,
  ERR_CMD_SYNTAX = 0x21,
  ERR_OUT_OF_RANGE = 0x22,
  ERR_WRITE_PROTECTED = 0x23,
  ERR_ACCESS_DENIED = 0x24,
  ERR_ACCESS_LOCKED = 0x25,
  ERR_PAGE_NOT_VALID = 0x26,
  ERR_MODE_NOT_VALID = 0x27,
  ERR_SEGMENT_NOT_VALID = 0x28,
  ERR_SEQUENCE = 0x29,
  ERR_DAQ_CONFIG = 0x2a,
  ERR_MEMORY_OVERFLOW = 0x30,
  ERR_GENERIC = 0x31,
  ERR_VERIFY = 0x32,
  ERR_RESOURCE_TEMPORARY_NOT_ACCESSIBLE = 0x33
}

/**
 * A single ODT entry element for WRITE_DAQ_MULTIPLE.
 * @category XCP
 */
export interface DaqElement {
  bitOffset: number
  size: number
  address: number
  addressExt: number
}

/** Parsed CONNECT response. @category XCP */
export interface ConnectResponse {
  resource: { calpag: boolean; daq: boolean; stim: boolean; pgm: boolean; dbg: boolean }
  commModeBasic: {
    optional: boolean
    slaveBlockMode: boolean
    addressGranularity: AddressGranularity
    byteOrder: ByteOrder
  }
  maxCto: number
  maxDto: number
  protocolLayerVersion: number
  transportLayerVersion: number
}

/** Resource protection / resource availability bit field. @category XCP */
export interface ResourceFlags {
  calpag: boolean
  daq: boolean
  stim: boolean
  pgm: boolean
}

/** Parsed GET_STATUS response. @category XCP */
export interface GetStatusResponse {
  sessionStatus: {
    storeCalRequest: boolean
    storeDaqRequest: boolean
    clearDaqRequest: boolean
    daqRunning: boolean
    resume: boolean
  }
  resourceProtectionStatus: ResourceFlags
  sessionConfigurationId: number
}

/** Parsed GET_COMM_MODE_INFO response. @category XCP */
export interface GetCommModeInfoResponse {
  commModeOptional: { masterBlockMode: boolean; interleavedMode: boolean }
  maxBs: number
  minSt: number
  queueSize: number
  xcpDriverVersionNumber: number
}

/** Parsed GET_VERSION response. @category XCP */
export interface GetVersionResponse {
  protocolMajor: number
  protocolMinor: number
  transportMajor: number
  transportMinor: number
}

/**
 * Parsed GET_ID response.
 *
 * `mode` bit 0 clear means the bytes are read afterwards with UPLOAD (MTA already
 * set). Bit 0 set means the bytes are inline, in {@link GetIdResponse.data}.
 * @category XCP
 */
export interface GetIdResponse {
  mode: number
  length: number
  /** Inline identification bytes when `mode` bit 0 is set. */
  data?: number[]
}

/** Parsed GET_SEED response. @category XCP */
export interface GetSeedResponse {
  length: number
  seed: number[]
}

/** Parsed BUILD_CHECKSUM response. @category XCP */
export interface BuildChecksumResponse {
  checksumType: ChecksumType
  checksum: number
}

/** Parsed START_STOP_DAQ_LIST response. @category XCP */
export interface StartStopDaqListResponse {
  firstPid: number
}

/** Parsed GET_DAQ_PROCESSOR_INFO response. @category XCP */
export interface GetDaqProcessorInfoResponse {
  properties: number
  maxDaq: number
  maxEvent: number
  minDaq: number
  keyByte: number
}

/** Parsed GET_DAQ_RESOLUTION_INFO response. @category XCP */
export interface GetDaqResolutionInfoResponse {
  granularityDaq: number
  maxSizeDaq: number
  granularityStim: number
  maxSizeStim: number
  timestampMode: number
  timestampTicks: number
}

/** Parsed GET_DAQ_EVENT_INFO response. @category XCP */
export interface GetDaqEventInfoResponse {
  properties: number
  maxDaqList: number
  nameLength: number
  timeCycle: number
  timeUnit: number
  priority: number
}

/** Parsed GET_PAG_PROCESSOR_INFO response. @category XCP */
export interface GetPagProcessorInfoResponse {
  maxSegments: number
  properties: number
}
