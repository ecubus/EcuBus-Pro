/**
 * GUI probe: connect with a project XCP config, read status and DAQ events, then disconnect.
 */
import { BrowserWindow, ipcMain } from 'electron'
import { listXcpWorkerPresence, onXcpWorkerPresence } from '../xcp/presence'
import { XcpMaster } from '../xcp/xcpMaster'
import { openTransportFromConfig, readSlaveDaqEvents } from '../xcp/openConfig'
import { XcpConnectionConfig, XcpDaqEvent, validateXcpConnection } from '../share/xcpConfig'
import { findOpenCanDevice } from './uds'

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
