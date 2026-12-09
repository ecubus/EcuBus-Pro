#!/usr/bin/env node
/**
 * Headless CI helper that launches the built EcuBus-Pro Electron app under Xvfb,
 * opens `resources/examples/xcp/xcp.ecb`, drives the real UI via CDP, and saves
 * PNG screenshots into `screenshots/`.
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

    // Resize Electron BrowserWindow to a crisp 1440x900
    try {
      const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId: target.id })
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { left: 0, top: 0, width: 1440, height: 900, windowState: 'normal' }
      })
    } catch (err) {
      console.warn('Browser.setWindowBounds fallback:', err.message)
      await cdp.eval(`window.electron?.ipcRenderer?.send('maximize')`)
    }

    await waitFor(
      () =>
        cdp.eval(`Boolean(document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia)`),
      'Vue + Pinia mount'
    )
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
          return el && /[1-9]\\d*/.test(el.textContent || '')
        })()`),
      'A2L Viewer loaded 4520D30S.a2l',
      25000
    )

    // Switch top ribbon to Diagnostics tab so XCP + A2L Viewer buttons are visible
    await cdp.eval(`(() => {
      const tabs = [...document.querySelectorAll('.el-tabs__item')]
      const diag = tabs.find((t) => /Diagnostics|诊断/i.test(t.textContent || ''))
      diag?.click()
    })()`)
    await sleep(600)

    // Arrange windows neatly: maximize A2L Viewer or give it generous space, and click first symbol row
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      if (projectStore.project.wins.a2l) {
        projectStore.project.wins.a2l.pos = { x: 16, y: 12, w: 1408, h: 690 }
        projectStore.project.wins.a2l.hide = false
      }
      if (projectStore.project.wins.trace) projectStore.project.wins.trace.hide = true
      if (projectStore.project.wins.message) projectStore.project.wins.message.hide = true
      if (projectStore.project.wins.xcp) projectStore.project.wins.xcp.hide = true
    })()`)
    await sleep(700)

    // Click the first row inside the e-virt-table canvas to open the bottom symbol detail panel
    const clickPos = await cdp.eval(`(() => {
      const box = document.querySelector('.a2l-viewer .table-container')?.getBoundingClientRect()
      return box ? { x: Math.round(box.left + 180), y: Math.round(box.top + 42) } : null
    })()`)
    if (clickPos) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: clickPos.x,
        y: clickPos.y,
        button: 'left',
        clickCount: 1
      })
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: clickPos.x,
        y: clickPos.y,
        button: 'left',
        clickCount: 1
      })
    }
    await waitFor(
      () => cdp.eval(`Boolean(document.querySelector('.a2l-viewer .detail-panel'))`),
      'Symbol detail panel',
      8000
    ).catch(() => console.warn('Detail panel did not open on canvas click'))
    await sleep(500)

    // Screenshot 1: A2L Viewer showing 12,387 symbols in e-virt-table + detail panel + Diagnostics toolbar
    await cdp.screenshot('a2l-viewer.png')

    // Screenshot 2: Open XCP configuration window, select xcp_ecu, click Parse to show A2L preview
    await cdp.eval(`(() => {
      const btns = [...document.querySelectorAll('.toolbar-item, button, .menu-item, span')]
      const xcpBtn = [...document.querySelectorAll('.el-tab-pane .menu-button, .el-tab-pane div')].find(
        (el) => el.childElementCount <= 2 && /^XCP$/i.test((el.textContent || '').trim())
      )
      xcpBtn?.click()
    })()`)
    await sleep(500)
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      if (projectStore.project.wins.a2l) projectStore.project.wins.a2l.hide = true
      if (projectStore.project.wins.xcp) {
        projectStore.project.wins.xcp.hide = false
        projectStore.project.wins.xcp.pos = { x: 16, y: 12, w: 1020, h: 660 }
      }
    })()`)
    await sleep(700)

    // Click xcp_ecu node in the XCP tree, then click Parse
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
      'XCP config A2L Parse preview',
      15000
    ).catch(() => console.warn('Parse preview did not appear'))
    await sleep(500)
    await cdp.screenshot('xcp-config-a2l.png')

    // Screenshot 3: Run the XCP + A2L simulation (xcp_slave.ts + xcp_master.ts) and show Trace + Message
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      if (projectStore.project.wins.xcp) projectStore.project.wins.xcp.hide = true
      if (projectStore.project.wins.a2l) {
        projectStore.project.wins.a2l.hide = false
        projectStore.project.wins.a2l.pos = { x: 16, y: 12, w: 720, h: 430 }
      }
      if (projectStore.project.wins.trace) {
        projectStore.project.wins.trace.hide = false
        projectStore.project.wins.trace.pos = { x: 748, y: 12, w: 676, h: 430 }
      }
      if (projectStore.project.wins.message) {
        projectStore.project.wins.message.hide = false
        projectStore.project.wins.message.pos = { x: 16, y: 454, w: 1408, h: 250 }
      }
      const tabs = [...document.querySelectorAll('.el-tabs__item')]
      const home = tabs.find((t) => /Home|主页/i.test(t.textContent || ''))
      home?.click()
    })()`)
    await sleep(600)

    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const dataStore = pinia._s.get('useDataStore')
      dataStore.globalRun('start')
    })()`)

    // Wait for script build + simulation execution
    await sleep(8000)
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
