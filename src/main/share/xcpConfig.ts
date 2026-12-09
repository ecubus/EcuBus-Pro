/**
 * XCP connection stored in the project file and opened by name from a script.
 */

export type XcpTransportKind = 'can' | 'udp' | 'tcp'

export interface XcpDaqEvent {
  channel: number
  name: string
  timeCycle?: number
  timeUnit?: number
  priority?: number
  /** Filled from GET_DAQ_EVENT_INFO (`slave`) or parsed from A2L IF_DATA (`a2l`). */
  source: 'slave' | 'a2l'
}

export interface XcpConnectionConfig {
  id: string
  name: string
  transport: XcpTransportKind
  /** CAN device name. Required when {@link transport} is `can`. */
  device: string
  /** Command response timeout, milliseconds. */
  timeout: number
  canIdCmd: number
  canIdResp: number
  /** 29-bit identifiers when true, 11-bit otherwise. */
  extended: boolean
  canfd: boolean
  brs: boolean
  padding: boolean
  paddingValue: number
  /** Padded frame length in bytes. */
  dlc: number
  ip: string
  port: number
  /** Optional ASAM A2L file path (relative to the project directory or absolute). */
  a2lFile?: string
  /** Event channels read from the slave with GET_DAQ_EVENT_INFO or imported from A2L. */
  daqEvents: XcpDaqEvent[]
  /** Selected DAQ event channel. */
  daqEvent?: number
}

/** Inline address a script can pass instead of a saved connection name. */
export interface XcpCanInline {
  transport?: 'can'
  name?: string
  canIdCmd: number
  canIdResp: number
  extended?: boolean
  canfd?: boolean
  brs?: boolean
  padding?: boolean
  paddingValue?: number
  dlc?: number
  timeout?: number
  a2lFile?: string
}

export interface XcpEthInline {
  transport: 'udp' | 'tcp'
  name?: string
  ip: string
  port: number
  timeout?: number
  a2lFile?: string
}

export type XcpInlineAddr = XcpCanInline | XcpEthInline

const CANFD_VALID_DLCS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64])

/** Normalize saved DAQ events (from slave probe or A2L IF_DATA). */
export function slaveDaqEvents(events: unknown): XcpDaqEvent[] {
  if (!Array.isArray(events)) return []
  const out: XcpDaqEvent[] = []
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const item = event as {
      channel?: unknown
      name?: unknown
      source?: unknown
      timeCycle?: unknown
      timeUnit?: unknown
      priority?: unknown
    }
    if (typeof item.channel !== 'number' || !Number.isInteger(item.channel) || item.channel < 0) {
      continue
    }
    out.push({
      channel: item.channel,
      name: typeof item.name === 'string' && item.name ? item.name : `event ${item.channel}`,
      timeCycle: typeof item.timeCycle === 'number' ? item.timeCycle : undefined,
      timeUnit: typeof item.timeUnit === 'number' ? item.timeUnit : undefined,
      priority: typeof item.priority === 'number' ? item.priority : undefined,
      source: item.source === 'a2l' ? 'a2l' : 'slave'
    })
  }
  return out
}

