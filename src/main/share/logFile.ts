import dayjs from 'dayjs'
import type { LogItem } from '../../preload/data'
import type { UdsDevice } from './uds'

export const CAN_LOG_METHODS = ['canBase', 'canError']
export const LIN_LOG_METHODS = ['linBase', 'linError', 'linEvent']

/** Match explicit project selections without requiring open hardware or changing the project. */
export function resolveLogSelection(
  log: Pick<LogItem, 'format' | 'channel' | 'method'>,
  devices: Record<string, UdsDevice>
) {
  const selected = Array.isArray(log.method) ? log.method : []
  const can = selected.some((m) => CAN_LOG_METHODS.includes(m))
  const lin = log.format === 'asc' && selected.some((m) => LIN_LOG_METHODS.includes(m))
  const channels: string[] = []
  const ignoredDevices: string[] = []
  let hasCan = false
  let hasLin = false
  for (const id of Array.isArray(log.channel) ? log.channel : []) {
    const device = devices[id]
    if (can && device?.type === 'can' && device.canDevice) {
      channels.push(id)
      hasCan = true
    } else if (lin && device?.type === 'lin' && device.linDevice) {
      channels.push(id)
      hasLin = true
    } else {
      ignoredDevices.push(device?.canDevice?.name || device?.linDevice?.name || id)
    }
  }
  const methods = selected.filter(
    (m) => (hasCan && CAN_LOG_METHODS.includes(m)) || (hasLin && LIN_LOG_METHODS.includes(m))
  )
  const ignoredMethods = selected.filter((m) => !methods.includes(m))
  return { channels, methods, ignoredDevices, ignoredMethods, hasRecordType: can || lin }
}

export const LOG_FILE_FIELD_CODES = {
  localTime: '{LocalTime}',
  loggerName: '{LoggerName}',
  projectName: '{ProjectName}'
} as const

export interface LogFileNameContext {
  loggerName: string
  projectName: string
}

const INVALID_FILE_NAME_CHARACTERS = /[<>:"/\\|?*]/g

export function isValidLogFileNameRule(rule: string): boolean {
  return rule.trim().length > 0 && !/[<>:"/\\|?*]/.test(rule)
}

function sanitizeFileName(value: string): string {
  return value.replace(INVALID_FILE_NAME_CHARACTERS, '_').trim()
}

export function resolveLogFileName(
  rule: string,
  context: LogFileNameContext,
  now: Date = new Date()
): string {
  const normalizedRule = rule.trim() || LOG_FILE_FIELD_CODES.localTime
  const hasLocalTime = normalizedRule.includes(LOG_FILE_FIELD_CODES.localTime)
  const localTime = dayjs(now).format('YYYY-MM-DD_HH-mm-ss')

  let fileName = normalizedRule
    .replaceAll(LOG_FILE_FIELD_CODES.localTime, localTime)
    .replaceAll(LOG_FILE_FIELD_CODES.loggerName, context.loggerName)
    .replaceAll(LOG_FILE_FIELD_CODES.projectName, context.projectName)

  if (!hasLocalTime) {
    fileName += `_${dayjs(now).format('YYYYMMDDHHmmss')}`
  }

  return sanitizeFileName(fileName) || localTime
}
