/**
 * Attach-mode RPC: lets an external MCP server join the running GUI session
 * over localhost JSON-RPC (newline-delimited, token-authenticated) instead of
 * opening hardware a second time. The GUI keeps device ownership; attach
 * clients are guests (leases) that observe and may run tests through the
 * live device maps. `attach.bye` / disconnect only drops the lease.
 */
import crypto from 'crypto'
import net from 'net'
import path from 'path'
import Transport from 'winston-transport'
import { addTransport } from './log'
import { updateInstanceRecord } from './multiInstance'
import type { DataSet, NodeItem } from 'src/preload/data'
import type { TesterInfo } from 'src/main/share/tester'

export interface AttachMaps {
  canBaseMap: Map<string, any>
  linBaseMap: Map<string, any>
  doips: any[]
  ethBaseMap: Map<string, any>
  pwmBaseMap: Map<string, any>
  someipMap: Map<string, any>
  serialBaseMap: Map<string, any>
}

export interface AttachContext {
  userDataDir: string
  projectPath: string
  projectName: string
  maps: AttachMaps
  getDataSet: () => DataSet
  /** compile a .ts script to .ScriptBuild (wired to the GUI's compileTsc) */
  buildScript?: (entry: string, isTest: boolean) => Promise<void>
  /** measurement (global start) state of the GUI session */
  isMeasurementRunning?: () => boolean
  /** start the measurement through the GUI's own global-start flow */
  startMeasurement?: () => Promise<void>
  /**
   * Run a test through the GUI's own test executor (ipc-run-test core):
   * events stream to the GUI windows live, exactly like a button run.
   */
  runTestInGui?: (
    test: NodeItem,
    testControl?: Record<number, boolean>,
    reportPath?: string
  ) => Promise<any[] | undefined>
  /** mirror the Test window's pre-run UI state (tree refresh, button states) */
  prepareTestWindow?: (configId: string) => Promise<void>
  /** reset the Test window's run state after the run */
  finishTestWindow?: (configId: string) => void
  /**
   * Serialize the Trace window's visible rows through its own export builders
   * (ExcelJS workbook / ASC text). Returns the payload for the caller to save.
   */
  buildTraceExport?: (
    format: 'xlsx' | 'asc'
  ) => Promise<{ encoding: 'base64' | 'utf8'; content: string }>
}

type LogLine = { ts: string; level: string; message: string }

const logBuffer: LogLine[] = []
const MAX_LOG_LINES = 2000

/** Bus-traffic ring (trace): raw frame entries regardless of window filters. */
const TRACE_METHODS = new Set([
  'canBase',
  'canError',
  'linBase',
  'linError',
  'linWarning',
  'linEvent',
  'ipBase',
  'serialBase',
  'someipBase',
  'xcp',
  'osTrace'
])
export type TraceLine = { ts: string; level: string; method: string; entry: any }
const traceBuffer: TraceLine[] = []
const MAX_TRACE_LINES = 20000

function pushLog(level: string, message: string) {
  logBuffer.push({ ts: new Date().toISOString(), level, message })
  if (logBuffer.length > MAX_LOG_LINES) {
    logBuffer.splice(0, logBuffer.length - MAX_LOG_LINES)
  }
}

function pushTrace(level: string, message: any) {
  if (!message || typeof message !== 'object' || !TRACE_METHODS.has(message.method)) {
    return
  }
  traceBuffer.push({
    ts: new Date().toISOString(),
    level,
    method: message.method,
    entry: message
  })
  if (traceBuffer.length > MAX_TRACE_LINES) {
    traceBuffer.splice(0, traceBuffer.length - MAX_TRACE_LINES)
  }
}

export class AttachLogTransport extends Transport {
  log(info: any, callback: () => void) {
    const message = typeof info.message === 'string' ? info.message : JSON.stringify(info.message)
    pushLog(String(info.level ?? 'info'), message)
    pushTrace(String(info.level ?? 'info'), info.message)
    callback()
  }
}

let teeRegistered = false
function registerLogTee() {
  if (teeRegistered) return
  teeRegistered = true
  const factory = () => new AttachLogTransport({ level: 'debug' })
  // registry path: picked up by UdsLOG node loggers created later
  addTransport(factory)
  global.sysLog?.add(factory())
  global.scriptLog?.add(factory())
}

