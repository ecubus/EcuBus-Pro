import { canVendorLabel } from 'nodeCan/can'
import type { UdsDevice } from 'nodeCan/uds'
import type { Inter, LogItem, NodeItem, ReplayItem } from 'src/preload/data'
import type { XcpConnectionConfig } from 'nodeCan/xcpConfig'

export type CardInfo = {
  kind: 'device' | 'interactive' | 'node' | 'test' | 'log' | 'replay' | 'xcp'
  heading: string
  detail: string
  summary: string
  issue?: string
  disabled?: boolean
  locked?: boolean
}

function rate(value?: number) {
  if (!value) return ''
  if (value >= 1000000) return value / 1000000 + 'M'
  return value >= 1000 ? value / 1000 + 'k' : String(value)
}

function filename(path?: string) {
  return path?.split(/[\\/]/).pop() ?? ''
}

export function deviceInfo(device: UdsDevice): CardInfo {
  const info: CardInfo = {
    kind: 'device',
    heading: device.type.toUpperCase(),
    detail: '',
    summary: ''
  }
  switch (device.type) {
    case 'can': {
      const can = device.canDevice
      if (!can) break
      info.heading = can.canfd ? 'CAN FD' : 'CAN'
      info.detail = canVendorLabel(can.vendor)
      info.summary = [rate(can.bitrate?.freq), can.canfd && rate(can.bitratefd?.freq)]
        .filter(Boolean)
        .join(' / ')
      break
    }
    case 'lin': {
      const lin = device.linDevice
      if (!lin) break
      info.detail = lin.device?.label || lin.vendor
      info.summary = [lin.mode, rate(lin.baudRate)].filter(Boolean).join(' · ')
      break
    }
    case 'eth':
      info.heading = 'Ethernet'
      info.detail = device.ethDevice?.device?.label ?? ''
      info.summary = device.ethDevice?.device?.detail?.address ?? ''
      break
    case 'someip':
      info.heading = 'SOME/IP'
      info.detail = device.someipDevice?.device ?? ''
      break
    case 'serial':
      info.heading = 'Serial'
      info.detail = device.serialDevice?.device?.label ?? ''
      info.summary = rate(device.serialDevice?.baudRate)
      break
    case 'pwm':
      info.detail = device.pwmDevice?.device?.label ?? ''
      info.summary = device.pwmDevice?.freq ? rate(device.pwmDevice.freq) + 'Hz' : ''
  }
  return info
}

export function nodeInfo(node: NodeItem): CardInfo {
  return {
    kind: node.isTest ? 'test' : 'node',
    heading: node.isTest ? 'Test' : 'Node',
    detail: filename(node.script),
    summary: node.workNode ?? '',
    // Legacy projects can carry the script-only disabled flag on test nodes.
    disabled: !node.isTest && node.disabled
  }
}

export function interactiveInfo(item: Inter): CardInfo {
  return {
    kind: 'interactive',
    heading: 'Interactive',
    detail: item.type.toUpperCase(),
    summary: ''
  }
}

export function logInfo(log: LogItem): CardInfo {
  return {
    kind: 'log',
    heading: 'Logger',
    detail: filename(log.path),
    summary: log.format?.toUpperCase() ?? '',
    disabled: log.disabled
  }
}

export function replayInfo(replay: ReplayItem): CardInfo {
  return {
    kind: 'replay',
    heading: 'Replay',
    detail: filename(replay.filePath),
    summary: replay.format?.toUpperCase() ?? '',
    disabled: replay.disabled
  }
}

export function xcpInfo(cfg: XcpConnectionConfig): CardInfo {
  const can = cfg.transport === 'can'
  return {
    kind: 'xcp',
    heading: 'XCP',
    detail: can ? cfg.device : cfg.ip + ':' + cfg.port,
    summary: can && cfg.canfd ? 'CAN FD' : cfg.transport.toUpperCase()
  }
}
