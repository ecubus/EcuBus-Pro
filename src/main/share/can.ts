import EventEmitter from 'events'
import { cloneDeep } from 'lodash'

// import type { CanLOG } from '../log'

export interface CanBitrate {
  freq: number
  timeSeg1: number
  timeSeg2: number
  sjw: number
  preScaler: number
  clock?: string
  zlgSpec?: string
}

/** ETAS classic CAN uses 10 quanta per bit, including one sync quantum before TSEG1. */
export function etasMaxSjw(percent: number) {
  return Math.max(1, Math.min(4, Math.floor(percent / 10) - 1, Math.floor((100 - percent) / 10)))
}

/**
 * Bit rate shown in the device table:
 * clock / (prescaler * (tseg1 + tseg2 + 1)).
 * `clockMHz` overrides `bitrate.clock` for a CAN FD data-phase row, which uses the nominal clock.
 */
export function nominalBitrateHz(bitrate: CanBitrate, clockMHz?: number): number {
  const clock = Number(clockMHz ?? bitrate.clock ?? 0) * 1_000_000
  const quanta = Number(bitrate.timeSeg1) + Number(bitrate.timeSeg2) + 1
  const prescaler = Number(bitrate.preScaler)
  if (clock > 0 && quanta > 1 && prescaler > 0) {
    return Math.round(clock / (prescaler * quanta))
  }
  return Number(bitrate.freq)
}

/**
 * Longest bit the Leaf Light v2 classic CAN controller still decodes.
 * canSetBusParams accepts 32 quanta and reports the requested bit rate, but the
 * controller then sees no frames. CAN FD data-phase timing is not limited here.
 */
export const KVASER_MAX_QUANTA = 16

/** Integer prescaler that comes closest to `freq` at this clock and bit length. */
export function prescalerForRequestedRate(clockMHz: number, freq: number, quanta: number): number {
  if (!(clockMHz > 0) || !(freq > 0) || !(quanta > 1)) return 1
  return Math.max(1, Math.round((clockMHz * 1_000_000) / (freq * quanta)))
}

export function isValidBitrateHz(hz: number): boolean {
  return Number.isFinite(hz) && hz > 0
}

/** Reject invalid input even when the timing fields alone yield a usable rate. */
export function bitrateMismatch(
  bitrate: CanBitrate,
  clockMHz?: number
): { timingHz: number; frequencyHz: number } | undefined {
  const timingHz = nominalBitrateHz(bitrate, clockMHz)
  const frequencyHz = Math.round(Number(bitrate.freq))
  if (isValidBitrateHz(frequencyHz) && timingHz === frequencyHz) return undefined
  return { timingHz, frequencyHz }
}

export function formatBitrateMismatch(
  vendor: string,
  mismatch: { timingHz: number; frequencyHz: number }
): string {
  if (!isValidBitrateHz(mismatch.frequencyHz)) {
    return `${vendor} frequency must be a positive, finite number of Hz.`
  }
  return `${vendor} bitrate mismatch: frequency is ${mismatch.frequencyHz} Hz but the timing calculates ${mismatch.timingHz} Hz. Make both fields match, then start again.`
}

/** Only the classic Leaf Light needs the 16-quanta workaround. */
export function kvaserNominalTiming(bitrate: CanBitrate, canfd: boolean, channelName: string) {
  const limitQuanta = !canfd && /\bleaf[\s-]*light\b/i.test(channelName)
  const timing = kvaserBusTiming(bitrate, undefined, { limitQuanta })
  if (limitQuanta) {
    const error = kvaserClassicQuantaError(timing.tseg1, timing.tseg2)
    if (error) throw new Error(error)
  }
  return timing
}

/** Check the result of fitting classic Leaf Light timing to the controller. */
export function kvaserClassicQuantaError(tseg1: number, tseg2: number): string | undefined {
  const quanta = tseg1 + tseg2 + 1
  if (quanta <= KVASER_MAX_QUANTA) return undefined
  return `Kvaser timing needs ${quanta} bit quanta, and this controller only decodes up to ${KVASER_MAX_QUANTA}. Choose a bit rate that divides the clock with a shorter bit.`
}

