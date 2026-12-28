import { ipcMain, app, net, safeStorage } from 'electron'
import axios from 'axios'
import { store } from '../store'
import log from 'electron-log/main'
import url from 'url'
import path from 'path'
import {
  PROTOCOL_REGEXP,
  PROTOCOL_SCHEME,
  extractAuthState,
  forwardProtocolUrl
} from '../multiInstance'

const protocol = PROTOCOL_SCHEME
const ProtocolRegExp = PROTOCOL_REGEXP

const AUTH_STATE_TTL_MS = 5 * 60 * 1000
const pendingAuthStates = new Map<string, number>()

function pruneExpiredAuthStates(now = Date.now()) {
  for (const [state, expiresAt] of pendingAuthStates.entries()) {
    if (expiresAt <= now) {
      pendingAuthStates.delete(state)
    }
  }
}

export function registerPendingAuthState(state: string) {
  if (!state) return
  pruneExpiredAuthStates()
  pendingAuthStates.set(state, Date.now() + AUTH_STATE_TTL_MS)
}

export function hasPendingAuthState(state?: string): boolean {
  if (!state) return false
  pruneExpiredAuthStates()
  return pendingAuthStates.has(state)
}

export function consumePendingAuthState(state?: string): boolean {
  if (!state) return false
  pruneExpiredAuthStates()
  return pendingAuthStates.delete(state)
}

ipcMain.on('ipc-casdoor-login-start', (_event, state: string) => {
  if (typeof state === 'string' && state) {
    registerPendingAuthState(state)
  }
})

// Casdoor integration config
const serverUrl = 'https://door.whyengineer.com'
const endpoints = {
  access_token: '/api/login/oauth/access_token',
  refresh_token: '/api/login/oauth/refresh_token',
  profile: '/api/get-account'
}

// Load OAuth credentials from environment variables (set during build)
const clientId = (import.meta.env as any).MAIN_VITE_CLIENT_ID || ''
const clientSecret = (import.meta.env as any).MAIN_VITE_CLIENT_SECRET || ''

export interface User {
  id: string
  name: string
  displayName: string
  email: string
  avatar?: string
}

interface TokenResponse {
  access_token: string
  refresh_token?: string
  expires_in?: number
}

// Casdoor may echo credentials in error_description or msg. Only expose known error codes.
const oauthErrors = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'invalid_token',
  'access_denied',
  'server_error',
  'temporarily_unavailable'
])

async function requestCasdoor<T>(operation: keyof typeof endpoints, init: RequestInit): Promise<T> {
  // Use Chromium's system proxy support for the entire sign-in flow, including HTTPS tunnels.
  const signal = AbortSignal.timeout(30_000)
  let response: Response
  try {
    response = await net.fetch(serverUrl + endpoints[operation], {
      ...init,
      signal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store'
    })
  } catch {
    throw new Error(`Casdoor ${operation} failed (${signal.aborted ? 'timeout' : 'network error'})`)
  }

  const data = await response.json().catch(() => null)
  if (!response.ok || !data || data.error || data.status === 'error') {
    const html = response.headers.get('content-type')?.includes('text/html')
    let reason = html ? 'HTML response' : 'invalid response'
    if (oauthErrors.has(data?.error)) reason = data.error
    throw new Error(`Casdoor ${operation} failed (HTTP ${response.status}, ${reason})`)
  }
  return data
}

async function requestToken(grant: { code: string } | { refresh_token: string; scope: 'profile' }) {
  const refresh = 'refresh_token' in grant
  const data = await requestCasdoor<TokenResponse>(refresh ? 'refresh_token' : 'access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: refresh ? 'refresh_token' : 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      ...grant
    })
  })
  if (!data.access_token || typeof data.access_token !== 'string') {
    throw new Error('Casdoor did not return an access token')
  }
  return data
}

// Token management in main process
let currentAccessToken: string | null = null
let tokenRefreshTimer: NodeJS.Timeout | null = null
function encryptToken(token: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.encryptString(token).toString('base64')
  }
  return token // Fallback if encryption unavailable (e.g. Linux without keyring) - ideally warn or handle differently
}

function decryptToken(encryptedToken: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(encryptedToken, 'base64'))
    } catch {
      log.error('Failed to decrypt refresh token')
      return ''
    }
  }
  return encryptedToken
}

