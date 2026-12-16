/**
 * SAE J1939-73 diagnostic trouble codes carried by DM1 (active) and DM2
 * (previously active). SPN names are not embedded: the J1939 digital annex is
 * licensed separately. Callers can supply names from a DBC SPN attribute or a CSV.
 */

export const J1939_PGN_DM1 = 0xfeca
export const J1939_PGN_DM2 = 0xfecb
export const J1939_PGN_TP_CM = 0xec00
export const J1939_PGN_TP_DT = 0xeb00

const TP_BAM = 32
const TP_RTS = 16
const TP_ABORT = 255
const TP_MAX_PACKETS = 255
const TP_MAX_SIZE = 1785

export type DmKind = 'DM1' | 'DM2'
export type SpnLegacyVersion = 1 | 2 | 3
export type SpnVersion = 1 | 2 | 3 | 4
export type LampCode = 0 | 1 | 2 | 3

export interface J1939Id {
  id: number
  priority: number
  edp: number
  dp: number
  pf: number
  ps: number
  sa: number
  pgn: number
  da?: number
}

export interface LampField {
  status: LampCode
  flash: LampCode
}

export interface LampStatus {
  malfunction: LampField
  redStop: LampField
  amberWarning: LampField
  protect: LampField
}

export interface ParsedDtc {
  bytes: [number, number, number, number]
  fmi: number
  oc: number
  /** 0 = version 4. 1 = version 1, 2, or 3, which share this bit and must be selected. */
  cm: 0 | 1
  spnByVersion: Record<SpnVersion, number>
}

export interface CanFrameInput {
  id: number
  data: Uint8Array
  source?: 'live' | 'manual'
  extended?: boolean
  remote?: boolean
  ts?: number
  channel?: string
  device?: string
  dir?: string
}

export interface DmSnapshot {
  key: string
  kind: DmKind
  pgn: number
  sa: number
  priority: number
  canId: number
  channel: string
  device: string
  dir?: string
  ts?: number
  timeLabel: string
  lamps: LampStatus
  dtcs: ParsedDtc[]
}

export interface DmChange {
  action: 'active' | 'cleared' | 'updated' | 'lamps'
  kind: DmKind
  sa: number
  spn?: number
  fmi?: number
  oc?: number
  previousOc?: number
}

export interface FaultRow {
  id: string
  hasFault: boolean
  time: string
  channel: string
  device: string
  sa: number
  saText: string
  kind: DmKind
  pgn: number
  pgnText: string
  spn?: number
  spnText: string
  fmi?: number
  fmiText: string
  oc?: number
  ocText: string
  cm?: number
  versionText: string
  alternatives: string
  lamps: LampStatus
  lampText: string
  raw: string
  canId: string
  priority: number
  dir?: string
  detailLamps: string
}

export interface ParsedFrameLine {
  frames: CanFrameInput[]
  errors: string[]
}

const FMI_TEXT: Record<number, string> = {
  0: 'Data valid but above normal, most severe',
  1: 'Data valid but below normal, most severe',
  2: 'Data erratic, intermittent, or incorrect',
  3: 'Voltage above normal, or shorted high',
  4: 'Voltage below normal, or shorted low',
  5: 'Current below normal, or open circuit',
  6: 'Current above normal, or grounded circuit',
  7: 'Mechanical system not responding or out of adjustment',
  8: 'Abnormal frequency, pulse width, or period',
  9: 'Abnormal update rate',
  10: 'Abnormal rate of change',
  11: 'Failure mode not identifiable',
  12: 'Bad intelligent device or component',
  13: 'Out of calibration',
  14: 'Special instructions',
  15: 'Data valid but above normal, least severe',
  16: 'Data valid but above normal, moderately severe',
  17: 'Data valid but below normal, least severe',
  18: 'Data valid but below normal, moderately severe',
  19: 'Received network data in error',
  20: 'Data drifted high',
  21: 'Data drifted low',
  31: 'Condition exists'
}

/** Preferred addresses used often enough to label a fault. The numeric SA stays authoritative. */
const SOURCE_ADDRESS: Record<number, string> = {
  0: 'Engine #1',
  1: 'Engine #2',
  3: 'Transmission #1',
  11: 'Brake controller',
  15: 'Engine retarder',
  16: 'Driveline retarder',
  17: 'Cruise control',
  18: 'Fuel system',
  23: 'Instrument cluster',
  33: 'Body controller',
  249: 'Off-board diagnostic tool #1',
  250: 'Off-board diagnostic tool #2',
  251: 'On-board data logger',
  254: 'Null address',
  255: 'Global'
}