// ---------- lease state ----------

interface Lease {
  id: string
  createdAt: number
}

let rpcServer: net.Server | undefined
let attachCtx: AttachContext | undefined
let rpcPort: number | undefined
let rpcToken: string | undefined
let leaseSeq = 0
const activeLeases = new Map<string, Lease>()
let runChain: Promise<unknown> = Promise.resolve()

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const next = runChain.then(fn, fn)
  runChain = next.catch(() => undefined)
  return next
}

// ---------- JSON-RPC plumbing ----------

type RpcResponse = {
  jsonrpc: '2.0'
  id: unknown
  result?: unknown
  error?: { code: number; message: string }
}

function makeError(id: unknown, code: number, message: string): RpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function makeResult(id: unknown, result: unknown): RpcResponse {
  return { jsonrpc: '2.0', id, result }
}

function requireLease(conn: { lease?: Lease }): Lease {
  if (!conn.lease) {
    throw new Error('not attached, call attach.hello first')
  }
  return conn.lease
}

async function dispatch(
  method: string,
  params: any,
  conn: { lease?: Lease },
  ctx: AttachContext
): Promise<unknown> {
  switch (method) {
    case 'attach.hello': {
      if (params?.token !== rpcToken) {
        throw new Error('invalid token')
      }
      const lease: Lease = { id: `lease-${++leaseSeq}`, createdAt: Date.now() }
      conn.lease = lease
      activeLeases.set(lease.id, lease)
      return {
        leaseId: lease.id,
        projectPath: ctx.projectPath,
        projectName: ctx.projectName
      }
    }
    case 'attach.bye': {
      const lease = requireLease(conn)
      activeLeases.delete(lease.id)
      conn.lease = undefined
      return { released: true, leases: activeLeases.size }
    }
    case 'session.status': {
      requireLease(conn)
      const ds = ctx.getDataSet()
      return {
        projectPath: ctx.projectPath,
        projectName: ctx.projectName,
        devices: Object.keys(ds.devices ?? {}).length,
        testers: Object.keys(ds.tester ?? {}).length,
        tests: Object.values(ds.nodes ?? {}).filter((n) => n.isTest).length,
        leases: activeLeases.size,
        measurementRunning: ctx.isMeasurementRunning?.() ?? undefined
      }
    }
    case 'session.start': {
      // start the measurement through the GUI's own global-start flow; the
      // guest never stops it (that stays with the user)
      requireLease(conn)
      if (!ctx.startMeasurement) {
        throw new Error('measurement start not available in this session')
      }
      await ctx.startMeasurement()
      return { started: true, measurementRunning: ctx.isMeasurementRunning?.() ?? true }
    }
    case 'project.info': {
      requireLease(conn)
      const ds = ctx.getDataSet()
      return {
        devices: Object.entries(ds.devices ?? {}).map(([id, d]: [string, any]) => ({
          id,
          type: d.type,
          vendor:
            d.type === 'can'
              ? d.canDevice?.vendor
              : d.type === 'lin'
                ? d.linDevice?.vendor
                : d.type === 'eth'
                  ? d.ethDevice?.vendor
                  : d.type === 'serial'
                    ? d.serialDevice?.vendor
                    : d.type === 'pwm'
                      ? d.pwmDevice?.vendor
                      : undefined
        })),
        testers: Object.values(ds.tester ?? {}).map((t: TesterInfo) => ({
          name: t.name,
          device: t.targetDeviceId,
          sequences: (t.seqList ?? []).map((s) => s.name)
        })),
        nodes: Object.values(ds.nodes ?? {}).map((n: NodeItem) => ({
          id: n.id,
          name: n.name,
          type: n.isTest ? 'test' : 'node',
          script: n.script,
          disabled: n.disabled ?? false
        }))
      }
    }
    case 'log.tail': {
      requireLease(conn)
      let out = logBuffer
      if (params?.level) out = out.filter((l) => l.level === params.level)
      if (params?.contains) out = out.filter((l) => l.message.includes(params.contains))
      const n = typeof params?.lines === 'number' ? params.lines : 50
      return { total: out.length, lines: out.slice(-n) }
    }
    case 'trace.query': {
      // raw bus traffic from the main-side ring (independent of window
      // filters/pause): method filter, frame id filter, substring filter
      requireLease(conn)
      let rows = traceBuffer
      if (params?.method) rows = rows.filter((r) => r.method === params.method)
      if (params?.id !== undefined) {
        const id = String(params.id)
        rows = rows.filter((r) => String(r.entry?.id ?? '') === id)
      }
      if (params?.contains) {
        rows = rows.filter((r) => JSON.stringify(r.entry).includes(params.contains))
      }
      const n = typeof params?.limit === 'number' ? params.limit : 100
      return { total: rows.length, rows: rows.slice(-n) }
    }
    case 'trace.export': {
      // serialize the Trace window's VISIBLE rows via its own export builders
      requireLease(conn)
      if (!ctx.buildTraceExport) {
        throw new Error('trace export not available in this session')
      }
      const format = params?.format === 'asc' ? 'asc' : 'xlsx'
      return ctx.buildTraceExport(format)
    }
    case 'test.discover': {
      requireLease(conn)
      return serialize(() => discoverTests(ctx, String(params?.name ?? '')))
    }
    case 'test.run': {
      requireLease(conn)
      return serialize(() =>
        runTest(ctx, String(params?.name ?? ''), params?.pattern, params?.reportPath)
      )
    }
    default:
      throw new Error(`unknown method: ${method}`)
  }
}

