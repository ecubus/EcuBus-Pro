/**
 * Attach-mode client for the MCP server: discovers a running GUI instance via
 * multiInstance session records and talks to its attach RPC (token-authenticated
 * newline-delimited JSON-RPC on 127.0.0.1). Used by session.ts to proxy tool
 * calls into the live GUI session instead of opening hardware a second time.
 */
import net from 'net'
import path from 'path'
import os from 'os'
import { listLiveInstances, type InstanceRecord } from 'src/main/multiInstance'

/** The GUI app's userData dir (Electron default: appData/<package.json name>). */
export function appUserDataDir(): string {
  const home = os.homedir()
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'ecubuspro')
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'ecubuspro')
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'ecubuspro')
}

function normalizeDir(p: string): string {
  let d = path.resolve(p)
  if (process.platform === 'win32') d = d.toLowerCase()
  while (d.length > 1 && (d.endsWith('/') || d.endsWith('\\'))) d = d.slice(0, -1)
  return d
}

export interface AttachEndpoint {
  record: InstanceRecord
  port: number
  token: string
}

/** Find a live GUI instance whose open project matches the given .ecb file. */
export function findAttachEndpoint(
  projectFile: string,
  userDataDir = appUserDataDir()
): AttachEndpoint | undefined {
  const dir = normalizeDir(path.dirname(path.resolve(projectFile)))
  let records: InstanceRecord[] = []
  try {
    records = listLiveInstances(userDataDir)
  } catch {
    return undefined
  }
  const matches = records
    .filter(
      (r) =>
        r.rpcPort !== undefined &&
        r.rpcToken !== undefined &&
        r.rpcProject !== undefined &&
        normalizeDir(r.rpcProject) === dir
    )
    .sort((a, b) => b.startedAt - a.startedAt)
  const best = matches[0]
  return best ? { record: best, port: best.rpcPort!, token: best.rpcToken! } : undefined
}

interface Pending {
  resolve: (v: any) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
}

export class AttachClient {
  private socket?: net.Socket
  private buf = ''
  private nextId = 1
  private pending = new Map<number, Pending>()
  leaseId?: string

  constructor(private port: number) {}

  async connect(timeoutMs = 5000): Promise<void> {
    const socket = net.connect(this.port, '127.0.0.1')
    socket.setEncoding('utf-8')
    socket.on('data', (chunk: string) => this.onData(chunk))
    socket.on('error', (err) => this.failAll(err))
    socket.on('close', () => this.failAll(new Error('attach connection closed')))
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('attach connect timeout')), timeoutMs)
      socket.once('connect', () => {
        clearTimeout(timer)
        resolve()
      })
      socket.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })
    this.socket = socket
  }

  private onData(chunk: string) {
    this.buf += chunk
    let idx: number
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim()
      this.buf = this.buf.slice(idx + 1)
      if (!line) continue
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      const p = this.pending.get(msg.id)
      if (!p) continue
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) {
        p.reject(new Error(msg.error.message ?? 'attach rpc error'))
      } else {
        p.resolve(msg.result)
      }
    }
  }

  private failAll(err: Error) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  call(method: string, params?: any, timeoutMs = 30000): Promise<any> {
    if (!this.socket) return Promise.reject(new Error('attach client not connected'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`attach rpc timeout: ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.socket!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  async hello(token: string): Promise<void> {
    const result = await this.call('attach.hello', { token })
    this.leaseId = result?.leaseId
  }

  async bye(): Promise<void> {
    try {
      await this.call('attach.bye', undefined, 5000)
    } catch {
      // lease is released server-side on disconnect anyway
    }
    this.close()
  }

  close() {
    this.socket?.destroy()
    this.socket = undefined
    this.failAll(new Error('attach client closed'))
  }
}
