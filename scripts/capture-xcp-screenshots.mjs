#!/usr/bin/env node
/**
 * Headless CI helper that launches the built EcuBus-Pro Electron app under Xvfb,
 * opens `resources/examples/xcp/xcp.ecb`, drives the real UI via CDP, and saves
 * crisp 1440x900 PNG screenshots into `screenshots/`.
 */
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const outDir = path.join(repoRoot, 'screenshots')
const ecbPath = path.join(repoRoot, 'resources', 'examples', 'xcp', 'xcp.ecb')
const CDP_PORT = 9222

fs.mkdirSync(outDir, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForPageTarget(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      if (res.ok) {
        const targets = await res.json()
        const page = targets.find(
          (t) => t.type === 'page' && t.webSocketDebuggerUrl && !t.url.startsWith('devtools://')
        )
        if (page) return page
      }
    } catch {
      /* retry */
    }
    await sleep(300)
  }
  throw new Error('Timed out waiting for Electron CDP page target')
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.nextId = 1
    this.pending = new Map()
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl)
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        else resolve(msg.result)
      }
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'CDP evaluation failed'
      )
    }
    return res.result?.value
  }

  async clickAt(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1
    })
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1
    })
  }

  async screenshot(filename) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' })
    const dest = path.join(outDir, filename)
    fs.writeFileSync(dest, Buffer.from(data, 'base64'))
    console.log(`Saved ${dest}`)
  }

  close() {
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
  }
}