export interface NominalWatchUpdate {
  nominalPrescaler?: number
  nominalFreq?: number
  fdPrescaler?: number
  fdFreq?: number
  /** True when the prescaler change must not be read back as a user timing edit. */
  holdEcho: boolean
}

/**
 * Decide how a Kvaser or Vector timing form should follow one edit.
 * A frequency edit only changes the prescaler. A timing edit updates the
 * frequency. While `held` is set, neither write happens, so loading a saved
 * device or applying the prescaler itself cannot replace the typed rate.
 */
export function planNominalUpdate(input: {
  held: boolean
  clockMHz: number
  prev?: ReadonlyArray<number | string | undefined> | null
  next?: ReadonlyArray<number | string | undefined> | null
}): NominalWatchUpdate {
  const empty: NominalWatchUpdate = { holdEcho: false }
  if (input.held || !input.prev || !input.next) return empty
  const now = input.next
  const prev = input.prev
  const clock = input.clockMHz
  const update: NominalWatchUpdate = { holdEcho: false }
  const nominalTimingChanged =
    now[0] !== prev[0] || now[1] !== prev[1] || now[2] !== prev[2] || now[3] !== prev[3]
  const nominalFreqEdited = now[4] !== prev[4] && !nominalTimingChanged
  const tseg1 = Number(now[2])
  const tseg2 = Number(now[3])
  if (nominalFreqEdited && Number(now[4]) > 0 && tseg1 > 0 && tseg2 > 0) {
    const prescaler = prescalerForRequestedRate(clock, Number(now[4]), tseg1 + tseg2 + 1)
    if (prescaler !== Number(now[1])) update.nominalPrescaler = prescaler
  } else if (nominalTimingChanged && Number(now[1]) > 0 && tseg1 > 0 && tseg2 > 0) {
    const freq = nominalBitrateHz({
      freq: Number(now[4] ?? 0),
      preScaler: Number(now[1]),
      timeSeg1: tseg1,
      timeSeg2: tseg2,
      sjw: 1,
      clock: String(clock)
    })
    if (freq > 0 && freq !== Number(now[4])) update.nominalFreq = freq
  }
  const fdTseg1 = Number(now[6])
  const fdTseg2 = Number(now[7])
  if (!(fdTseg1 > 0) || !(fdTseg2 > 0)) {
    update.holdEcho = update.nominalPrescaler != null
    return update
  }
  const fdTimingChanged = now[5] !== prev[5] || now[6] !== prev[6] || now[7] !== prev[7]
  const fdFreqEdited = now[8] !== prev[8] && !fdTimingChanged && !nominalTimingChanged
  if (fdFreqEdited && Number(now[8]) > 0) {
    const prescaler = prescalerForRequestedRate(clock, Number(now[8]), fdTseg1 + fdTseg2 + 1)
    if (prescaler !== Number(now[5])) update.fdPrescaler = prescaler
  } else if ((fdTimingChanged || now[0] !== prev[0]) && Number(now[5]) > 0) {
    const freq = nominalBitrateHz({
      freq: Number(now[8] ?? 0),
      preScaler: Number(now[5]),
      timeSeg1: fdTseg1,
      timeSeg2: fdTseg2,
      sjw: 1,
      clock: String(clock)
    })
    if (freq > 0 && freq !== Number(now[8])) update.fdFreq = freq
  }
  update.holdEcho = update.nominalPrescaler != null || update.fdPrescaler != null
  return update
}

/**
 * Bit timing to pass to canSetBusParams.
 * The frequency is the device-table baud rate. For classic CAN, segments longer
 * than the Leaf can decode are shortened only when the device clock still divides
 * the same bit rate by an integer prescaler.
 */
