/**
 * XCP probes, A2L symbol lookup and the shared GUI measurement subscriptions.
 */
import { BrowserWindow, ipcMain } from 'electron'
import { getCachedA2lDocument } from '../a2l'
import { listXcpWorkerPresence, onXcpWorkerPresence } from '../xcp/presence'
import { XcpMaster } from '../xcp/xcpMaster'
import { openTransportFromConfig, readSlaveDaqEvents } from '../xcp/openConfig'
import type {
  A2lGroup,
  A2lParsePreview,
  A2lSymbol,
  A2lSymbolQuery,
  A2lSymbolQueryResult
} from '../share/a2l'
import { XcpConnectionConfig, XcpDaqEvent, validateXcpConnection } from '../share/xcpConfig'
import { findOpenCanDevice, isMeasurementRunning } from './uds'
import { logQ } from '../multiWin'
import type { DataSet } from 'src/preload/data'
import { isA2lScalar, boundA2lSignals, type A2lSignalRef } from '../share/a2lSignal'
import { A2lBindings, activeA2lBindings, setA2lBindings } from '../xcp/a2lBindings'

let lastRefs = ''

/** Resolve bindings before script initialization so the first upload is visible. */
export async function prepareA2lBindings(projectPath: string, data: DataSet) {
  const signalSession = logQ.signalSession
  const bindings = new A2lBindings(data.xcp ?? {}, projectPath, (key, sample, ts) => {
    logQ.list.push({ signalSession, message: { method: 'a2lSignal', key, ts, data: sample } })
  })
  setA2lBindings(bindings)
  const refs = boundA2lSignals(data)
  lastRefs = JSON.stringify(refs)
  await bindings.update(refs)
}

export function clearA2lBindings() {
  setA2lBindings()
}

ipcMain.on('ipc-xcp-a2l-subscribe', (_event, session: string, refs: A2lSignalRef[]) => {
  if (!isMeasurementRunning() || session !== logQ.signalSession) return
  const key = JSON.stringify(refs)
  if (key === lastRefs) return
  lastRefs = key
  void activeA2lBindings?.update(refs)
})

const activeProbes = new Set<XcpMaster>()

/** Close every in-flight GUI probe master so sockets/CAN handles do not outlive Stop. */
export function closeActiveXcpProbes(): void {
  const probes = [...activeProbes]
  activeProbes.clear()
  for (const master of probes) {
    try {
      master.close()
    } catch {
      /* ignore */
    }
  }
}

async function withMaster<T>(
  raw: XcpConnectionConfig,
  run: (master: XcpMaster) => Promise<T>
): Promise<T> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid XCP connection configuration')
  }
  const errors = validateXcpConnection(raw)
  if (errors.length) throw new Error(errors.join('\n'))
  let transport: ReturnType<typeof openTransportFromConfig> | undefined
  let master: XcpMaster | undefined
  try {
    transport = openTransportFromConfig(raw, (device) => findOpenCanDevice(device))
    master = new XcpMaster(transport, raw.timeout)
    activeProbes.add(master)
    return await run(master)
  } finally {
    if (master) {
      activeProbes.delete(master)
      try {
        master.close()
      } catch {
        /* ignore */
      }
    } else if (transport) {
      try {
        transport.close()
      } catch {
        /* ignore */
      }
    }
  }
}

onXcpWorkerPresence((rows) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue
    try {
      win.webContents.send('xcp-connection-status', rows)
    } catch {
      /* window may close between the check and send */
    }
  }
})

ipcMain.handle('ipc-xcp-get-status', () => listXcpWorkerPresence())

ipcMain.handle('ipc-xcp-probe', async (_event, raw: XcpConnectionConfig) => {
  return withMaster(raw, async (master) => {
    const connect = await master.connect(0)
    const status = await master.getStatus()
    let events: XcpDaqEvent[] = []
    if (connect.resource.daq) {
      try {
        events = await readSlaveDaqEvents(master)
      } catch {
        events = []
      }
    }
    await master.disconnect().catch(() => undefined)
    return { connect, status, events }
  })
})

ipcMain.handle(
  'ipc-xcp-parse-a2l',
  async (
    _event,
    payload: { filePath: string; projectPath?: string; strict?: boolean; moduleName?: string }
  ): Promise<A2lParsePreview> => {
    if (!payload || typeof payload.filePath !== 'string' || !payload.filePath.trim()) {
      throw new Error('A2L file path is required')
    }
    const { resolvedPath, doc } = await getCachedA2lDocument(payload.filePath, {
      projectPath: payload.projectPath,
      strict: payload.strict
    })
    return {
      resolvedPath,
      summary: doc.getSummary(),
      xcpIfData: doc.getXcpIfData(payload.moduleName)
    }
  }
)

ipcMain.handle(
  'ipc-xcp-a2l-groups',
  async (
    _event,
    payload: { filePath: string; projectPath?: string; moduleName?: string; strict?: boolean }
  ): Promise<A2lGroup[]> => {
    if (!payload || typeof payload.filePath !== 'string' || !payload.filePath.trim()) {
      throw new Error('A2L file path is required')
    }
    const { doc } = await getCachedA2lDocument(payload.filePath, {
      projectPath: payload.projectPath,
      strict: payload.strict
    })
    return doc.getGroups(payload.moduleName)
  }
)

ipcMain.handle(
  'ipc-xcp-a2l-query',
  async (
    _event,
    payload: {
      filePath: string
      projectPath?: string
      filter?: A2lSymbolQuery
      forBinding?: boolean
      strict?: boolean
    }
  ): Promise<A2lSymbolQueryResult> => {
    if (!payload || typeof payload.filePath !== 'string' || !payload.filePath.trim()) {
      throw new Error('A2L file path is required')
    }
    const { doc } = await getCachedA2lDocument(payload.filePath, {
      projectPath: payload.projectPath,
      strict: payload.strict
    })
    const result = doc.querySymbols(payload.filter)
    if (!payload.forBinding) return result
    return {
      total: result.total,
      items: result.items.map((row) => {
        const symbol = doc.getSymbol(row.name, payload.filter?.moduleName)
        return { ...row, bindable: symbol?.kind === row.kind && isA2lScalar(symbol) }
      })
    }
  }
)

ipcMain.handle(
  'ipc-xcp-a2l-symbol',
  async (
    _event,
    payload: {
      filePath: string
      projectPath?: string
      name: string
      moduleName?: string
      strict?: boolean
    }
  ): Promise<A2lSymbol | null> => {
    if (!payload || typeof payload.filePath !== 'string' || !payload.filePath.trim()) {
      throw new Error('A2L file path is required')
    }
    const { doc } = await getCachedA2lDocument(payload.filePath, {
      projectPath: payload.projectPath,
      strict: payload.strict
    })
    return doc.getSymbol(payload.name, payload.moduleName)
  }
)