export const J1939_EXAMPLE_FRAMES = `# Engine #1, MIL on, SPN 110 FMI 0 occurrence 1
18FECA00 43 FF 6E 00 00 01 FF FF
# Transmission #1, lamps off, no active DTC
18FECA03 00 FF 00 00 00 00 FF FF
# Brake controller, three DTCs reassembled from BAM + TP.DT
1CECFF0B 20 0E 00 02 FF CA FE 00
1CEBFF0B 01 04 FF E7 0A 04 01 BE
1CEBFF0B 02 00 03 05 6E 00 0B 02
`

export function toHex(value: number, width: number): string {
  return (value >>> 0).toString(16).toUpperCase().padStart(width, '0')
}

export function bytesToHex(bytes: ArrayLike<number>): string {
  return Array.from(bytes, (byte) => toHex(byte & 0xff, 2)).join(' ')
}

export function decodeJ1939Id(id: number): J1939Id | undefined {
  if (!Number.isInteger(id) || id < 0 || id > 0x1fffffff || id <= 0x7ff) return undefined
  const sa = id & 0xff
  const ps = (id >> 8) & 0xff
  const pf = (id >> 16) & 0xff
  const dp = (id >> 24) & 1
  const edp = (id >> 25) & 1
  const priority = (id >> 26) & 7
  const pgn = (edp << 17) | (dp << 16) | (pf << 8) | (pf >= 240 ? ps : 0)
  return {
    id,
    priority,
    edp,
    dp,
    pf,
    ps,
    sa,
    pgn,
    da: pf < 240 ? ps : undefined
  }
}

export function dmKindFromPgn(pgn: number): DmKind | undefined {
  if (pgn === J1939_PGN_DM1) return 'DM1'
  if (pgn === J1939_PGN_DM2) return 'DM2'
  return undefined
}

function twoBits(byte: number, shift: number): LampCode {
  return ((byte >> shift) & 0x3) as LampCode
}

export function decodeLamps(statusByte: number, flashByte: number): LampStatus {
  const field = (shift: number): LampField => ({
    status: twoBits(statusByte, shift),
    flash: twoBits(flashByte, shift)
  })
  return {
    malfunction: field(6),
    redStop: field(4),
    amberWarning: field(2),
    protect: field(0)
  }
}

export function lampStatusText(status: LampCode): string {
  return ['Off', 'On', 'Reserved', 'Not available'][status]
}

export function flashStatusText(flash: LampCode): string {
  return ['Slow flash', 'Fast flash', 'Reserved', 'Do not flash'][flash]
}

const LAMP_FIELDS = [
  ['malfunction', 'MIL'],
  ['redStop', 'Red stop'],
  ['amberWarning', 'Amber'],
  ['protect', 'Protect']
] as const

export function activeLampLabels(lamps: LampStatus): string[] {
  const labels: string[] = []
  for (const [key, name] of LAMP_FIELDS) {
    const field = lamps[key]
    if (field.status !== 1) continue
    if (field.flash === 0) labels.push(`${name} slow`)
    else if (field.flash === 1) labels.push(`${name} fast`)
    else labels.push(name)
  }
  return labels
}

export function lampDetailText(lamps: LampStatus): string {
  return LAMP_FIELDS.map(([key, name]) => {
    const field = lamps[key]
    return `${name}: ${lampStatusText(field.status)}, ${flashStatusText(field.flash)}`
  }).join('\n')
}

/**
 * Four DTC bytes, transmitted low SPN byte first when CM is 0 (version 4):
 * byte1 SPN[7:0], byte2 SPN[15:8], byte3 SPN[18:16] in bits 8-6 and FMI in bits 5-1,
 * byte4 CM in bit 8 and occurrence count in bits 7-1.
 * CM 1 does not say which of versions 1-3 applies. Version 3 uses the same SPN bits as version 4.
 */
export function decodeDtc(bytes: ArrayLike<number>): ParsedDtc | undefined {
  if (bytes.length < 4) return undefined
  const b1 = bytes[0] & 0xff
  const b2 = bytes[1] & 0xff
  const b3 = bytes[2] & 0xff
  const b4 = bytes[3] & 0xff
  const version4 = b1 | (b2 << 8) | ((b3 & 0xe0) << 11)
  return {
    bytes: [b1, b2, b3, b4],
    fmi: b3 & 0x1f,
    oc: b4 & 0x7f,
    cm: ((b4 >> 7) & 1) as 0 | 1,
    spnByVersion: {
      1: (b1 << 11) | (b2 << 3) | (b3 >> 5),
      2: (b2 << 11) | (b1 << 3) | (b3 >> 5),
      3: version4,
      4: version4
    }
  }
}