// Setup auto-refresh timer for access token
function setupTokenAutoRefresh(expiresIn: number) {
  // Clear existing timer
  if (tokenRefreshTimer) {
    clearTimeout(tokenRefreshTimer)
  }

  // Refresh 5 minutes before expiry (default 1 hour = 3600s, refresh after 55min)
  const refreshBeforeExpiry = 300 // 5 minutes in seconds
  const refreshInSeconds = Math.max(expiresIn - refreshBeforeExpiry, 60) // At least 1 minute

  log.info(
    `Access token auto-refresh scheduled in ${Math.floor(refreshInSeconds / 60)} minutes (${refreshInSeconds}s)`
  )

  tokenRefreshTimer = setTimeout(async () => {
    log.info('Auto-refreshing access token...')
    try {
      const storedRefreshToken = store.get('refresh_token') as string
      if (!storedRefreshToken) {
        log.warn('No refresh token available for auto-refresh')
        return
      }

      const refreshToken = decryptToken(storedRefreshToken)
      await refreshAccessToken(refreshToken)
      log.info('Access token auto-refreshed successfully')
    } catch {
      log.error('Auto-refresh failed')
      currentAccessToken = null
    }
  }, refreshInSeconds * 1000)
}

function clearTokenAutoRefresh() {
  if (tokenRefreshTimer) {
    clearTimeout(tokenRefreshTimer)
    tokenRefreshTimer = null
    log.info('Token auto-refresh timer cleared')
  }
}

// Get current valid access token
export function getCurrentAccessToken(): string | null {
  return currentAccessToken
}

async function fetchUserProfile(accessToken: string) {
  const profile = await requestCasdoor<{ status: string; data: User }>('profile', {
    headers: { Authorization: `Bearer ${accessToken}` }
  })
  if (profile.status !== 'ok' || !profile.data?.id) {
    throw new Error('Casdoor returned an invalid user profile')
  }
  // The account response can include tokens. Only send display fields over IPC.
  const { id, name, displayName, email, avatar } = profile.data
  return { status: profile.status, data: { id, name, displayName, email, avatar } }
}

async function getUserInfo(code: string) {
  try {
    const data = await requestToken({ code })
    const userProfile = await fetchUserProfile(data.access_token)
    if (data.refresh_token) {
      store.set('refresh_token', encryptToken(data.refresh_token))
    } else {
      store.delete('refresh_token')
    }
    currentAccessToken = data.access_token
    if (data.refresh_token && data.expires_in) setupTokenAutoRefresh(data.expires_in)
    return userProfile
  } catch (error) {
    log.error('Casdoor auth error:', error instanceof Error ? error.message : 'Unknown error')
    throw error
  }
}

async function refreshAccessToken(refreshToken: string) {
  try {
    const data = await requestToken({ refresh_token: refreshToken, scope: 'profile' })
    // Keep the existing refresh token when Casdoor does not rotate it.
    if (data.refresh_token) {
      store.set('refresh_token', encryptToken(data.refresh_token))
    }
    currentAccessToken = data.access_token
    if (data.expires_in) setupTokenAutoRefresh(data.expires_in)
    return { token: data.access_token, expiresIn: data.expires_in }
  } catch (error) {
    log.error(
      'Casdoor refresh token error:',
      error instanceof Error ? error.message : 'Unknown error'
    )
    throw error
  }
}

ipcMain.handle('ipc-auto-login', async () => {
  const storedRefreshToken = store.get('refresh_token') as string
  if (!storedRefreshToken) {
    log.info('No stored refresh token found')
    return null
  }

  const refreshToken = decryptToken(storedRefreshToken)

  try {
    // Use refresh token to get new access token
    log.info('Auto-login: Using refresh token to get new access token')
    const newTokens = await refreshAccessToken(refreshToken)

    return await fetchUserProfile(newTokens.token)
  } catch (error: any) {
    log.error('Auto login failed:', error.message)
    // Clear invalid refresh token and token
    store.delete('refresh_token')
    currentAccessToken = null
    clearTokenAutoRefresh()
    return null
  }
})

ipcMain.handle('ipc-get-user-info', async (event, code) => {
  if (!code) {
    throw new Error('No authorization code provided')
  }
  const userInfo = await getUserInfo(code)
  return userInfo
})