export function kvaserBusTiming(
  bitrate: CanBitrate,
  clockMHz?: number,
  options?: { limitQuanta?: boolean }
): { freq: number; tseg1: number; tseg2: number; sjw: number } {
  const clock = Number(clockMHz ?? bitrate.clock ?? 0)
  const freq = nominalBitrateHz(bitrate, clockMHz)
  let tseg1 = Math.max(1, Math.round(Number(bitrate.timeSeg1)))
  let tseg2 = Math.max(1, Math.round(Number(bitrate.timeSeg2)))
  const quanta = tseg1 + tseg2 + 1
  if (options?.limitQuanta !== false && quanta > KVASER_MAX_QUANTA && clock > 0 && freq > 0) {
    const fitted = fitKvaserQuanta(clock * 1_000_000, freq, (tseg1 + 1) / quanta)
    if (fitted) {
      tseg1 = fitted.tseg1
      tseg2 = fitted.tseg2
    }
  }
  const sjw = Math.max(1, Math.min(Math.round(Number(bitrate.sjw) || 1), tseg1, tseg2))
  return { freq, tseg1, tseg2, sjw }
}

function fitKvaserQuanta(
  clockHz: number,
  freq: number,
  sample: number
): { tseg1: number; tseg2: number } | undefined {
  let best: { tseg1: number; tseg2: number; err: number } | undefined
  for (let quanta = 8; quanta <= KVASER_MAX_QUANTA; quanta++) {
    const prescaler = clockHz / (freq * quanta)
    if (prescaler < 1 || Math.abs(prescaler - Math.round(prescaler)) > 1e-6) continue
    const tseg2 = Math.max(1, Math.min(quanta - 2, Math.round(quanta * (1 - sample))))
    const tseg1 = quanta - 1 - tseg2
    if (tseg1 < 1) continue
    const err = Math.abs((tseg1 + 1) / quanta - sample)
    if (!best || err < best.err) best = { tseg1, tseg2, err }
  }
  return best
}

export type CanVendor =
  | 'etas'
  | 'peak'
  | 'simulate'
  | 'zlg'
  | 'kvaser'
  | 'toomoss'
  | 'vector'
  | 'slcan'
  | 'ecubus'
  | 'candle'
  | 'renode'
  | 'cansub'
  | 'cortexcan'

// Display label for the CortexCAN vendor key.
export const CORTEXCAN_NAME = 'CortexCAN'

export function canVendorLabel(vendor = '', style: 'upper' | 'original' = 'upper') {
  if (vendor === 'cortexcan') return CORTEXCAN_NAME
  return style === 'upper' ? vendor.toUpperCase() : vendor
}

export const RENODE_DEFAULT_HOST = '127.0.0.1'
export const RENODE_DEFAULT_PORT = 1234
export const RENODE_DEFAULT_MACHINE = 'machine-0'
export const RENODE_DEFAULT_BUS = 'sysbus.can_external'

export interface CanBaseInfo {
  id: string
  handle: any
  name: string
  vendor: CanVendor
  canfd: boolean
  bitrate: CanBitrate
  bitratefd?: CanBitrate
  silent?: boolean
  database?: string
  toomossRes?: boolean
  zlgRes?: boolean
  candleRes?: boolean
  slcanDelay?: number
  /** Renode External Control server host. Default 127.0.0.1. */
  renodeHost?: string
  /** Renode External Control TCP port. Default 1234. */
  renodePort?: number
  /** Renode machine name, for example machine-0. */
  renodeMachine?: string
  /** CANExternalControlBus path, for example sysbus.can_external. */
  renodeBus?: string
  /** CANsub hostname or IP, for example 2c08fbb4-usb.local or 192.168.1.20. */
  cansubHost?: string
}

export interface SignalDefine {
  default: string
  define: string
  name: string
  type: string
}

/**
 * Value tables mapping string keys to string values for CAN signal enumerations.
 * @category CAN
 */