export function isPlaceholderDtc(dtc: ParsedDtc): boolean {
  const [b1, b2, b3, b4] = dtc.bytes
  if (b1 === 0 && b2 === 0 && b3 === 0 && b4 === 0) return true
  if (b1 === 0xff && b2 === 0xff && b3 === 0xff && b4 === 0xff) return true
  return dtc.spnByVersion[4] === 0x7ffff && dtc.fmi === 31
}

export function parseDmPayload(
  data: Uint8Array,
  allowSingleFramePadding = false
): { lamps: LampStatus; dtcs: ParsedDtc[] } | undefined {
  // A usable DM needs the two lamp bytes plus one 4-byte DTC. A raw CAN or
  // CAN FD frame may be padded out to the next DLC; the extra bytes are not
  // another DTC. A reassembled transport payload must be an exact multiple of
  // 4, or it must not replace the previous snapshot.
  if (data.length < 6) return undefined
  const body = data.length - 2
  const aligned = body % 4 === 0
  const paddedSingle = allowSingleFramePadding && SINGLE_FRAME_DLC.has(data.length) && body >= 4
  if (!aligned && !paddedSingle) return undefined
  const dtcs: ParsedDtc[] = []
  const dtcBytes = aligned ? body : body - (body % 4)
  if (!aligned) {
    // Only real padding may be dropped. A chopped DTC must not replace the
    // previous snapshot and make that fault look cleared.
    const tail = data.subarray(2 + dtcBytes)
    const pad = tail[0]
    if (tail.length === 0 || (pad !== 0xff && pad !== 0x00) || tail.some((byte) => byte !== pad)) {
      return undefined
    }
  }
  for (let offset = 2; offset + 4 <= 2 + dtcBytes; offset += 4) {
    const dtc = decodeDtc(data.subarray(offset, offset + 4))
    if (dtc && !isPlaceholderDtc(dtc)) dtcs.push(dtc)
  }
  return { lamps: decodeLamps(data[0], data[1]), dtcs }
}

export function selectSpn(
  dtc: ParsedDtc,
  legacy: SpnLegacyVersion
): { spn: number; version: SpnVersion } {
  if (dtc.cm === 0) return { spn: dtc.spnByVersion[4], version: 4 }
  return { spn: dtc.spnByVersion[legacy], version: legacy }
}

export function fmiText(fmi: number): string {
  return FMI_TEXT[fmi] ?? (fmi >= 22 && fmi <= 30 ? 'Reserved' : `Unknown FMI ${fmi}`)
}

export function sourceAddressName(sa: number): string {
  return SOURCE_ADDRESS[sa] ?? ''
}

export function formatSourceAddress(sa: number): string {
  const hex = `0x${toHex(sa, 2)}`
  const name = sourceAddressName(sa)
  return name ? `${hex} ${name}` : hex
}

export function formatCanId(id: number): string {
  return toHex(id & 0x1fffffff, 8)
}

function readSpnAttribute(attributes?: Record<string, unknown>): number | undefined {
  if (!attributes) return undefined
  for (const [key, raw] of Object.entries(attributes)) {
    if (!/^spn$/i.test(key) && !/gensigspn/i.test(key)) continue
    const value =
      raw && typeof raw === 'object' && 'value' in raw ? (raw as { value: unknown }).value : raw
    if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0x7ffff) {
      return value
    }
    if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) {
      const parsed = Number(value.trim())
      if (parsed > 0 && parsed <= 0x7ffff) return parsed
    }
  }
  return undefined
}

export interface SpnSignalSource {
  messages?: Array<{
    signals?: Array<{
      name?: string
      comment?: string | null
      comments?: Record<string, string | null>
      attributes?: Record<string, unknown>
    }>
  }>
}

export function spnNamesFromDatabases(databases: Iterable<SpnSignalSource>): Map<number, string> {
  const names = new Map<number, string>()
  for (const database of databases) {
    for (const message of database.messages ?? []) {
      for (const signal of message.signals ?? []) {
        const spn = readSpnAttribute(signal.attributes)
        if (spn == null) continue
        const comment =
          (typeof signal.comment === 'string' ? signal.comment : '') ||
          Object.values(signal.comments ?? {}).find((item) => item && item.trim()) ||
          ''
        const text = comment.trim()
        if (text) names.set(spn, text)
        else if (signal.name && !names.has(spn)) names.set(spn, signal.name)
      }
    }
  }
  return names
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i++
        } else quoted = false
      } else current += char
    } else if (char === '"') quoted = true
    else if (char === ',' || char === ';' || char === '\t') {
      cells.push(current)
      current = ''
    } else current += char
  }
  cells.push(current)
  return cells
}