// ---------- test operations (share the GUI's live device maps) ----------

function findTestItem(ctx: AttachContext, name: string): NodeItem {
  const testItem = Object.values(ctx.getDataSet().nodes ?? {}).find(
    (t) => t.name === name && t.isTest
  ) as NodeItem | undefined
  if (!testItem) throw new Error(`test config "${name}" not found`)
  if (!testItem.script) throw new Error(`test config "${name}" has no script`)
  return testItem
}

async function discoverTests(ctx: AttachContext, name: string) {
  const testItem = findTestItem(ctx, name)
  if (testItem.script?.endsWith('.ts')) {
    await ctx.buildScript?.(testItem.script, true)
  }
  const { NodeClass } = await import('./nodeItem')
  const { buildTestSubTree, TEST_SENTINEL_NAME } = await import('src/main/share/testTree')
  const node = new NodeClass(testItem, ctx.projectPath, ctx.projectName, {
    testOnly: true,
    id: testItem.id
  })
  node.init(
    testItem,
    new Map(),
    new Map(),
    [],
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    ctx.getDataSet().tester
  )
  node.log!.log.silent = true
  try {
    await node.start({})
    const testInfo = (await node.getTestInfo()) as any[]
    const filtered = (testInfo ?? []).filter(
      (item: any) => typeof item === 'object' && item.data && item.data.name !== TEST_SENTINEL_NAME
    )
    return buildTestSubTree(filtered as any, 'view')
  } finally {
    await node.closeAsync()
  }
}

async function runTest(ctx: AttachContext, name: string, pattern?: string, reportPath?: string) {
  const testItem = findTestItem(ctx, name)
  if (testItem.script?.endsWith('.ts')) {
    await ctx.buildScript?.(testItem.script, true)
  }
  const { NodeClass } = await import('./nodeItem')
  const { createTestLogGate, prepareTestRun, summarizeTestEvents, TEST_SENTINEL_NAME } =
    await import('src/main/share/testTree')
  const ds = ctx.getDataSet()

  // discovery pass for structure + selection planning (silent: analysis only)
  const discovery = new NodeClass(testItem, ctx.projectPath, ctx.projectName, {
    testOnly: true,
    id: testItem.id
  })
  discovery.init(
    testItem,
    new Map(),
    new Map(),
    [],
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    ds.tester
  )
  discovery.log!.log.silent = true
  let testInfo: any[] | undefined
  try {
    await discovery.start({})
    testInfo = (await discovery.getTestInfo()) as any[]
  } finally {
    await discovery.closeAsync()
  }

  // run through the GUI's own test executor: events stream to the GUI
  // windows (Test tree, message log, trace) exactly like a button run
  if (!ctx.runTestInGui) {
    throw new Error('GUI test executor not available in this session')
  }
  const EnableObj: Record<number, boolean> = {}
  let selectedIds: string[] | undefined
  let leafIds: string[] | undefined
  const logGate = createTestLogGate(testItem.id)
  const filtered = (testInfo ?? []).filter(
    (item: any) => typeof item === 'object' && item.data && item.data.name !== TEST_SENTINEL_NAME
  )
  if (filtered.length > 0) {
    const plan = prepareTestRun(filtered as any, testItem.id, pattern)
    Object.assign(EnableObj, plan.enable)
    selectedIds = plan.selectedIds
    leafIds = plan.leafIds
    logGate.setSelected(selectedIds)
  }
  // UI prep first (tree refresh + button states, with a ready handshake so
  // the tree matcher exists before test events start flowing)
  await ctx.prepareTestWindow?.(testItem.id)
  let finalTestInfo: any[] | undefined
  try {
    finalTestInfo = await ctx.runTestInGui(testItem, EnableObj, reportPath)
  } finally {
    ctx.finishTestWindow?.(testItem.id)
  }
  const summary = summarizeTestEvents(finalTestInfo ?? [], {
    prefix: testItem.id,
    selectedIds,
    leafIds: leafIds ? new Set(leafIds) : undefined
  })
  return {
    name,
    total: summary.total,
    passed: summary.passed,
    failed: summary.failed,
    skipped: summary.skipped,
    failedTests: summary.failedTests,
    report: reportPath
      ? path.isAbsolute(reportPath)
        ? reportPath
        : path.join(process.cwd(), reportPath)
      : undefined
  }
}