async function waitFor(fn, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const ok = await fn()
      if (ok) return ok
    } catch {
      /* retry */
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function main() {
  const electronBin = path.join(repoRoot, 'node_modules', '.bin', 'electron')
  const child = spawn(
    electronBin,
    [
      repoRoot,
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${CDP_PORT}`
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, NODE_ENV: 'production' },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )

  child.stdout.on('data', (d) => process.stdout.write(`[electron] ${d}`))
  child.stderr.on('data', (d) => process.stderr.write(`[electron-err] ${d}`))

  let cdp
  try {
    const target = await waitForPageTarget(30000)
    cdp = new CdpClient(target.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')

    await waitFor(
      () =>
        cdp.eval(
          `Boolean(document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia)`
        ),
      'Vue + Pinia mount'
    )

    // Maximize window under openbox to fill 1440x900
    await cdp.eval(`window.electron?.ipcRenderer?.send('maximize')`)
    await sleep(800)

    // Open the XCP + A2L example project
    const escapedPath = JSON.stringify(ecbPath)
    await cdp.eval(`(async () => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      await projectStore.openProjectByPath(${escapedPath}, true)
    })()`)

    // Wait for A2L Viewer to load the 12,387 symbols from 4520D30S.a2l
    await waitFor(
      () =>
        cdp.eval(`(() => {
          const el = document.querySelector('.a2l-viewer .total-text')
          return el && /12387/.test(el.textContent || '')
        })()`),
      'A2L Viewer loaded 4520D30S.a2l (12387 symbols)',
      25000
    )

    // Switch top ribbon to Diagnostics tab so XCP + A2L Viewer buttons are visible
    await cdp.eval(`(() => {
      const tabs = [...document.querySelectorAll('.el-tabs__item')]
      const diag = tabs.find((t) => /Diagnostics|诊断/i.test(t.textContent || ''))
      diag?.click()
    })()`)
    await sleep(500)

    // Close bottom Message window and hide other windows for a clean full-viewport A2L Viewer shot
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      delete projectStore.project.wins.message
      delete projectStore.project.wins.trace
      delete projectStore.project.wins.xcp
      if (projectStore.project.wins.a2l) {
        projectStore.project.wins.a2l.hide = false
        projectStore.project.wins.a2l.pos = { x: 12, y: 8, w: 1416, h: 730 }
      }
    })()`)
    await sleep(800)

    // Click row #2 inside e-virt-table canvas to open the bottom Symbol Detail panel
    const clickPos = await cdp.eval(`(() => {
      const box = document.querySelector('.a2l-viewer .table-container')?.getBoundingClientRect()
      return box ? { x: Math.round(box.left + 200), y: Math.round(box.top + 68) } : null
    })()`)
    if (clickPos) {
      await cdp.clickAt(clickPos.x, clickPos.y)
    }
    await waitFor(
      () => cdp.eval(`Boolean(document.querySelector('.a2l-viewer .detail-panel'))`),
      'Symbol detail panel',
      8000
    ).catch(() => console.warn('Detail panel did not open'))
    await sleep(500)

    // Shot 1: A2L Viewer with 12,387 symbols in e-virt-table + Symbol Detail panel + Diagnostics menu
    await cdp.screenshot('a2l-viewer.png')

    // Shot 2: Switch source to xcp_ecu (ASAP2_Demo_V161.a2l) and open Info dialog (IF_DATA XCP + DAQ Events)
    await cdp.eval(`(() => {
      const sel = document.querySelector('.a2l-viewer .toolbar .el-select')
      sel?.click()
    })()`)
    await sleep(400)
    await cdp.eval(`(() => {
      const items = [...document.querySelectorAll('.el-select-dropdown__item')]
      const target = items.find((i) => (i.textContent || '').includes('ASAP2_Demo_V161'))
      target?.click()
    })()`)
    await waitFor(
      () =>
        cdp.eval(`(() => {
          const el = document.querySelector('.a2l-viewer .total-text')
          return el && /77/.test(el.textContent || '')
        })()`),
      'Switched to ASAP2_Demo_V161.a2l',
      15000
    ).catch(() => sleep(1000))
    await sleep(400)
    await cdp.eval(`(() => {
      const btns = [...document.querySelectorAll('.a2l-viewer .toolbar button')]
      const infoBtn = btns.find((b) => /Info/i.test((b.textContent || '').trim()))
      infoBtn?.click()
    })()`)
    await waitFor(
      () => cdp.eval(`Boolean(document.querySelector('.el-dialog__body'))`),
      'A2L Info dialog',
      8000
    ).catch(() => undefined)
    await sleep(500)
    await cdp.screenshot('a2l-viewer-info.png')

    // Close Info dialog
    await cdp.eval(`(() => {
      document.querySelector('.el-dialog__headerbtn')?.click()
    })()`)
    await sleep(300)

    // Shot 3: Open XCP configuration window via toolbar button, select xcp_ecu, click Parse, scroll to A2L section
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      delete projectStore.project.wins.a2l
    })()`)
    await sleep(300)
    await cdp.eval(`(() => {
      const items = [...document.querySelectorAll('.el-tab-pane .menu-button, .el-tab-pane div')]
      const xcpBtn = items.find((el) => el.childElementCount <= 2 && /^XCP$/i.test((el.textContent || '').trim()))
      xcpBtn?.click()
    })()`)
    await waitFor(() => cdp.eval(`Boolean(document.querySelector('#winxcp'))`), 'XCP window', 10000)
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      if (projectStore.project.wins.xcp) {
        projectStore.project.wins.xcp.hide = false
        projectStore.project.wins.xcp.pos = { x: 12, y: 8, w: 1120, h: 720 }
      }
    })()`)
    await sleep(600)

    await cdp.eval(`(() => {
      const nodes = [...document.querySelectorAll('#winxcp .el-tree-node__content')]
      const target = nodes.find((n) => (n.textContent || '').includes('xcp_ecu'))
      target?.click()
    })()`)
    await sleep(500)
    await cdp.eval(`(() => {
      const btns = [...document.querySelectorAll('#winxcp button')]
      const parseBtn = btns.find((b) => /^Parse$/i.test((b.textContent || '').trim()))
      parseBtn?.click()
    })()`)
    await waitFor(
      () => cdp.eval(`Boolean(document.querySelector('#winxcp .probe-detail'))`),
      'XCP A2L Parse preview',
      15000
    ).catch(() => undefined)
    await cdp.eval(`(() => {
      const right = document.querySelector('#winxcp .right')
      if (right) right.scrollTop = right.scrollHeight
    })()`)
    await sleep(500)
    await cdp.screenshot('xcp-config-a2l.png')

    // Shot 4: Reopen project cleanly with Trace + Message + A2L Viewer, click Start and capture live XCP traffic!
    await cdp.eval(`(async () => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      await projectStore.openProjectByPath(${escapedPath}, true)
    })()`)
    await waitFor(
      () =>
        cdp.eval(
          `Boolean(document.querySelector('.a2l-viewer .total-text') && document.querySelector('#wintrace') && document.querySelector('#winmessage'))`
        ),
      'Reloaded project for live run',
      20000
    )
    await sleep(600)
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      delete projectStore.project.wins.xcp
      if (projectStore.project.wins.a2l) {
        projectStore.project.wins.a2l.hide = false
        projectStore.project.wins.a2l.pos = { x: 12, y: 8, w: 620, h: 430 }
      }
      if (projectStore.project.wins.trace) {
        projectStore.project.wins.trace.hide = false
        projectStore.project.wins.trace.pos = { x: 644, y: 8, w: 784, h: 430 }
      }
      if (projectStore.project.wins.message) {
        projectStore.project.wins.message.hide = false
        projectStore.project.wins.message.pos = { x: 12, y: 448, w: 1416, h: 270 }
      }
      const tabs = [...document.querySelectorAll('.el-tabs__item')]
      const home = tabs.find((t) => /Home|主页/i.test(t.textContent || ''))
      home?.click()
    })()`)
    await sleep(800)

    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const dataStore = pinia._s.get('useDataStore')
      dataStore.globalRun('start')
    })()`)

    // Wait for xcp_master.ts to complete its XCP + large A2L run
    await waitFor(
      () =>
        cdp.eval(`(() => {
          const text = document.querySelector('#winmessage')?.textContent || ''
          return text.includes('Large A2L') || text.includes('Updated ASAM.C.SCALAR')
        })()`),
      'xcp_master simulation output',
      25000
    ).catch(() => console.warn('Timed out waiting for xcp_master output'))
    await sleep(1000)
    await cdp.screenshot('xcp-demo-run.png')

    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const dataStore = pinia._s.get('useDataStore')
      dataStore.globalRun('stop')
    })()`).catch(() => undefined)
    await sleep(500)
  } finally {
    cdp?.close()
    child.kill('SIGTERM')
    await sleep(500)
    if (!child.killed) child.kill('SIGKILL')
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
