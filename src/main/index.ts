import { app, shell, BrowserWindow, ipcMain, dialog, protocol as eProtocol, net } from 'electron'
import path, { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { store } from './store'
import './ipc'
import log from 'electron-log/main'
import { initialize as initAnalytics, trackEvent } from './analytics'

import { createLogs } from './log'
import './update'
import { globalStop } from './ipc/uds'
import { stopAttachRpc } from './attachRpc'
import Transport from 'winston-transport'
import { initMainI18n } from './i18n'
import { handleIncomingProtocolUrl, setupCasdoor } from './ipc/casdoor'
import {
  createInstanceSession,
  extractProtocolUrl,
  forwardProtocolUrl,
  listLiveInstances,
  type InstanceSession
} from './multiInstance'
import 'src/renderer/src/helper'

import { closeAllWindows, closeWindow, logQ, maximizeWindow, minimizeWindow } from './multiWin'

const userDataDir = app.getPath('userData')
const initialProtocolUrl = extractProtocolUrl(process.argv)
let instanceSession: InstanceSession | undefined
let runtimeInitialized = false

function initializeRuntimeInstance(): void {
  if (runtimeInitialized) return
  runtimeInitialized = true

  instanceSession = createInstanceSession(userDataDir, (req) =>
    handleIncomingProtocolUrl(req.url, req.matchStateOnly)
  )

  if (instanceSession.sessionDataPath) {
    if (!app.isReady()) {
      app.setPath('sessionData', instanceSession.sessionDataPath)
    }
    log.transports.file.fileName = `main-inst-${instanceSession.record.slot}.log`
  }

  app.once('will-quit', () => {
    void stopAttachRpc()
    instanceSession?.dispose()
  })
  process.once('exit', () => {
    instanceSession?.dispose()
  })

  const env = import.meta.env as Record<string, string | undefined>
  const posthogKey = env.MAIN_VITE_POSTHOG_KEY || ''
  const posthogHost = env.MAIN_VITE_POSTHOG_HOST || 'https://us.i.posthog.com'
  void initAnalytics(posthogKey, { host: posthogHost })
  log.initialize()
  setupCasdoor(userDataDir)
  log.info(
    `Instance started (pid=${instanceSession.record.pid}, slot=${instanceSession.record.slot})`
  )
  log.info(app.getGPUFeatureStatus())
}

const protocolForwardPromise =
  initialProtocolUrl && listLiveInstances(userDataDir).length > 0
    ? forwardProtocolUrl(userDataDir, initialProtocolUrl)
    : undefined

if (!protocolForwardPromise) {
  initializeRuntimeInstance()
}

// Track app exit once (user closes window / app quits).
let exitTracked = false
app.once('before-quit', async () => {
  if (exitTracked) return
  exitTracked = true
  try {
    // Small timeout so we don't block quitting too long.
    await Promise.race([
      trackEvent('app_exit'),
      new Promise<void>((resolve) => setTimeout(resolve, 1500))
    ])
  } catch {
    // Ignore tracking errors on shutdown.
  }
})

// Register custom protocol as privileged before app is ready
eProtocol.registerSchemesAsPrivileged([
  {
    scheme: 'local-resource',
    privileges: {
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      corsEnabled: true
    }
  }
])

function registerLocalResourceProtocol() {
  eProtocol.handle('local-resource', (request) => {
    try {
      // Remove protocol prefix (handle both // and /// after protocol)
      const url = request.url.replace(/^local-resource:\/\/\/?/, '')
      // Decode URL components to handle encoded characters
      const decodedUrl = decodeURIComponent(url)
      // Normalize path (handle both forward and back slashes)
      const normalizedPath = decodedUrl.replace(/\\/g, '/')
      // For Windows absolute paths (e.g., D:/path), ensure proper file:/// format
      const fileUrl = /^[a-zA-Z]:\//.test(normalizedPath)
        ? `file:///${normalizedPath}`
        : `file://${normalizedPath}`

      if (fileUrl.endsWith('.map')) {
        //404
        return new Response(null, { status: 404 })
      }

      return net.fetch(fileUrl)
    } catch (error) {
      log.error('ERROR: registerLocalResourceProtocol:', error)
      return new Response(null, { status: 404 })
    }
  })
}

// process.env.PYTHON_PATH=pythonPath
const isDev = process.env.NODE_ENV === 'development'

ipcMain.on('electron-store-get', async (event, val) => {
  event.returnValue = store.get(val)
})
ipcMain.on('electron-store-set', async (event, key, val) => {
  store.set(key, val)
})

class ElectronLog extends Transport {
  constructor(
    private q: typeof logQ,
    opts?: Transport.TransportStreamOptions
  ) {
    super(opts)
  }

  log(info: any, callback: () => void) {
    if (!info.message.method) {
      info.message = {
        method: 'ipc-log-main',
        message: info.message
      }
    }
    this.q.list.push({ ...info, signalSession: this.q.signalSession })
    callback()
  }
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    name: 'ecubus-main',
    windowStatePersistence: true,
    minWidth: 1000,
    minHeight: 600,
    width: 1000,
    height: 600,
    frame: false,
    show: false,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      backgroundThrottling: false,
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  global.mainWindow = mainWindow
  logQ.addWin(mainWindow, true)
  createLogs(
    [
      () =>
        new ElectronLog(logQ, {
          level: 'debug'
        })
    ],
    []
  )
  ipcMain.on('minimize', (event, id) => {
    if (id) {
      minimizeWindow(id)
    } else {
      mainWindow?.minimize()
    }
  })

  ipcMain.on('maximize', (event, id) => {
    if (id) {
      maximizeWindow(id)
    } else {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize()
      } else {
        mainWindow.maximize()
      }
    }
  })

  ipcMain.on('close', async (event, id) => {
    if (id) {
      closeWindow(id)
    } else {
      logQ.stopTimer()
      await globalStop()
      closeAllWindows()
      mainWindow.close()
    }
  })
  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    if (isDev) {
      mainWindow.webContents.openDevTools()
    }
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(async () => {
  if (protocolForwardPromise) {
    const forwarded = await protocolForwardPromise
    if (forwarded) {
      app.exit(0)
      return
    }
    initializeRuntimeInstance()
  }

  // Set app user model id for windows
  electronApp.setAppUserModelId('com.electron')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerLocalResourceProtocol()

  // 初始化主进程 i18n
  try {
    const savedLang = store.get('language', 'en') as string
    await initMainI18n(savedLang)
    log.info(`Main process i18n initialized with language: ${savedLang}`)
  } catch (error) {
    log.error('Failed to initialize main process i18n:', error)
  }

  createWindow()

  if (initialProtocolUrl && global.mainWindow) {
    global.mainWindow.webContents.once('did-finish-load', () => {
      handleIncomingProtocolUrl(initialProtocolUrl, false)
    })
  }

  trackEvent('app_open')

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app"s specific main process
// code. You can also put them in separate files and require them here.