export function parseSpnCsv(text: string): Map<number, string> {
  const names = new Map<number, string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const cells = splitCsvLine(line)
    if (cells.length < 2) continue
    const spnText = cells[0].trim()
    if (!/^[0-9]+$/.test(spnText)) continue
    const spn = Number(spnText)
    const name = cells.slice(1).join(',').trim().replace(/^"|"$/g, '')
    if (spn > 0 && spn <= 0x7ffff && name) names.set(spn, name)
  }
  return names
}

export function toByteArray(data: unknown): Uint8Array | undefined {
  if (data instanceof Uint8Array) return new Uint8Array(data)
  if (Array.isArray(data) && data.every((item) => typeof item === 'number')) {
    return Uint8Array.from(data)
  }
  if (data && typeof data === 'object' && Array.isArray((data as { data?: unknown }).data)) {
    const nested = (data as { data: unknown[] }).data
    if (nested.every((item) => typeof item === 'number')) return Uint8Array.from(nested as number[])
  }
  return undefined
}

function parseHexBytes(hex: string): Uint8Array | undefined {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return undefined
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

function isCanIdToken(token: string): boolean {
  return /^(?:0x)?[0-9a-fA-F]{6,8}$/i.test(token)
}

const DIRECTION_TOKEN = /^(?:rx|tx|in|out)$/i

/** Classic CAN DLC 8 and the CAN FD lengths that drivers pad up to. */
const SINGLE_FRAME_DLC = new Set([8, 12, 16, 20, 24, 32, 48, 64])

function channelFromTokens(tokens: string[], frameIndex: number): string | undefined {
  let index = frameIndex - 1
  while (index >= 0 && DIRECTION_TOKEN.test(tokens[index])) index--
  const candidate = tokens[index]
  if (!candidate || candidate.includes('#') || isCanIdToken(candidate)) return undefined
  return candidate
}

function parseCanId(token: string): number | undefined {
  const hex = token.replace(/^0x/i, '')
  const id = parseInt(hex, 16)
  if (!Number.isInteger(id) || id < 0 || id > 0x1fffffff) return undefined
  return id
}

function frameFromParts(id: number, data: Uint8Array): CanFrameInput | undefined {
  if (!decodeJ1939Id(id) || data.length === 0) return undefined
  return { id, data, extended: true, source: 'manual' }
}

function parseHashedFrame(token: string): CanFrameInput | undefined {
  const parts = token.split('#')
  if (parts.length < 2 || !isCanIdToken(parts[0])) return undefined
  const id = parseCanId(parts[0])
  if (id == null) return undefined
  const fd = parts[1] === ''
  let hex = parts.slice(fd ? 2 : 1).join('')
  if (fd && hex.length % 2 === 1) hex = hex.slice(1)
  const data = parseHexBytes(hex)
  if (id == null || !data) return undefined
  return frameFromParts(id, data)
}

function parseSpacedFrame(tokens: string[]): CanFrameInput | undefined {
  const idIndex = tokens.findIndex((token) => isCanIdToken(token))
  if (idIndex < 0) return undefined
  const id = parseCanId(tokens[idIndex])
  const rest = tokens.slice(idIndex + 1)
  if (id == null || rest.length === 0) return undefined
  if (rest.length === 1 && rest[0].length > 2) {
    const data = parseHexBytes(rest[0])
    return data ? frameFromParts(id, data) : undefined
  }
  if (!rest.every((token) => /^[0-9a-fA-F]{1,2}$/.test(token))) return undefined
  return frameFromParts(id, Uint8Array.from(rest.map((token) => parseInt(token, 16))))
}

export function parseCanFrameLines(text: string): ParsedFrameLine {
  const frames: CanFrameInput[] = []
  const errors: string[] = []
  const lines = text.split(/\r?\n/)
  lines.forEach((raw, index) => {
    const trimmed = raw.trim()
    const timeMatch = trimmed.match(/^\(([\d.]+)\)/)
    const ts =
      timeMatch && Number.isFinite(Number(timeMatch[1]))
        ? Math.round(Number(timeMatch[1]) * 1_000_000)
        : undefined
    const withoutTime = trimmed.replace(/^\([^)]*\)\s*/, '')
    if (!withoutTime || withoutTime.startsWith('#') || withoutTime.startsWith('//')) return
    const tokens = withoutTime.split(/[\s,]+/).filter((token) => token.length > 0)
    const hashIndex = tokens.findIndex((token) => token.includes('#'))
    const frame = hashIndex >= 0 ? parseHashedFrame(tokens[hashIndex]) : parseSpacedFrame(tokens)
    if (frame) {
      if (ts != null) frame.ts = ts
      const frameIndex =
        hashIndex >= 0 ? hashIndex : tokens.findIndex((token) => isCanIdToken(token))
      const channel = channelFromTokens(tokens, frameIndex)
      if (channel) frame.channel = channel
      frames.push(frame)
    } else errors.push(`Line ${index + 1}: ${raw.trim()}`)
  })
  return { frames, errors }
}