export interface ValueTables {
  string: Record<string, string>
}

/**
 * CAN database containing messages, signals, ECUs, and related definitions.
 * @category CAN
 */
export interface CanDB {
  id: string
  name: string
  attributes: Record<string, any>
  baudrate: number
  ecu_defines: EcuDefine[]
  ecus: Record<string, any>
  enumerations: Enumerations
  env_defines: EnvDefine[]
  env_vars: EnvVars
  fd_baudrate: number
  frame_defines: FrameDefine[]
  global_defines: GlobalDefine[]
  messages: Message[]
  signal_defines: SignalDefine[]
  value_tables: ValueTables
  version?: string
  /** Original DBC file path (set during import) */
  filePath?: string
}

/**
 * ECU (Electronic Control Unit) definition for CAN database.
 * @category CAN
 */
export interface EcuDefine {
  default: string
  define: string
  name: string
  type: string
}

/**
 * Enumerations mapping numeric values to string labels for CAN signals.
 * @category CAN
 */
export interface Enumerations {
  [key: string]: Record<number, string>
}

/**
 * Environment variable definition for CAN database.
 * @category CAN
 */
export interface EnvDefine {
  default: any
  define: string
  name: string
  type: string
}

/**
 * Environment variables in CAN database, keyed by variable name.
 * @category CAN
 */
export interface EnvVars {
  [key: string]: {
    initialValue: string
    values: Record<string, string>
    unit?: string
    varType: string
  }
}

/**
 * Frame (message) attribute definition for CAN database.
 * @category CAN
 */
export interface FrameDefine {
  default: string
  define: string
  name: string
  type: string
}

/**
 * Global attribute definition for CAN database.
 * @category CAN
 */
export interface GlobalDefine {
  default: string
  define: string
  name: string
  type: string
}

/**
 * CAN message (frame) definition containing signals and metadata.
 * @category CAN
 */
export interface Message {
  attributes: Record<string, any>
  comment: string
  cycle_time: number
  header_id: any
  id: number
  is_complex_multiplexed: boolean
  is_extended_frame: boolean
  is_fd: boolean
  is_j1939: boolean
  length: number
  mux_names: Record<string, string>
  name: string
  pdu_name: string
  signals: Signal[]
  transmitters: string[]
}

/**
 * CAN signal definition with bit layout, scaling, and value mapping.
 * @category CAN
 */
export interface Signal {
  attributes: Record<string, any>
  bit_length: number
  comment?: string
  comments: Record<string, string>
  factor: string
  initial_value: string
  value?: string
  physValue?: string
  is_big_endian: boolean
  is_float: boolean
  is_multiplexer: boolean
  is_signed: boolean
  max: string
  min: string
  mux_val_grp?: number[][]
  mux_value?: number
  name: string
  offset: string
  receivers: string[]
  start_bit: number
  values: Record<string, string>
  unit?: string
  multiplex: any
  muxer_for_signal?: string
}

/**
 * Represents a CAN (Controller Area Network) message.
 *
 * @category CAN
 * @template T - The type of the signal data.
 */
export type CanMessage<T = any> = {
  /**
   * The name of the CAN message.
   */
  name?: string
  /**
   * The device associated with the CAN message.
   */
  device?: string

  /**
   * The direction of the CAN message, either 'IN' for incoming or 'OUT' for outgoing.
   */
  dir: 'IN' | 'OUT'

  /**
   * The data payload of the CAN message.
   */
  data: Buffer

  /**
   * The raw DLC code. Set when it cannot be derived from `data.length`,
   * e.g. a remote frame or a classic CAN frame with DLC 9-15.
   * When omitted, the DLC is derived from `data.length`.
   */
  dlc?: number

  /**
   * The timestamp of when the CAN message was sent/recv.
   */
  ts?: number

  /**
   * The identifier of the CAN message.
   */
  id: number

  /**
   * The type of the CAN message.
   */
  msgType: CanMsgType

  /**
   * Indicates whether the CAN message is simulated.
   * This property is optional.
   */
  isSimulate?: boolean
  /**
   * The database id of the CAN message.
   */
  database?: string

  /**
   * Absolute UTC time string for display (e.g. "2024-01-15 08:30:12.345").
   * Set by replay module when using original recording time.
   */
  absTimeStr?: string

  /**
   * Original timestamp in microseconds from log file (before tsOffset).
   * Set by replay module when using original recording time.
   */
  originalTs?: number

  /**
   * The children signals of the CAN message.
   * internal use
   */
  signals?: T
}