// ---------- server lifecycle ----------

export function getAttachEndpoint(): { port: number; token: string } | undefined {
  return rpcPort !== undefined && rpcToken !== undefined
    ? { port: rpcPort, token: rpcToken }
    : undefined
}

export async function startAttachRpc(ctx: AttachContext): Promise<void> {
  // rebind in place when the same project keeps serving: existing guest
  // connections survive measurement stop/start cycles and context refreshes
  if (rpcServer && attachCtx && attachCtx.projectPath === ctx.projectPath) {
    attachCtx = ctx
    return
  }
  await stopAttachRpc()
  attachCtx = ctx
  registerLogTee()
  const token = crypto.randomBytes(24).toString('hex')

  const server = net.createServer((socket) => {
    const conn: { lease?: Lease; buf: string } = { buf: '' }
    socket.setEncoding('utf-8')
    socket.on('data', (chunk: string) => {
      conn.buf += chunk
      let idx: number
      while ((idx = conn.buf.indexOf('\n')) >= 0) {
        const line = conn.buf.slice(0, idx).trim()
        conn.buf = conn.buf.slice(idx + 1)
        if (!line) continue
        void handleLine(line, conn, socket)
      }
    })
    socket.on('error', () => undefined)
    socket.on('close', () => {
      if (conn.lease) {
        activeLeases.delete(conn.lease.id)
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  rpcServer = server
  rpcToken = token
  const addr = server.address()
  rpcPort = typeof addr === 'object' && addr ? addr.port : undefined

  updateInstanceRecord(ctx.userDataDir, process.pid, {
    rpcPort,
    rpcToken,
    rpcProject: ctx.projectPath
  })
}

async function handleLine(line: string, conn: { lease?: Lease }, socket: net.Socket) {
  let req: any
  try {
    req = JSON.parse(line)
  } catch {
    socket.write(JSON.stringify(makeError(null, -32700, 'parse error')) + '\n')
    return
  }
  try {
    if (!attachCtx) throw new Error('attach RPC not running')
    const result = await dispatch(req.method, req.params, conn, attachCtx)
    if (req.id !== undefined) {
      socket.write(JSON.stringify(makeResult(req.id, result)) + '\n')
    }
  } catch (e: any) {
    if (req?.id !== undefined) {
      socket.write(JSON.stringify(makeError(req.id, -32000, e?.message ?? String(e))) + '\n')
    }
  }
}

export async function stopAttachRpc(): Promise<void> {
  const server = rpcServer
  rpcServer = undefined
  const ctx = attachCtx
  attachCtx = undefined
  activeLeases.clear()
  if (ctx) {
    try {
      updateInstanceRecord(ctx.userDataDir, process.pid, {
        rpcPort: undefined,
        rpcToken: undefined,
        rpcProject: undefined
      })
    } catch {
      // instance record may already be gone
    }
  }
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