function pgnFromTransport(data: Uint8Array): number | undefined {
  if (data.length < 8) return undefined
  return data[5] | (data[6] << 8) | ((data[7] & 0x3) << 16)
}

/** J1939-21 T3: drop a transfer that has been silent for longer than this. */
const TP_SESSION_TIMEOUT_US = 1_250_000

interface TpSession {
  sa: number
  da: number
  targetPgn: number
  totalSize: number
  totalPackets: number
  packets: Map<number, Uint8Array>
  channel: string
  device: string
  priority: number
  canId: number
  ts?: number
  dir?: string
}

function transportKey(channel: string, sa: number, da: number): string {
  return `${channel}\0${sa}\0${da}`
}

function sameBytes(left: ParsedDtc[], right: ParsedDtc[]): boolean {
  if (left.length !== right.length) return false
  return left.every((dtc, index) =>
    dtc.bytes.every((byte, byteIndex) => byte === right[index].bytes[byteIndex])
  )
}

function sameLamps(left: LampStatus, right: LampStatus): boolean {
  return LAMP_FIELDS.every(([key]) => {
    return left[key].status === right[key].status && left[key].flash === right[key].flash
  })
}

function timeLabelFor(ts: number | undefined): string {
  if (ts == null) return new Date().toLocaleTimeString()
  return `${(ts / 1_000_000).toFixed(6)} s`
}

export class J1939DiagnosticMonitor {
  // A pasted capture may use the same interface names as a running project.
  // Keep its clock, TP sessions and fault history independent of the live bus.
  private readonly live = new DiagnosticStream('live')
  private readonly manual = new DiagnosticStream('manual')

  clear(): void {
    this.live.clear()
    this.manual.clear()
  }

  snapshots(): DmSnapshot[] {
    return [...this.live.snapshots(), ...this.manual.snapshots()]
  }

  push(frame: CanFrameInput) {
    return frame.source === 'manual' ? this.manual.push(frame) : this.live.push(frame)
  }
}

class DiagnosticStream {
  constructor(private readonly source: 'live' | 'manual') {}

  private sessions = new Map<string, TpSession>()
  private latest = new Map<string, DmSnapshot>()

  clear(): void {
    this.sessions.clear()
    this.latest.clear()
  }

  snapshots() {
    return this.latest.values()
  }

  push(frame: CanFrameInput): { previous?: DmSnapshot; next: DmSnapshot } | undefined {
    if (frame.remote || frame.extended === false) return undefined
    const decoded = decodeJ1939Id(frame.id)
    if (!decoded || frame.data.length === 0) return undefined
    this.expireSessions(frame.channel ?? '', frame.ts)
    const kind = dmKindFromPgn(decoded.pgn)
    if (kind) return this.commitDirect(frame, decoded, kind)
    if (decoded.pgn === J1939_PGN_TP_CM) return this.onTransportControl(frame, decoded)
    if (decoded.pgn === J1939_PGN_TP_DT) return this.onTransportData(frame, decoded)
    return undefined
  }

  private commitDirect(
    frame: CanFrameInput,
    decoded: J1939Id,
    kind: DmKind
  ): { previous?: DmSnapshot; next: DmSnapshot } | undefined {
    const parsed = parseDmPayload(frame.data, true)
    if (!parsed) return undefined
    return this.commit(this.makeSnapshot(frame, decoded, kind, parsed.lamps, parsed.dtcs))
  }

