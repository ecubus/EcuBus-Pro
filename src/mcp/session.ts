/**
 * MCP session state: owns the single headless {@link ProjectRuntime} instance.
 *
 * Lifecycle is explicit: `open_project` starts hardware, `close_project` stops it.
 * Execution tools require an open session; read-only tools work without one.
 */
import { ProjectRuntime } from 'src/main/projectRuntime'
import { parseProject } from 'src/cli/project'
import type { DataSet } from 'src/preload/data'

export class McpSession {
  data?: DataSet
  projectPath?: string
  projectName?: string
  runtime?: ProjectRuntime
  fatalError?: string

  get isOpen(): boolean {
    return this.runtime !== undefined
  }

  async open(projectFile: string): Promise<DataSet> {
    if (this.runtime) {
      throw new Error('a project is already open, call close_project first')
    }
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
  }

  async close(): Promise<void> {
    const runtime = this.runtime
    this.runtime = undefined
    this.fatalError = undefined
    if (runtime) {
      await runtime.stop()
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
