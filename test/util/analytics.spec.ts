import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'events'

const storeMap = new Map<string, unknown>()
const sentRequests: Array<{
  options: Record<string, unknown>
  headers: Record<string, string>
  body: string
}> = []

vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.8.69',
    isPackaged: true,
    isReady: () => true,
    getLocale: () => 'zh-CN'
  },
  ipcMain: {
    on: vi.fn()
  },
  net: {
    request: vi.fn((options: Record<string, unknown>) => {
      const req = new EventEmitter() as EventEmitter & {
        setHeader: (k: string, v: string) => void
        write: (chunk: string) => void
        end: () => void
      }
      const headers: Record<string, string> = {}
      let body = ''
      req.setHeader = (k: string, v: string) => {
        headers[k] = v
      }
      req.write = (chunk: string) => {
        body += chunk
      }
      req.end = () => {
        sentRequests.push({ options, headers, body })
        const res = new EventEmitter() as EventEmitter & {
          statusCode: number
          statusMessage: string
        }
        res.statusCode = 200
        res.statusMessage = 'OK'
        queueMicrotask(() => {
          req.emit('response', res)
          res.emit('end')
        })
      }
      return req
    })
  }
}))

vi.mock('electron-log', () => ({
  default: {
    warn: vi.fn(),
    error: vi.fn()
  }
}))

vi.mock('../../src/main/store', () => ({
  store: {
    get: (key: string) => storeMap.get(key),
    set: (key: string, val: unknown) => storeMap.set(key, val)
  }
}))

import { initialize, trackEvent } from '../../src/main/analytics'

describe('PostHog analytics', () => {
  beforeEach(() => {
    sentRequests.length = 0
    storeMap.clear()
  })

  it('disables tracking when apiKey is missing or invalid', async () => {
    await initialize('')
    await trackEvent('app_open')
    expect(sentRequests).toHaveLength(0)

    await initialize('invalid-key-123')
    await trackEvent('app_open')
    expect(sentRequests).toHaveLength(0)
  })

  it('sends PostHog capture payload with persisted anonymous distinct_id', async () => {
    await initialize('phc_test_project_key', { host: 'https://eu.i.posthog.com/' })
    await trackEvent('app_open', { feature: 'uds' })

    expect(sentRequests).toHaveLength(1)
    const req = sentRequests[0]
    expect(req.options.method).toBe('POST')
    expect(req.options.url).toBe('https://eu.i.posthog.com/i/v0/e/')
    expect(req.headers['Content-Type']).toBe('application/json')

    const payload = JSON.parse(req.body)
    expect(payload.api_key).toBe('phc_test_project_key')
    expect(payload.event).toBe('app_open')
    expect(payload.distinct_id).toBeTruthy()
    expect(storeMap.get('analytics.distinctId')).toBe(payload.distinct_id)
    expect(payload.properties.$app_version).toBe('0.8.69')
    expect(payload.properties.$locale).toBe('zh-CN')
    expect(payload.properties.$process_person_profile).toBe(false)
    expect(payload.properties.feature).toBe('uds')
  })
})
