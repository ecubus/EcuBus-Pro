/**
 * MCP session state: owns the single headless {@link ProjectRuntime} instance.
 *
 * Lifecycle is explicit: `open_project` starts hardware, `close_project` stops it.
 * Execution tools require an open session; read-only tools work without one.
 */
import { ProjectRuntime } from 'src/main/projectRuntime'
import { parseProject } from 'src/cli/project'
import type { DataSet } from 'src/preload/data'
import { AttachClient, findAttachEndpoint } from './attachClient'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * Hardware mutex shared by all MCP server processes on this machine.
 * Each MCP client spawns its own server process (stdio), so without a lock
 * two clients could open the same CAN/LIN adapter concurrently.
 */
const LOCK_FILE = path.join(os.tmpdir(), 'ecubus-mcp-hw.lock')

type LockInfo = { pid: number; startedAt: string; projectPath?: string }

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM' // exists but not ours
  }
}

function acquireLock(projectPath?: string): void {
  const info: LockInfo = { pid: process.pid, startedAt: new Date().toISOString(), projectPath }
  try {
    fs.writeFileSync(LOCK_FILE, JSON.stringify(info), { flag: 'wx' })
    return
  } catch (e: any) {
    if (e?.code !== 'EEXIST') throw e
  }
  // lock exists: check for a stale holder (crashed process)
  let existing: LockInfo | undefined
  try {
    existing = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf-8'))
  } catch {
    // corrupt lock file, treat as stale
  }
  if (!existing || !isPidAlive(existing.pid)) {
    fs.writeFileSync(LOCK_FILE, JSON.stringify(info))
    return
  }
  throw new Error(
    `hardware busy: another MCP session (pid ${existing.pid}, since ${existing.startedAt}) ` +
      `is holding the device lock${existing.projectPath ? ` on ${existing.projectPath}` : ''}. ` +
      `Close that session (close_project / stop the client) and retry`
  )
}

function releaseLock(): void {
  try {
    const existing: LockInfo = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf-8'))
    if (existing.pid === process.pid) {
      fs.unlinkSync(LOCK_FILE)
    }
  } catch {
    // lock file already gone or unreadable
  }
}

export class McpSession {
  data?: DataSet
  projectPath?: string
  projectName?: string
  runtime?: ProjectRuntime
  fatalError?: string
  /** 'attach' = proxied into a running GUI session (guest lease, no hardware ownership) */
  mode?: 'standalone' | 'attach'
  attach?: AttachClient

  constructor() {
    // best-effort cleanup if the process dies while holding hardware
    process.on('exit', () => releaseLock())
  }

  get isOpen(): boolean {
    return this.runtime !== undefined || this.attach !== undefined
  }

  /**
   * Open a project session. Mode routing:
   * - 'auto' (default): attach to a running GUI instance if one has this project
   *   open, otherwise open hardware standalone
   * - 'attach': require a running GUI instance (never touch hardware here)
   * - 'standalone': always open hardware in this process (takes the device lock)
   */
  async open(
    projectFile: string,
    mode: 'auto' | 'attach' | 'standalone' = 'auto'
  ): Promise<{ data: DataSet; mode: 'attach' | 'standalone' }> {
    if (this.isOpen) {
      throw new Error('a project is already open, call close_project first')
    }
    const endpoint = findAttachEndpoint(projectFile)
    if (mode === 'attach') {
      if (!endpoint) {
        throw new Error(
          'attach failed: no running GUI instance has this project open ' +
            '(start the project in EcuBus-Pro first, or use mode=standalone)'
        )
      }
      const data = await this.openAttach(projectFile, endpoint)
      return { data, mode: 'attach' }
    }
    if (mode === 'auto' && endpoint) {
      const data = await this.openAttach(projectFile, endpoint)
      return { data, mode: 'attach' }
    }
    const data = await this.openStandalone(projectFile)
    return { data, mode: 'standalone' }
  }

  private async openAttach(
    projectFile: string,
    endpoint: { port: number; token: string }
  ): Promise<DataSet> {
    const client = new AttachClient(endpoint.port)
    await client.connect()
    try {
      await client.hello(endpoint.token)
    } catch (e) {
      client.close()
      throw e
    }
    this.attach = client
    this.mode = 'attach'
    // "start -> test" flow: if the measurement is idle, start it through the
    // GUI's own global-start path (visible in the GUI). The guest never stops
    // the measurement — that always stays with the user.
    try {
      const status = await client.call('session.status')
      if (status && status.measurementRunning === false) {
        await client.call('session.start', undefined, 60000)
      }
    } catch (e) {
      client.close()
      this.attach = undefined
      this.mode = undefined
      throw e
    }
    const parsed = await parseProject(projectFile)
    this.data = parsed.data
    this.projectPath = parsed.projectPath
    this.projectName = parsed.projectName
    return parsed.data
  }

  /** Returns the attach client when attached and the file belongs to the attached project. */
  attachFor(projectFile: string): AttachClient | undefined {
    if (!this.attach || !this.projectPath) return undefined
    const dir = path.resolve(path.dirname(path.resolve(projectFile)))
    const base = path.resolve(this.projectPath)
    const eq =
      process.platform === 'win32' ? dir.toLowerCase() === base.toLowerCase() : dir === base
    return eq ? this.attach : undefined
  }

  private async openStandalone(projectFile: string): Promise<DataSet> {
    // hold the machine-wide device lock before touching hardware
    acquireLock(projectFile)
    try {
      const parsed = await parseProject(projectFile)
      this.data = parsed.data
      this.projectPath = parsed.projectPath
      this.projectName = parsed.projectName

      const runtime = new ProjectRuntime(parsed.projectPath, parsed.projectName, parsed.data)
      this.runtime = runtime
      this.mode = 'standalone'
      try {
        await runtime.start({
          applyPanelStartValues: false, // applied in parseProject
          onDeviceFatalError: (errMsg) => {
            // keep the server alive, mark the session so tools report the fault
            this.fatalError = errMsg
          }
        })
      } catch (e) {
        this.runtime = undefined
        throw e
      }
      return parsed.data
    } catch (e) {
      releaseLock()
      throw e
    }
  }

  async close(): Promise<void> {
    const attach = this.attach
    if (attach) {
      // guest mode: release the lease only, never touch the user's session
      this.attach = undefined
      this.mode = undefined
      this.data = undefined
      this.projectPath = undefined
      this.projectName = undefined
      await attach.bye()
      return
    }
    const runtime = this.runtime
    this.runtime = undefined
    this.fatalError = undefined
    this.mode = undefined
    try {
      if (runtime) {
        await runtime.stop()
      }
    } finally {
      releaseLock()
    }
  }

  requireRuntime(): ProjectRuntime {
    if (this.fatalError) {
      throw new Error(`device fatal error in current session: ${this.fatalError}`)
    }
    if (!this.runtime) {
      throw new Error('no project open, call open_project first')
    }
    return this.runtime
  }

  requireData(): { data: DataSet; projectPath: string; projectName: string } {
    if (!this.data || !this.projectPath || !this.projectName) {
      throw new Error('no project open, call open_project first')
    }
    return { data: this.data, projectPath: this.projectPath, projectName: this.projectName }
  }
}
