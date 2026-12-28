import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { fetch, handle, log, store } = vi.hoisted(() => ({
  fetch: vi.fn<typeof globalThis.fetch>(),
  handle: vi.fn(),
  log: vi.fn(),
  store: new Map<string, string>()
}))
vi.mock('electron', () => ({
  ipcMain: { handle, on: vi.fn() },
  net: { fetch },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('electron-log/main', () => ({ default: { info: log, warn: log, error: log } }))
vi.mock('src/main/store', () => ({ store }))

vi.stubEnv('MAIN_VITE_CLIENT_ID', 'test-client')
vi.stubEnv('MAIN_VITE_CLIENT_SECRET', 'private-client-secret')
const { getCurrentAccessToken } = await import('src/main/ipc/casdoor')
vi.unstubAllEnvs()
const ipc = Object.fromEntries(handle.mock.calls)
const profile = {
  status: 'ok',
  data: { id: 'user', name: 'test', displayName: 'Test User', email: 'user@example.com' }
}
const server = 'https://door.whyengineer.com/api'

afterEach(async () => {
  await ipc['ipc-logout'](null)
  fetch.mockReset()
  log.mockClear()
})

describe('Casdoor sign-in over Electron networking', () => {
  it.each([
    ['ipc-get-user-info', 'access_token', { grant_type: 'authorization_code', code: 'test-code' }],
    [
      'ipc-auto-login',
      'refresh_token',
      { grant_type: 'refresh_token', refresh_token: 'old-refresh', scope: 'profile' }
    ]
  ] as const)('uses Chromium for the grant and profile in %s', async (channel, endpoint, grant) => {
    if (channel === 'ipc-auto-login') store.set('refresh_token', 'old-refresh')
    fetch
      .mockResolvedValueOnce(
        Response.json({ access_token: 'access', refresh_token: 'new-refresh' })
      )
      .mockResolvedValueOnce(
        Response.json({
          status: 'ok',
          data: {
            ...profile.data,
            accessToken: 'private-profile-access',
            refreshToken: 'private-profile-refresh'
          }
        })
      )

    await expect(ipc[channel](null, 'test-code')).resolves.toEqual(profile)
    const tokenRequest = new Request(...fetch.mock.calls[0])
    expect(tokenRequest.url).toBe(`${server}/login/oauth/${endpoint}`)
    expect(tokenRequest.method).toBe('POST')
    expect(tokenRequest.credentials).toBe('omit')
    expect(tokenRequest.redirect).toBe('error')
    expect(tokenRequest.headers.get('content-type')).toContain('application/json')
    expect(await tokenRequest.json()).toEqual({
      client_id: 'test-client',
      client_secret: 'private-client-secret',
      ...grant
    })
    const account = new Request(...fetch.mock.calls[1])
    expect(account.url).toBe(`${server}/get-account`)
    expect(account.method).toBe('GET')
    expect(account.credentials).toBe('omit')
    expect(account.redirect).toBe('error')
    expect(account.headers.get('authorization')).toBe('Bearer access')
    expect(getCurrentAccessToken()).toBe('access')
    expect(store.get('refresh_token')).toBe('new-refresh')
  })

  it.each([
    [
      'application/json',
      JSON.stringify({ error: 'invalid_grant', error_description: 'private-code' }),
      /invalid_grant/
    ],
    ['text/html', '<html>400 Bad Request: private-proxy-body</html>', /html/i]
  ] as const)(
    'reports HTTP errors without leaking %s payloads',
    async (contentType, body, kind) => {
      fetch.mockResolvedValueOnce(
        new Response(body, { status: 400, headers: { 'content-type': contentType } })
      )
      const error = await ipc['ipc-get-user-info'](null, 'private-code').catch((e: Error) => e)
      expect(error).toBeInstanceOf(Error)
      expect(error.message).toContain('400')
      expect(error.message).toMatch(kind)
      const logs = inspect(log.mock.calls, { depth: null })
      expect(logs).toContain('400')
      expect(logs).toMatch(kind)
      expect(inspect(error) + logs).not.toContain('private-')
      expect(getCurrentAccessToken()).toBeNull()
      expect(fetch).toHaveBeenCalledTimes(1)
    }
  )

  it.each([401, 200])('rejects an invalid profile even with HTTP %i', async (status) => {
    fetch
      .mockResolvedValueOnce(
        Response.json({ access_token: 'private-access', refresh_token: 'private-refresh' })
      )
      .mockResolvedValueOnce(
        Response.json({ status: 'error', msg: 'private-profile-error' }, { status })
      )
    const error = await ipc['ipc-get-user-info'](null, 'private-code').catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    if (status === 401) expect(error.message).toContain('401')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(inspect([error, log.mock.calls], { depth: null })).not.toContain('private-')
    expect(store.has('refresh_token')).toBe(false)
    expect(getCurrentAccessToken()).toBeNull()
  })

  it('keeps credentials out of auto-login errors', async () => {
    store.set('refresh_token', 'private-refresh')
    fetch.mockRejectedValueOnce(new Error('net::ERR_PROXY_CONNECTION_FAILED private-refresh'))
    await expect(ipc['ipc-auto-login'](null)).resolves.toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(inspect(log.mock.calls, { depth: null })).not.toContain('private-')
  })

  it('retries an authenticated request once through Chromium after refreshing', async () => {
    fetch
      .mockResolvedValueOnce(Response.json({ access_token: 'first', refresh_token: 'refresh' }))
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: 'second' }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
    await ipc['ipc-get-user-info'](null, 'test-code')
    const url = 'https://plugins.example.com/data'
    await expect(ipc['ipc-authenticated-request'](null, url)).resolves.toEqual({ ok: true })
    const requests = fetch.mock.calls.map((args) => new Request(...args))
    expect(requests.slice(2).map((request) => request.url)).toEqual([
      url,
      `${server}/login/oauth/refresh_token`,
      url
    ])
    expect(requests[2].headers.get('authorization')).toBe('Bearer first')
    expect(requests[4].headers.get('authorization')).toBe('Bearer second')
    expect(store.get('refresh_token')).toBe('refresh')
  })
})
