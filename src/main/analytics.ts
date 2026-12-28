import { app, ipcMain, net } from 'electron'
import { exec } from 'child_process'
import { randomUUID } from 'crypto'
import { readFile } from 'fs'
import { release } from 'os'
import log from 'electron-log'
import { store } from './store'

export type PostHogOptions = {
  /** PostHog ingestion host, e.g. https://us.i.posthog.com, https://eu.i.posthog.com, or a custom reverse-proxy URL */
  host?: string
  /** Explicitly enable or disable analytics */
  enabled?: boolean
  /** Whether PostHog should create person profiles for anonymous events (default: false) */
  processPersonProfile?: boolean
}

export type AnalyticsProps = Record<string, string | number | boolean>

const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com'
const LIB_NAME = 'ecubus-analytics'
const LIB_VERSION = '2.0.0'
const DISTINCT_ID_STORE_KEY = 'analytics.distinctId'

type EnvironmentInfo = {
  appVersion: string
  isDebug: boolean
  locale: string
  osName: string
  osVersion: string
  engineName: string
  engineVersion: string
}

const _sessionId = randomUUID()
let _distinctId = ''
let _apiKey = ''
let _captureUrl = ''
let _processPersonProfile = false
let _env: EnvironmentInfo | undefined
let _initPromise: Promise<void> | undefined
let _ipcRegistered = false

function getOrCreateDistinctId(): string {
  try {
    const existing = store.get(DISTINCT_ID_STORE_KEY)
    if (typeof existing === 'string' && existing.trim().length > 0) {
      return existing.trim()
    }
    const created = randomUUID()
    store.set(DISTINCT_ID_STORE_KEY, created)
    return created
  } catch {
    return randomUUID()
  }
}

function getSafeLocale(): string {
  try {
    return app.isReady() ? app.getLocale() : ''
  } catch {
    return ''
  }
}

async function getOsVersion(): Promise<[string, string]> {
  switch (process.platform) {
    case 'win32':
      return ['Windows', release()]
    case 'darwin':
      try {
        const v = await new Promise<string>((resolve, reject) => {
          exec('/usr/bin/sw_vers -productVersion', (err, stdout) => {
            if (err) reject(err)
            else resolve(stdout.trim())
          })
        })
        return ['macOS', v]
      } catch {
        return ['macOS', '']
      }
    default: {
      try {
        const text = await new Promise<string>((resolve, reject) => {
          readFile('/etc/os-release', 'utf8', (err, data) => {
            if (err) reject(err)
            else resolve(data)
          })
        })
        const lines = text.split('\n')
        const map: Record<string, string> = {}
        for (const line of lines) {
          const [k, ...rest] = line.split('=')
          if (k && rest.length) {
            map[k] = rest.join('=').replace(/"/g, '')
          }
        }
        const name = map.NAME ?? 'Linux'
        const ver = map.VERSION_ID ?? ''
        return [name, ver]
      } catch {
        return ['Linux', '']
      }
    }
  }
}

async function getEnvironmentInfo(): Promise<EnvironmentInfo> {
  const [osName, osVersion] = await getOsVersion()
  return {
    appVersion: app.getVersion(),
    isDebug: !app.isPackaged,
    locale: getSafeLocale(),
    osName,
    osVersion,
    engineName: 'Chromium',
    engineVersion: process.versions.chrome ?? ''
  }
}

function normalizeHost(host?: string): string | undefined {
  const raw = (host ?? DEFAULT_POSTHOG_HOST).trim().replace(/\/+$/, '')
  if (!raw || (!raw.startsWith('http://') && !raw.startsWith('https://'))) {
    return undefined
  }
  return raw
}

function registerEventHandler(): void {
  if (_ipcRegistered) return
  _ipcRegistered = true

  ipcMain.on(
    'analytics-track-event',
    (
      _event,
      payload: {
        eventName?: string
        name?: string
        props?: AnalyticsProps
        properties?: AnalyticsProps
      }
    ) => {
      const eventName = payload?.eventName ?? payload?.name
      if (!eventName) return
      const props = payload.props ?? payload.properties
      void trackEvent(eventName, props)
    }
  )
}

export async function initialize(apiKey: string, options?: PostHogOptions): Promise<void> {
  if (options?.enabled === false) {
    _apiKey = ''
    _captureUrl = ''
    _initPromise = undefined
    return
  }

  const trimmedKey = apiKey.trim()
  if (!trimmedKey || !trimmedKey.startsWith('phc_')) {
    log.warn('Analytics: PostHog API key is missing or invalid. Tracking will be disabled.')
    _apiKey = ''
    _captureUrl = ''
    _initPromise = undefined
    return
  }

  const host = normalizeHost(options?.host)
  if (!host) {
    log.warn(`Analytics: PostHog host "${options?.host}" is invalid. Tracking will be disabled.`)
    _apiKey = ''
    _captureUrl = ''
    _initPromise = undefined
    return
  }

  _apiKey = trimmedKey
  _captureUrl = `${host}/i/v0/e/`
  _processPersonProfile = options?.processPersonProfile ?? false
  _distinctId = getOrCreateDistinctId()
  registerEventHandler()

  _initPromise = getEnvironmentInfo().then((env) => {
    _env = env
  })
  await _initPromise
}

export async function trackEvent(eventName: string, props?: AnalyticsProps): Promise<void> {
  if (_initPromise) {
    await _initPromise
  }

  if (!_apiKey || !_captureUrl || !_env) {
    return
  }

  if (!_env.locale) {
    _env.locale = getSafeLocale()
  }

  const body = {
    api_key: _apiKey,
    event: eventName,
    distinct_id: _distinctId,
    timestamp: new Date().toISOString(),
    properties: {
      $lib: LIB_NAME,
      $lib_version: LIB_VERSION,
      $os: _env.osName,
      $os_version: _env.osVersion,
      $app_version: _env.appVersion,
      $locale: _env.locale,
      $session_id: _sessionId,
      $process_person_profile: _processPersonProfile,
      is_debug: _env.isDebug,
      arch: process.arch,
      platform: process.platform,
      engine_name: _env.engineName,
      engine_version: _env.engineVersion,
      ...props
    }
  }

  return new Promise((resolve) => {
    let settled = false
    const done = () => {
      if (!settled) {
        settled = true
        resolve()
      }
    }

    const onReject = (err: Error) => {
      log.error('Analytics: Failed to send event', err)
      done()
    }

    const req = net.request({
      method: 'POST',
      url: _captureUrl,
      credentials: 'omit'
    })

    req.setHeader('Content-Type', 'application/json')

    req.on('error', onReject)
    req.on('response', (res) => {
      if (res.statusCode && res.statusCode >= 300) {
        log.warn(
          `Analytics: Failed to send event "${eventName}": ${res.statusCode} ${res.statusMessage}`
        )
      }
      res.on('data', () => {
        // Drain response body so the connection closes cleanly
      })
      res.on('end', done)
      res.on('error', onReject)
    })

    req.write(JSON.stringify(body))
    req.end()
  })
}