  private onTransportControl(
    frame: CanFrameInput,
    decoded: J1939Id
  ): { previous?: DmSnapshot; next: DmSnapshot } | undefined {
    const control = frame.data[0]
    const da = decoded.da ?? 0xff
    const key = transportKey(frame.channel ?? '', decoded.sa, da)
    if (control === TP_ABORT) {
      // A short frame is not a connection abort. One byte of 0xFF must not
      // cancel the transfer the way a one-byte BAM must not.
      if (frame.data.length < 8) return undefined
      const announced = pgnFromTransport(frame.data)
      if (announced == null) return undefined
      const channel = frame.channel ?? ''
      for (const [sessionKey, session] of this.sessions) {
        if (session.channel !== channel || session.targetPgn !== announced) continue
        const originatorAbort = session.sa === decoded.sa && session.da === da
        // The receiver sends the abort back toward the originator.
        const receiverAbort = session.sa === da && session.da === decoded.sa
        if (originatorAbort || receiverAbort) this.sessions.delete(sessionKey)
      }
      return undefined
    }
    // A short or unknown control byte is not a new announcement.
    if (frame.data.length < 8 || (control !== TP_BAM && control !== TP_RTS)) return undefined
    // A complete BAM or RTS, even for an unrelated PGN, ends the previous transfer.
    this.sessions.delete(key)
    const totalSize = frame.data[1] | (frame.data[2] << 8)
    const totalPackets = frame.data[3]
    const targetPgn = pgnFromTransport(frame.data)
    const kind = targetPgn == null ? undefined : dmKindFromPgn(targetPgn)
    if (
      !kind ||
      totalSize < 2 ||
      totalSize > TP_MAX_SIZE ||
      totalPackets < 1 ||
      totalPackets > TP_MAX_PACKETS ||
      totalPackets !== Math.ceil(totalSize / 7)
    ) {
      return undefined
    }
    this.sessions.set(key, {
      sa: decoded.sa,
      da,
      targetPgn: targetPgn as number,
      totalSize,
      totalPackets,
      packets: new Map(),
      channel: frame.channel ?? '',
      device: frame.device ?? '',
      priority: decoded.priority,
      canId: frame.id,
      ts: frame.ts,
      dir: frame.dir
    })
    return undefined
  }

  private onTransportData(
    frame: CanFrameInput,
    decoded: J1939Id
  ): { previous?: DmSnapshot; next: DmSnapshot } | undefined {
    if (frame.data.length < 2) return undefined
    const session = this.sessions.get(
      transportKey(frame.channel ?? '', decoded.sa, decoded.da ?? 0xff)
    )
    if (!session) return undefined
    const sequence = frame.data[0]
    if (sequence < 1 || sequence > session.totalPackets) return undefined
    const payloadBytes = frame.data.subarray(1)
    const isLast = sequence === session.totalPackets
    const at = (sequence - 1) * 7
    if (at >= session.totalSize) return undefined
    const needed = Math.min(7, session.totalSize - at)
    // Every packet except the last one carries exactly seven payload bytes.
    if ((!isLast && payloadBytes.length !== 7) || payloadBytes.length < needed) return undefined
    if (session.packets.has(sequence)) {
      if (frame.ts != null) session.ts = frame.ts
      return undefined
    }
    session.packets.set(sequence, payloadBytes.subarray(0, needed))
    if (frame.ts != null) session.ts = frame.ts
    if (session.packets.size < session.totalPackets) return undefined
    const payload = new Uint8Array(session.totalSize)
    for (let index = 1; index <= session.totalPackets; index++) {
      const part = session.packets.get(index)
      const offset = (index - 1) * 7
      if (!part || offset >= session.totalSize) return undefined
      const take = Math.min(7, session.totalSize - offset)
      if (part.length < take) return undefined
      payload.set(part.subarray(0, take), offset)
    }
    const parsed = parseDmPayload(payload)
    this.sessions.delete(transportKey(session.channel, session.sa, session.da))
    if (!parsed) return undefined
    const kind = dmKindFromPgn(session.targetPgn) as DmKind
    return this.commit({
      key: '',
      kind,
      pgn: session.targetPgn,
      sa: session.sa,
      priority: session.priority,
      canId: session.canId,
      channel: session.channel,
      device: session.device,
      dir: session.dir,
      ts: session.ts,
      timeLabel: timeLabelFor(session.ts),
      lamps: parsed.lamps,
      dtcs: parsed.dtcs
    })
  }

  private makeSnapshot(
    frame: CanFrameInput,
    decoded: J1939Id,
    kind: DmKind,
    lamps: LampStatus,
    dtcs: ParsedDtc[]
  ): DmSnapshot {
    return {
      key: '',
      kind,
      pgn: decoded.pgn,
      sa: decoded.sa,
      priority: decoded.priority,
      canId: frame.id,
      channel: frame.channel ?? '',
      device: frame.device ?? '',
      dir: frame.dir,
      ts: frame.ts,
      timeLabel: timeLabelFor(frame.ts),
      lamps,
      dtcs
    }
  }

