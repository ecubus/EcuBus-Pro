#!/usr/bin/env node
/**
 * Temporary CI screenshot capture script for updated per-XCP A2L Viewer dropdown
 * and clean info-styled XCP A2L parse summary.
 */
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const outDir = path.join(repoRoot, 'screenshots')
const ecbPath = path.join(repoRoot, 'resources', 'examples', 'xcp', 'xcp.ecb')
const LARGE_WIN_ID = 'c3ea2c40-9b70-4d22-b34e-a5d43617e002_a2l'
const ECU_ID = 'b2d91b30-8a6f-4c11-a23d-94c32506d001'
const ECU_WIN_ID = `${ECU_ID}_a2l`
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

    await waitFor(
      () =>
        cdp.eval(
          `Boolean(document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia)`
        ),
      'Vue + Pinia mount'
    )

    await cdp.eval(`window.electron?.ipcRenderer?.send('maximize')`)
    await sleep(800)

    const escapedPath = JSON.stringify(ecbPath)
    await cdp.eval(`(async () => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      await projectStore.openProjectByPath(${escapedPath}, true)
    })()`)

    await waitFor(
      () =>
        cdp.eval(`(() => {
          const el = document.querySelector('.a2l-viewer .total-text')
          return el && /12387/.test(el.textContent || '')
        })()`),
      'A2L Viewer loaded 4520D30S.a2l (12387 symbols)',
      25000
    )

    // Switch to Diagnostics tab so XCP + A2L Viewer dropdown + Services + Sequence are visible
    await cdp.eval(`(() => {
      const tabs = [...document.querySelectorAll('.el-tabs__item')]
      const diag = tabs.find((t) => /Diagnostics|诊断/i.test(t.textContent || ''))
      diag?.click()
    })()`)
    await sleep(500)

    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      delete projectStore.project.wins.message
      delete projectStore.project.wins.trace
      delete projectStore.project.wins.xcp
      const win = projectStore.project.wins[${JSON.stringify(LARGE_WIN_ID)}]
      if (win) {
        win.hide = false
        win.pos = { x: 12, y: 8, w: 1416, h: 730 }
      }
    })()`)
    await sleep(700)

    // Hover/open the A2L Viewer dropdown in Diagnostics toolbar so the per-XCP dropdown is visible?
    // Keep Shot 1 super clean showing A2L Viewer dropdown arrow + A2L Viewer - xcp_large_a2l window!
    await cdp.screenshot('a2l-viewer.png')

    // Shot 2: Open XCP Config, select xcp_ecu, click Parse (now neutral info box, no orange warning!), then click View -> Info
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      delete projectStore.project.wins[${JSON.stringify(LARGE_WIN_ID)}]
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
    )
    await cdp.eval(`(() => {
      const right = document.querySelector('#winxcp .right')
      if (right) right.scrollTop = right.scrollHeight
    })()`)
    await sleep(500)
    await cdp.screenshot('xcp-config-a2l.png')

    // Click View button on xcp_ecu -> opens A2L Viewer - xcp_ecu, then open Info dialog
    await cdp.eval(`(() => {
      const btns = [...document.querySelectorAll('#winxcp button')]
      const viewBtn = btns.find((b) => /^View$/i.test((b.textContent || '').trim()))
      viewBtn?.click()
    })()`)
    await waitFor(
      () =>
        cdp.eval(`(() => {
          const el = document.querySelector('.a2l-viewer .total-text')
          return el && /77/.test(el.textContent || '')
        })()`),
      'A2L Viewer - xcp_ecu loaded',
      15000
    )
    await cdp.eval(`(() => {
      const pinia = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
      const projectStore = pinia._s.get('project')
      delete projectStore.project.wins.xcp
      const win = projectStore.project.wins[${JSON.stringify(ECU_WIN_ID)}]
      if (win) {
        win.hide = false
        win.pos = { x: 12, y: 8, w: 1416, h: 730 }
      }
    })()`)
    await sleep(500)
    await cdp.eval(`(() => {
      const btns = [...document.querySelectorAll('.a2l-viewer .toolbar button')]
      const infoBtn = btns.find((b) => /^Info$/i.test((b.textContent || '').trim()))
      infoBtn?.click()
    })()`)
    await waitFor(
      () => cdp.eval(`Boolean(document.querySelector('.el-dialog__body'))`),
      'A2L Info dialog',
      8000
    )
    await sleep(500)
    await cdp.screenshot('a2l-viewer-info.png')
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