function normalizeA2lFile(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

export function defaultXcpConnection(
  partial: Partial<XcpConnectionConfig> & { id: string; name: string }
): XcpConnectionConfig {
  const a2lFile = normalizeA2lFile(partial.a2lFile)
  return {
    id: partial.id,
    name: partial.name,
    transport: partial.transport ?? 'can',
    device: partial.device ?? '',
    timeout: partial.timeout ?? 1000,
    canIdCmd: partial.canIdCmd ?? 0x7e0,
    canIdResp: partial.canIdResp ?? 0x7e1,
    extended: partial.extended ?? false,
    canfd: partial.canfd ?? false,
    brs: partial.brs ?? false,
    padding: partial.padding ?? false,
    paddingValue: partial.paddingValue ?? 0,
    dlc: partial.dlc ?? 8,
    ip: partial.ip ?? '127.0.0.1',
    port: partial.port ?? 5555,
    ...(a2lFile ? { a2lFile } : {}),
    daqEvents: slaveDaqEvents(partial.daqEvents),
    daqEvent:
      partial.daqEvent != null && Number.isInteger(partial.daqEvent) && partial.daqEvent >= 0
        ? partial.daqEvent
        : undefined
  }
}

/**
 * Rebuild saved connections so older project files load cleanly, preserving
 * supported fields (including `a2lFile`) while dropping legacy unsupported ones.
 */
export function normalizeXcpProject(xcp: unknown): Record<string, XcpConnectionConfig> {
  if (!xcp || typeof xcp !== 'object' || Array.isArray(xcp)) return {}
  const out: Record<string, XcpConnectionConfig> = {}
  for (const [key, raw] of Object.entries(xcp as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const item = raw as Partial<XcpConnectionConfig> & { id?: string; name?: string }
    const id = typeof item.id === 'string' && item.id ? item.id : key
    const name = typeof item.name === 'string' && item.name ? item.name : id
    out[key] = defaultXcpConnection({ ...item, id, name })
  }
  return out
}

function isValidIpv4(value: string): boolean {
  const parts = value.split('.')
  if (parts.length !== 4) return false
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false
    const num = Number(part)
    if (num < 0 || num > 255) return false
  }
  return true
}

function isValidIpv6(value: string): boolean {
  if (value.includes(':::')) return false
  if (!/[0-9a-fA-F]/.test(value)) return false
  const halves = value.split('::')
  if (halves.length > 2) return false
  const hasCompression = halves.length === 2

  const parseGroups = (segment: string, allowIpv4Tail: boolean): number | null => {
    if (!segment) return 0
    const parts = segment.split(':')
    let count = 0
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      if (!p) return null
      if (allowIpv4Tail && i === parts.length - 1 && p.includes('.')) {
        if (!isValidIpv4(p)) return null
        count += 2
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(p)) return null
        count += 1
      }
    }
    return count
  }

  const left = parseGroups(halves[0], !hasCompression)
  if (left === null) return false
  if (!hasCompression) return left === 8
  const right = parseGroups(halves[1], true)
  if (right === null) return false
  return left + right <= 7
}

function isIpv4OrHost(value: string): boolean {
  if (typeof value !== 'string' || !value || value.length > 253) return false
  if (value.includes(':')) {
    return isValidIpv6(value)
  }
  const labels = value.split('.')
  if (labels.some((label) => !label)) return false
  if (labels.every((label) => /^\d+$/.test(label))) {
    return isValidIpv4(value)
  }
  return labels.every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))
}

/** Return human-readable problems. An empty list means the config can be opened. */
export function validateXcpConnection(
  raw: XcpConnectionConfig,
  opts?: { allowEmptyDevice?: boolean }
): string[] {
  const errors: string[] = []
  const cfg = raw
  if (!cfg.name || !cfg.name.trim()) errors.push('name is required')
  if (!Number.isInteger(cfg.timeout) || cfg.timeout < 1 || cfg.timeout > 600000) {
    errors.push('timeout must be an integer from 1 to 600000 ms')
  }
  if (cfg.transport === 'can') {
    if (!opts?.allowEmptyDevice && (!cfg.device || !cfg.device.trim())) {
      errors.push('CAN device is required')
    }
    const maxId = cfg.extended ? 0x1fffffff : 0x7ff
    for (const [label, id] of [
      ['canIdCmd', cfg.canIdCmd],
      ['canIdResp', cfg.canIdResp]
    ] as const) {
      if (!Number.isInteger(id) || id < 0 || id > maxId) {
        errors.push(`${label} must be an integer from 0 to 0x${maxId.toString(16)}`)
      }
    }
    if (cfg.canIdCmd === cfg.canIdResp) errors.push('canIdCmd and canIdResp must differ')
    if (!Number.isInteger(cfg.paddingValue) || cfg.paddingValue < 0 || cfg.paddingValue > 255) {
      errors.push('paddingValue must be a byte')
    }
    if (cfg.canfd) {
      if (!Number.isInteger(cfg.dlc) || !CANFD_VALID_DLCS.has(cfg.dlc)) {
        errors.push('dlc must be a valid CAN-FD frame length (1-8, 12, 16, 20, 24, 32, 48, or 64)')
      }
    } else {
      if (!Number.isInteger(cfg.dlc) || cfg.dlc < 1 || cfg.dlc > 8) {
        errors.push('dlc must be a frame length from 1 to 8')
      }
    }
    if (cfg.brs && !cfg.canfd) errors.push('brs requires canfd')
  } else if (cfg.transport === 'udp' || cfg.transport === 'tcp') {
    if (!isIpv4OrHost(cfg.ip)) errors.push('IP address is required')
    if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) {
      errors.push('port must be an integer from 1 to 65535')
    }
  } else {
    errors.push('transport must be can, udp, or tcp')
  }
  if (
    cfg.daqEvent != null &&
    (!Number.isInteger(cfg.daqEvent) || cfg.daqEvent < 0 || cfg.daqEvent > 0xffff)
  ) {
    errors.push('DAQ event channel must be an integer from 0 to 65535')
  }
  return errors
}