  private expireSessions(channel: string, ts: number | undefined) {
    if (ts == null) return
    for (const [key, session] of this.sessions) {
      if (session.channel !== channel) continue
      // J1939-21 T3 is 1250 ms measured from the previous packet. A packet that
      // arrives at that age is already late.
      if (session.ts != null && ts - session.ts >= TP_SESSION_TIMEOUT_US) this.sessions.delete(key)
    }
  }

  private commit(snapshot: DmSnapshot): { previous?: DmSnapshot; next: DmSnapshot } {
    snapshot.key = `${this.source}\0${snapshot.channel}\0${snapshot.sa}\0${snapshot.kind}`
    const previous = this.latest.get(snapshot.key)
    this.latest.set(snapshot.key, snapshot)
    return { previous, next: snapshot }
  }
}

export function diffDmSnapshot(
  previous: DmSnapshot | undefined,
  next: DmSnapshot,
  legacy: SpnLegacyVersion
): DmChange[] {
  if (previous && sameBytes(previous.dtcs, next.dtcs) && sameLamps(previous.lamps, next.lamps)) {
    return []
  }
  const changes: DmChange[] = []
  const used = new Set<number>()
  const previousDtcs = previous?.dtcs ?? []
  for (const dtc of next.dtcs) {
    const selected = selectSpn(dtc, legacy)
    const match = previousDtcs.findIndex((item, index) => {
      if (used.has(index)) return false
      return selectSpn(item, legacy).spn === selected.spn && item.fmi === dtc.fmi
    })
    if (match < 0) {
      changes.push({
        action: 'active',
        kind: next.kind,
        sa: next.sa,
        spn: selected.spn,
        fmi: dtc.fmi,
        oc: dtc.oc
      })
    } else {
      used.add(match)
      if (previousDtcs[match].oc !== dtc.oc) {
        changes.push({
          action: 'updated',
          kind: next.kind,
          sa: next.sa,
          spn: selected.spn,
          fmi: dtc.fmi,
          oc: dtc.oc,
          previousOc: previousDtcs[match].oc
        })
      }
    }
  }
  previousDtcs.forEach((dtc, index) => {
    if (used.has(index)) return
    const selected = selectSpn(dtc, legacy)
    changes.push({
      action: 'cleared',
      kind: next.kind,
      sa: next.sa,
      spn: selected.spn,
      fmi: dtc.fmi,
      oc: dtc.oc
    })
  })
  if (previous && !sameLamps(previous.lamps, next.lamps)) {
    changes.push({ action: 'lamps', kind: next.kind, sa: next.sa })
  }
  if (!previous && next.dtcs.length === 0) return []
  return changes
}

export interface FaultRowOptions {
  legacy: SpnLegacyVersion
  spnNames?: Map<number, string>
  faultsOnly?: boolean
  kinds?: DmKind[]
  channel?: string
  query?: string
}

export function faultRowsFromSnapshots(
  snapshots: Iterable<DmSnapshot>,
  options: FaultRowOptions
): FaultRow[] {
  const rows: FaultRow[] = []
  const query = options.query?.trim().toLowerCase() ?? ''
  for (const snapshot of snapshots) {
    if (options.kinds && !options.kinds.includes(snapshot.kind)) continue
    if (options.channel && snapshot.channel !== options.channel) continue
    const built = snapshot.dtcs.length
      ? snapshot.dtcs.map((dtc, index) =>
          faultRow(snapshot, dtc, index, options.legacy, options.spnNames)
        )
      : [clearRow(snapshot)]
    for (const row of built) {
      if (options.faultsOnly && !row.hasFault) continue
      if (query && !rowSearchText(row).includes(query)) continue
      rows.push(row)
    }
  }
  return rows.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'DM1' ? -1 : 1
    if (left.sa !== right.sa) return left.sa - right.sa
    return (left.spn ?? -1) - (right.spn ?? -1)
  })
}