/**
 * Enumeration representing different CAN (Controller Area Network) ID types.
 *
 * @category CAN
 * @enum {string}
 * @readonly
 */
export enum CAN_ID_TYPE {
  STANDARD = 'STANDARD',
  EXTENDED = 'EXTENDED'
}

/**
 * Enumeration representing different CAN (Controller Area Network) address types.
 *
 * @category CAN
 * @enum {string}
 * @readonly
 */
export enum CAN_ADDR_TYPE {
  PHYSICAL = 'PHYSICAL',
  FUNCTIONAL = 'FUNCTIONAL'
}

/**
 * Enumeration representing different CAN (Controller Area Network) address formats.
 *
 * @category CAN
 * @enum {string}
 * @readonly
 */
export enum CAN_ADDR_FORMAT {
  NORMAL = 'NORMAL',
  FIXED_NORMAL = 'NORMAL_FIXED',
  EXTENDED = 'EXTENDED',
  MIXED = 'MIXED',
  ENHANCED = 'ENHANCED'
}

/**
 * Represents a CAN (Controller Area Network) message type.
 * @category CAN

 */
export interface CanMsgType {
  /**
   * The type of CAN ID.
   */
  idType: CAN_ID_TYPE

  /**
   * Indicates if Bit Rate Switching (BRS) is enabled.
   */
  brs: boolean

  /**
   * Indicates if CAN FD (Flexible Data-rate) is used.
   */
  canfd: boolean

  /**
   * Indicates if the message is a remote frame.
   */
  remote: boolean

  /**
   * Indicates if the Error State Indicator (ESI) bit of a CAN FD frame is set.
   */
  esi?: boolean

  /**
   * Optional unique identifier for the message.
   */
  uuid?: string
}

export enum CAN_ERROR_ID {
  CAN_BUS_ERROR,
  CAN_READ_TIMEOUT,
  CAN_BUS_BUSY,
  CAN_BUS_CLOSED,
  CAN_INTERNAL_ERROR,
  CAN_PARAM_ERROR,
  CAN_DRIVER_SILENT
}

const canErrorMap: Record<CAN_ERROR_ID, string> = {
  [CAN_ERROR_ID.CAN_BUS_ERROR]: 'bus error',
  [CAN_ERROR_ID.CAN_READ_TIMEOUT]: 'read timeout',
  [CAN_ERROR_ID.CAN_BUS_BUSY]: 'bus busy',
  [CAN_ERROR_ID.CAN_INTERNAL_ERROR]: 'dll lib internal error',
  [CAN_ERROR_ID.CAN_BUS_CLOSED]: 'bus closed',
  [CAN_ERROR_ID.CAN_PARAM_ERROR]: 'param error',
  [CAN_ERROR_ID.CAN_DRIVER_SILENT]: 'driver silent'
}

export function getTsUs() {
  const hrtime = process.hrtime()
  const seconds = hrtime[0]
  const nanoseconds = hrtime[1]
  return seconds * 1000000 + Math.floor(nanoseconds / 1000)
}