/** Whether a worker currently holds this saved connection open. */
export interface XcpConnectionStatus {
  id: string
  name: string
  open: boolean
}

export interface XcpLinkDevice {
  type: string
  canDevice?: { name?: string }
  ethDevice?: { name?: string }
}

/** Hardware node this connection is drawn against in the Network view. */
export function xcpLinkedDeviceId(
  cfg: Pick<XcpConnectionConfig, 'transport' | 'device'>,
  devices: Record<string, XcpLinkDevice> | undefined
): string | undefined {
  const name = cfg.device?.trim()
  if (!name || !devices) return undefined
  for (const [id, device] of Object.entries(devices)) {
    if (cfg.transport === 'can' && device.type === 'can' && device.canDevice?.name === name) {
      return id
    }
    if (cfg.transport !== 'can' && device.type === 'eth' && device.ethDevice?.name === name) {
      return id
    }
  }
  return undefined
}

/**
 * Turn a script argument into a connection config.
 * A string is a connection name saved by the GUI. An object is an inline address.
 */
export function resolveXcpConnection(
  input: string | XcpInlineAddr,
  configs: Record<string, XcpConnectionConfig> | undefined,
  device?: string
): XcpConnectionConfig {
  if (input == null) {
    throw new Error('XCP connection input is required')
  }
  if (typeof input === 'string') {
    const found = Object.values(configs ?? {}).find((item) => item.name === input)
    if (!found) throw new Error(`XCP connection '${input}' not found`)
    const cfg = defaultXcpConnection(found)
    if (device && cfg.transport === 'can') cfg.device = device
    const errors = validateXcpConnection(cfg)
    if (errors.length) throw new Error(errors.join('; '))
    return cfg
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('XCP connection input must be a connection name or address object')
  }
  const transport = input.transport ?? 'can'
  if (transport === 'udp' || transport === 'tcp') {
    const eth = input as XcpEthInline
    const cfg = defaultXcpConnection({
      id: 'inline',
      name: eth.name ?? 'inline',
      transport,
      ip: eth.ip ?? '',
      port: eth.port ?? 0,
      timeout: eth.timeout ?? 1000,
      a2lFile: eth.a2lFile
    })
    const errors = validateXcpConnection(cfg)
    if (errors.length) throw new Error(errors.join('; '))
    return cfg
  }
  if (transport === 'can') {
    const can = input as XcpCanInline
    const cfg = defaultXcpConnection({
      id: 'inline',
      name: can.name ?? 'inline',
      transport: 'can',
      device: device ?? '',
      timeout: can.timeout ?? 1000,
      canIdCmd: can.canIdCmd,
      canIdResp: can.canIdResp,
      extended: can.extended,
      canfd: can.canfd,
      brs: can.brs,
      padding: can.padding,
      paddingValue: can.paddingValue,
      dlc: can.dlc,
      a2lFile: can.a2lFile
    })
    const errors = validateXcpConnection(cfg, { allowEmptyDevice: true })
    if (errors.length) throw new Error(errors.join('; '))
    return cfg
  }
  throw new Error(`Unknown XCP transport: ${String(transport)}`)
}

export function mergeDaqEvents(base: XcpDaqEvent[], extra: XcpDaqEvent[]): XcpDaqEvent[] {
  const map = new Map<number, XcpDaqEvent>()
  for (const event of base) map.set(event.channel, event)
  for (const event of extra) {
    const prev = map.get(event.channel)
    map.set(
      event.channel,
      prev ? { ...prev, ...event, name: event.name || prev.name, source: event.source } : event
    )
  }
  return [...map.values()].sort((a, b) => a.channel - b.channel)
}
