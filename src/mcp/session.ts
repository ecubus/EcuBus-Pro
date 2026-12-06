/**
 * MCP session state: owns the single headless {@link ProjectRuntime} instance.
 *
 * Lifecycle is explicit: `open_project` starts hardware, `close_project` stops it.
 * Execution tools require an open session; read-only tools work without one.
 */
import { ProjectRuntime } from 'src/main/projectRuntime'
import { parseProject } from 'src/cli/project'
import type { DataSet } from 'src/preload/data'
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

  constructor() {
    // best-effort cleanup if the process dies while holding hardware
    process.on('exit', () => releaseLock())
  }

  get isOpen(): boolean {
    return this.runtime !== undefined
  }

  async open(projectFile: string): Promise<DataSet> {
    if (this.runtime) {
      throw new Error('a project is already open, call close_project first')
    }
    // hold the machine-wide device lock before touching hardware
    acquireLock(projectFile)
    try {
      const parsed = await parseProject(projectFile)
      this.data = parsed.data
      this.projectPath = parsed.projectPath
      this.projectName = parsed.projectName

      const runtime = new ProjectRuntime(parsed.projectPath, parsed.projectName, parsed.data)
      this.runtime = runtime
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
    const runtime = this.runtime
    this.runtime = undefined
    this.fatalError = undefined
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