function faultRow(
  snapshot: DmSnapshot,
  dtc: ParsedDtc,
  index: number,
  legacy: SpnLegacyVersion,
  names?: Map<number, string>
): FaultRow {
  const selected = selectSpn(dtc, legacy)
  const alternatives =
    dtc.cm === 0
      ? ''
      : ([1, 2, 3] as const)
          .filter((version) => version !== selected.version)
          .map((version) => `v${version} ${dtc.spnByVersion[version]}`)
          .join(', ')
  const lamps = activeLampLabels(snapshot.lamps)
  return {
    id: `${snapshot.key}:${selected.spn}:${dtc.fmi}:${index}`,
    hasFault: true,
    time: snapshot.timeLabel,
    channel: snapshot.channel || '—',
    device: snapshot.device,
    sa: snapshot.sa,
    saText: formatSourceAddress(snapshot.sa),
    kind: snapshot.kind,
    pgn: snapshot.pgn,
    pgnText: `${toHex(snapshot.pgn, 4)} (${snapshot.pgn})`,
    spn: selected.spn,
    spnText: names?.get(selected.spn) ?? '',
    fmi: dtc.fmi,
    fmiText: fmiText(dtc.fmi),
    oc: dtc.oc,
    ocText: dtc.oc === 127 ? '127 (not available)' : String(dtc.oc),
    cm: dtc.cm,
    versionText: selected.version === 4 ? 'Version 4' : `Version ${selected.version}`,
    alternatives,
    lamps: snapshot.lamps,
    lampText: lamps.join(', ') || 'Lamps off',
    raw: bytesToHex(dtc.bytes),
    canId: formatCanId(snapshot.canId),
    priority: snapshot.priority,
    dir: snapshot.dir,
    detailLamps: lampDetailText(snapshot.lamps)
  }
}

function clearRow(snapshot: DmSnapshot): FaultRow {
  const lamps = activeLampLabels(snapshot.lamps)
  return {
    id: `${snapshot.key}:clear`,
    hasFault: false,
    time: snapshot.timeLabel,
    channel: snapshot.channel || '—',
    device: snapshot.device,
    sa: snapshot.sa,
    saText: formatSourceAddress(snapshot.sa),
    kind: snapshot.kind,
    pgn: snapshot.pgn,
    pgnText: `${toHex(snapshot.pgn, 4)} (${snapshot.pgn})`,
    spnText: '',
    fmiText: snapshot.kind === 'DM1' ? 'No active DTC' : 'No previous DTC',
    ocText: '',
    versionText: '',
    alternatives: '',
    lamps: snapshot.lamps,
    lampText: lamps.join(', ') || 'Lamps off',
    raw: '',
    canId: formatCanId(snapshot.canId),
    priority: snapshot.priority,
    dir: snapshot.dir,
    detailLamps: lampDetailText(snapshot.lamps)
  }
}

function rowSearchText(row: FaultRow): string {
  return [
    row.time,
    row.channel,
    row.device,
    row.saText,
    row.kind,
    row.pgnText,
    row.spn,
    row.spnText,
    row.fmi,
    row.fmiText,
    row.ocText,
    row.lampText,
    row.raw,
    row.canId
  ]
    .filter((item) => item != null)
    .join(' ')
    .toLowerCase()
}

export function faultRowsToCsv(rows: FaultRow[]): string {
  const header = [
    'Time',
    'Channel',
    'Device',
    'Source address',
    'DM',
    'PGN',
    'SPN',
    'SPN name',
    'FMI',
    'Failure',
    'Occurrence',
    'Conversion',
    'Lamps',
    'Raw DTC',
    'CAN ID'
  ]
  const lines = rows.map((row) =>
    [
      row.time,
      row.channel,
      row.device,
      row.saText,
      row.kind,
      row.pgnText,
      row.spn ?? '',
      row.spnText,
      row.fmi ?? '',
      row.fmiText,
      row.ocText,
      row.versionText,
      row.lampText,
      row.raw,
      row.canId
    ]
      .map(csvCell)
      .join(',')
  )
  return [header.join(','), ...lines].join('\n')
}

function csvCell(value: string | number): string {
  const text = String(value)
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

export function canFrameFromLog(value: unknown): CanFrameInput | undefined {
  if (!value || typeof value !== 'object') return undefined
  const entry = value as {
    label?: unknown
    instance?: unknown
    message?: { data?: Record<string, unknown> }
  }
  const data = entry.message?.data
  if (!data || typeof data.id !== 'number') return undefined
  const msgType = data.msgType as { idType?: string; remote?: boolean } | undefined
  if (msgType?.remote) return undefined
  if (msgType?.idType === 'STANDARD') return undefined
  const bytes = toByteArray(data.data)
  if (!bytes || !decodeJ1939Id(data.id)) return undefined
  return {
    id: data.id,
    data: bytes,
    extended: true,
    ts: typeof data.ts === 'number' ? data.ts : undefined,
    channel: typeof entry.instance === 'string' ? entry.instance : '',
    device: typeof entry.label === 'string' ? entry.label : '',
    dir: data.dir === 'IN' || data.dir === 'OUT' ? data.dir : undefined
  }
}