ipcMain.handle('refreshToken', async (event, refreshToken) => {
  // Use passed refreshToken or fallback to stored secure token
  let tokenToUse = refreshToken
  if (!tokenToUse) {
    const storedRefreshToken = store.get('refresh_token') as string
    if (storedRefreshToken) {
      tokenToUse = decryptToken(storedRefreshToken)
    }
  }

  if (!tokenToUse) {
    throw new Error('No refresh token provided')
  }

  const newTokens = await refreshAccessToken(tokenToUse)

  return newTokens
})

ipcMain.handle('ipc-logout', () => {
  store.delete('refresh_token')
  currentAccessToken = null
  clearTokenAutoRefresh()
  log.info('User logged out, tokens cleared')
})

// Provide client configuration for frontend (excluding secret) sendSync
ipcMain.on('ipc-get-casdoor-config', (event) => {
  event.returnValue = {
    serverUrl,
    clientId,
    protocol
  }
})

// Handler for making authenticated API calls from renderer
// Renderer calls this, main process adds token automatically
ipcMain.handle('ipc-authenticated-request', async (event, url: string, options: any = {}) => {
  if (!currentAccessToken) {
    throw new Error('Not authenticated')
  }

  try {
    const response = await axios({
      url,
      ...options,
      headers: {
        ...options.headers,
        Authorization: `Bearer ${currentAccessToken}`
      }
    })
    return response.data
  } catch (error: any) {
    // If 401, try to refresh token once and retry
    if (error.response?.status === 401) {
      log.info('Access token expired, attempting refresh...')
      const storedRefreshToken = store.get('refresh_token') as string
      if (storedRefreshToken) {
        try {
          const refreshToken = decryptToken(storedRefreshToken)
          await refreshAccessToken(refreshToken)

          // Retry original request with new token
          const retryResponse = await axios({
            url,
            ...options,
            headers: {
              ...options.headers,
              Authorization: `Bearer ${currentAccessToken}`
            }
          })
          return retryResponse.data
        } catch (refreshError) {
          // An Axios retry error can contain the Authorization header.
          log.error('Token refresh or authenticated request retry failed')
          throw refreshError
        }
      }
    }
    throw error
  }
})

function focusMainWindow() {
  if (global.mainWindow && !global.mainWindow.isDestroyed()) {
    if (global.mainWindow.isMinimized()) global.mainWindow.restore()
    global.mainWindow.focus()
  }
}

export function handleProtocolUrl(protocolUrl: string): boolean {
  try {
    const params = url.parse(protocolUrl, true).query
    if (params && params.code) {
      // Send code directly to renderer, no need to store
      if (global.mainWindow && !global.mainWindow.isDestroyed()) {
        focusMainWindow()
        global.mainWindow.webContents.send('receiveCode', params.code, params.state)
        return true
      }
    }
  } catch {
    log.error('Error handling protocol URL')
  }
  return false
}

export function handleIncomingProtocolUrl(protocolUrl: string, matchStateOnly: boolean): boolean {
  if (!ProtocolRegExp.test(protocolUrl)) {
    return false
  }
  const state = extractAuthState(protocolUrl)
  if (matchStateOnly) {
    if (!consumePendingAuthState(state)) {
      return false
    }
    return handleProtocolUrl(protocolUrl)
  }
  if (state) {
    consumePendingAuthState(state)
  }
  if (handleProtocolUrl(protocolUrl)) {
    return true
  }
  if (global.mainWindow && !global.mainWindow.isDestroyed()) {
    focusMainWindow()
    return true
  }
  return false
}

export function setupCasdoor(userDataDir?: string) {
  /* login protocol registration */
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(protocol, process.execPath, [path.resolve(process.argv[1])])
    }
  } else {
    app.setAsDefaultProtocolClient(protocol)
  }

  // Handle open-url event (macOS)
  app.on('open-url', (event, openUrl) => {
    const isProtocol = ProtocolRegExp.test(openUrl)
    if (isProtocol) {
      event.preventDefault()
      if (handleIncomingProtocolUrl(openUrl, true)) {
        return
      }
      const baseDir = userDataDir || app.getPath('userData')
      void forwardProtocolUrl(baseDir, openUrl, {
        excludePid: process.pid,
        matchStateOnly: true
      }).then((forwarded) => {
        if (!forwarded) {
          handleIncomingProtocolUrl(openUrl, false)
        }
      })
    }
  })
}