export interface CanInterAction {
  uuid: string
  trigger: {
    type: 'manual' | 'periodic'
    period?: number
    onKey?: string
  }
  name: string
  database?: string
  id: string
  channel: string
  type: 'canfd' | 'can' | 'ecan' | 'ecanfd'
  dlc: number
  brs?: boolean
  remote?: boolean
  data: string[]
}
export function formatError(error: unknown) {
  const errObj =
    error instanceof Error
      ? error
      : new Error(
          typeof error === 'string'
            ? error
            : error == null
              ? 'Unknown error'
              : (() => {
                  try {
                    return JSON.stringify(error)
                  } catch {
                    return String(error)
                  }
                })()
        )

  const stack = errObj.stack || ''

  // Get first stack line (usually contains error location)
  const locationLine = stack.split('\n')[1]?.trim() || ''

  // Extract file location info
  const locationMatch = locationLine.match(/webpack:\\ecubuspro\\(.*):(\d+):(\d+)\)$/)

  let location = ''
  if (locationMatch) {
    const [, file, line, column] = locationMatch
    //
    // Convert webpack path to GitHub URL，#L${line}C${column}-L${line}C${column}
    location = `https://github.com/ecubus/EcuBus-Pro/blob/master/${file}#L${line}C${column}`
  } else {
    // at listener (D:\code\ecubus-pro\resources\examples\test_simple\node.ts:5:11)
    const newMatch = locationLine.match(/\((.*):(\d+):(\d+)\)/)
    if (newMatch) {
      const [, file, line, column] = newMatch
      location = `file://${file}:${line}:${column}`
    } else {
      location = locationLine || 'unknown'
    }
  }

  // Return simplified error message
  return `Error: ${errObj.message || 'Unknown error'}, Pos: ${location || 'unknown'}`
}

export class CanError extends Error {
  errorId: CAN_ERROR_ID
  msgType: CanMsgType
  data?: Buffer
  constructor(errorId: CAN_ERROR_ID, msgType: CanMsgType, data?: Buffer, extMsg?: string) {
    super(canErrorMap[errorId] + (extMsg ? `,${extMsg}` : ''))
    this.errorId = errorId
    this.msgType = msgType
    this.data = data
  }
}

/**
 * @category CAN
 */
export interface CanAddr extends CanMsgType {
  name: string
  addrFormat: CAN_ADDR_FORMAT
  addrType: CAN_ADDR_TYPE
  desc?: string
  SA: string
  TA: string
  AE: string
  canIdTx: string
  canIdRx: string
  nAs: number
  nAr: number
  nBs: number
  nCr: number
  nBr?: number
  nCs?: number
  stMin: number
  bs: number
  maxWTF: number
  uuid?: string
  dlc: number
  padding: boolean
  paddingValue: string
}

export interface CandleCapability {
  feature: number
  fclk_can: number
  tseg1_min: number
  tseg1_max: number
  tseg2_min: number
  tseg2_max: number
  sjw_max: number
  brp_min: number
  brp_max: number
  brp_inc: number
}

export interface CanDevice {
  label: string
  id: string
  handle: any
  serialNumber?: string
  busy?: boolean
  /** Vendor-specific metadata, keyed by vendor name */
  extra?: {
    candle?: {
      cap?: CandleCapability
      dataCap?: CandleCapability
      fdSupported?: boolean
      Res?: boolean
    }
  }
}

export interface CanEventMap {
  sendTp: [
    info: {
      data: Buffer
      ts: number
      id: number
      idType: CAN_ID_TYPE
      canfd: boolean
      brs: boolean
      remote: boolean
    }
  ]
  sendBase: [
    info: {
      data: Buffer
      ts: number
      id: number
      idType: CAN_ID_TYPE
      canfd: boolean
      brs: boolean
      remote: boolean
    }
  ]
  recvTp: [
    info: {
      data: Buffer
      ts: number
      id: number
      idType: string
      canfd: boolean
      brs: boolean
      remote: boolean
    }
  ]
  recvBase: [
    info: {
      data: Buffer
      ts: number
      id: number
      idType: string
      canfd: boolean
      brs: boolean
      remote: boolean
    }
  ]
  errorTp: [
    info: {
      dir: 'send' | 'recv'
      data: Buffer
      ts: number
      id: number
      idType: string
      canfd: boolean
      brs: boolean
      remote: boolean
      msg: string
    }
  ]
}

export function getLenByDlc(dlc: number, canFd: boolean) {
  const map: Record<number, number> = {
    0: 8,
    1: 8,
    2: 8,
    3: 8,
    4: 8,
    5: 8,
    6: 8,
    7: 8,
    8: 8,
    9: 8,
    10: 8,
    11: 8,
    12: 8,
    13: 8,
    14: 8,
    15: 8
  }
  const mapFd: Record<number, number> = {
    0: 8,
    1: 8,
    2: 8,
    3: 8,
    4: 8,
    5: 8,
    6: 8,
    7: 8,
    8: 8,
    9: 12,
    10: 16,
    11: 20,
    12: 24,
    13: 32,
    14: 48,
    15: 64
  }
  if (canFd) {
    return mapFd[dlc] || 0
  } else {
    return map[dlc] || 0
  }
}
export function getDlcByLen(len: number, canFd: boolean) {
  const map: Record<number, number> = {
    0: 0,
    1: 1,
    2: 2,
    3: 3,
    4: 4,
    5: 5,
    6: 6,
    7: 7,
    8: 8
  }
  const mapFd: Record<number, number> = {
    0: 0,
    1: 1,
    2: 2,
    3: 3,
    4: 4,
    5: 5,
    6: 6,
    7: 7,
    8: 8,
    12: 9,
    16: 10,
    20: 11,
    24: 12,
    32: 13,
    48: 14,
    64: 15
  }

  if (canFd) {
    return mapFd[len] || 0
  } else {
    return map[len] || 0
  }
}
export function addrToId(addr: CanAddr): number {
  let id = Number(addr.canIdTx)
  if (addr.addrFormat == CAN_ADDR_FORMAT.FIXED_NORMAL) {
    id = calcCanIdNormalFixed(Number(addr.SA), Number(addr.TA), addr.addrType)
  } else if (addr.addrFormat == CAN_ADDR_FORMAT.MIXED) {
    if (addr.idType == CAN_ID_TYPE.EXTENDED) {
      id = calcCanIdMixed(Number(addr.SA), Number(addr.TA), addr.addrType)
    }
  }
  return id
}
export function addrToStr(addr: CanAddr): string {
  const cAddr = cloneDeep(addr)
  delete cAddr.uuid
  const jsonString = JSON.stringify(cAddr, Object.keys(cAddr).sort())
  return jsonString
}

export function swapAddr(addr: CanAddr): CanAddr {
  const cloneAddr = cloneDeep(addr)
  const tmp = cloneAddr.SA
  cloneAddr.SA = cloneAddr.TA
  cloneAddr.TA = tmp
  const tmpid = cloneAddr.canIdTx
  cloneAddr.canIdTx = cloneAddr.canIdRx
  cloneAddr.canIdRx = tmpid
  return cloneAddr
}
export function calcCanIdMixed(sa: number, ta: number, addrType: CAN_ADDR_TYPE) {
  if (addrType === CAN_ADDR_TYPE.PHYSICAL) {
    //29bit 110|0|0|206|N_TA|N_SA
    return 0x18ce0000 | (ta << 8) | sa
  } else {
    //29bit 110|0|0|205|N_TA|N_SA
    return 0x18cd0000 | (ta << 8) | sa
  }
}

export function calcCanIdNormalFixed(sa: number, ta: number, addrType: CAN_ADDR_TYPE) {
  if (addrType === CAN_ADDR_TYPE.PHYSICAL) {
    //29bit 110|0|0|218|N_TA|N_SA
    return 0x18da0000 | (ta << 8) | sa
  } else {
    //29bit 110|0|0|219|N_TA|N_SA
    return 0x18db0000 | (ta << 8) | sa
  }
}
