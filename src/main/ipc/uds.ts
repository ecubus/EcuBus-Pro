import { waitForStart } from '../startCancellation'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { store } from '../store'
import { startAttachRpc } from '../attachRpc'
import scriptIndex from '../../../resources/docs/.gitkeep?asset&asarUnpack'
import esbuild from '../../../resources/bin/esbuild.exe?asset&asarUnpack'
import ascTransport, { getMeasurementStartMs } from '../transport/asc'
import blfTransport from '../transport/blf'
import { resolveLogFilePath } from '../transport/filePath'
let esbuild_executable = esbuild
if (process.platform === 'darwin') {
  esbuild_executable = esbuild.replace('.exe', '_mac')
} else if (process.platform === 'linux') {
  esbuild_executable = esbuild.replace('.exe', '_linux')
}

import path from 'path'
import fsP from 'fs/promises'
import {
  compileTsc,
  createProject,
  deleteNode,
  deleteTester,
  findService,
  getBuildStatus,
  refreshProject,
  UDSTesterMain
} from '../docan/uds'
import {
  CAN_ID_TYPE,
  CanInterAction,
  Signal as CanSignal,
  formatError,
  getTsUs,
  swapAddr,
  CanMessage
} from '../share/can'
import { buildCanInterPayload, interactionPayloadLength } from '../share/canIaData'
import { ASC_END, ASC_EOL, formatAscHeader, formatCanError, formatCanMessage } from '../share/asc'
import { CAN_SOCKET, CanBase } from '../docan/base'
import { CAN_TP, TpError } from '../docan/cantp'
import { getParamBuffer, getTxPdu, UdsAddress, UdsDevice } from '../share/uds'
import { TesterInfo } from '../share/tester'
import log from 'electron-log'
import Transport from 'winston-transport'
import {
  addDeviceTransport,
  removeAllDeviceTransportsAsync,
  removeDeviceTransportAsync,
  UdsLOG,
  VarLOG
} from '../log'
import { clientTcp, DOIP, getEthDevices } from './../doip'
import { EthAddr, EthBaseInfo } from '../share/doip'
import { createPwmDevice, getValidPwmDevices, PwmBase } from '../pwm'
import { openSerialDevice, SerialBase } from '../serial'

import { getCanDevices, openCanDevice } from '../docan/can'
import dllLib from '../../../resources/lib/zlgcan.dll?asset&asarUnpack'
import { getLinDevices, openLinDevice } from '../dolin'
import { updateLinSignalVal } from '../util'
import EventEmitter from 'events'
import LinBase from '../dolin/base'
import {
  DataSet,
  LinInter,
  LogItem,
  NodeItem,
  PwmInter,
  SomeipAction,
  VarItem
} from 'src/preload/data'
import { LinMode } from '../share/lin'
import { LIN_TP } from '../dolin/lintp'
import { TpError as LinTpError } from '../dolin/lintp'

import { linkRawHexToSignals, writePeriodRowEncode } from 'src/renderer/src/database/dbc/calc'
import { NodeClass } from '../nodeItem'
import { isRunnableScriptNode } from '../share/nodeEnable'
import { getJsPath, onCanSignalChanged } from '../util'
import UdsTester from '../workerClient'
import { serviceDetail } from '../uds/service'
import { getAllSysVar } from '../share/sysVar'
import { IntervalHistogram, monitorEventLoopDelay } from 'perf_hooks'
import { cloneDeep } from 'lodash'
import { logQ } from '../multiWin'
import { SomeipConfig, SomeipInfo, SomeipMessage, SomeipMessageType } from '../share/someip'
import {
  generateConfigFile,
  startRouterCounter,
  stopRouterCounter,
  VSomeIP_Client,
  VsomeipState
} from '../vsomeip'

import TraceItem from '../ostrace/item'
import { startPlugins, stopPlugins } from './plugin'
import { resetXcpWorkerPresence } from '../xcp/presence'
import { closeActiveXcpProbes, prepareA2lBindings, clearA2lBindings } from './xcp'
import Replay, { ReplayReader } from '../replay'
import { BlfReader } from '../replay/blfReader'
import { AscReader } from '../replay/ascReader'
import { trackEvent } from '../analytics'
import { prepareProjectVars, setupProjectTesters, startProjectFileLogs } from '../projectRuntime'

const libPath = path.dirname(dllLib)

let monitor: IntervalHistogram | undefined
let timer: NodeJS.Timeout | undefined
let startTs = 0

log.info('dll lib path:', libPath)

ipcMain.on('ipc-service-detail', (event, arg) => {
  event.returnValue = serviceDetail
})

ipcMain.on('ipc-open-script-api', (event, arg) => {
  shell.openPath(path.join(path.dirname(scriptIndex), 'scriptApi', 'index.html'))
})

ipcMain.handle('ipc-get-build-status', async (event, ...arg) => {
  const projectPath = arg[0] as string
  const projectName = arg[1] as string
  const testerScript = arg[2] as string
  try {
    return await getBuildStatus(projectPath, projectName, testerScript)
  } catch (err: any) {
    sysLog.error(err?.message || String(err))
    throw err
  }
})

ipcMain.handle('ipc-create-project', async (event, ...arg) => {
  const projectPath = arg[0] as string
  const projectName = arg[1] as string
  const data = arg[2] as DataSet

  await createProject(projectPath, projectName, data, 'ECB')
  await refreshProject(projectPath, projectName, data, 'ECB')
  await shell.openPath(path.join(projectPath, `${projectName}.code-workspace`))
})

ipcMain.handle('ipc-build-project', async (event, ...arg) => {
  const projectPath = arg[0] as string
  const projectName = arg[1] as string
  const data = arg[2] as DataSet
  const entry = arg[3] as string
  const isTest = arg[4] || false

  try {
    const result = await compileTsc(
      projectPath,
      projectName,
      data,
      entry,
      esbuild_executable,
      path.join(libPath, 'js'),
      isTest
    )
    if (result.length > 0) {
      for (const err of result) {
        sysLog.error(`${err.file}:${err.line} build error: ${err.message}`)
      }
    }
    return result
  } catch (err: any) {
    sysLog.error(err?.message || String(err))
    throw err
  }
})

ipcMain.handle('ipc-get-test-info', async (event, ...arg) => {
  const projectPath = arg[0] as string
  const projectName = arg[1] as string
  const test = arg[2] as NodeItem
  const testers = arg[3] as Record<string, TesterInfo>

  if (test.script == undefined) {
    throw new Error('Script is required')
  }
  const log = new UdsLOG(test.name)
  const jsPath = getJsPath(test.script, projectPath)
  const worker = new UdsTester(
    test.id,
    {
      PROJECT_ROOT: projectPath,
      PROJECT_NAME: projectName,
      MODE: 'test',
      NAME: test.name
    },
    jsPath,
    log,
    testers,
    { testOnly: true }
  )
  await worker.start(projectPath)
  const testInfo = await worker.getTestInfo()
  worker.stop()

  return testInfo
})

const testMap = new Map<string, NodeClass>()

/**
 * Run a test config on the GUI's live device maps (shared core for both the
 * Test window's ipc-run-test and the attach RPC's test.run). Test events flow
 * through the normal log bus, so the GUI windows display progress live.
 */
export async function executeTestRun(
  projectPath: string,
  projectName: string,
  test: NodeItem,
  testers: Record<string, TesterInfo>,
  testControl?: Record<number, boolean>,
  reportPath?: string
): Promise<any[] | undefined> {
  const last = testMap.get(test.id)
  if (last) {
    try {
      await last.closeAsync()
    } catch (err) {
      null
    }
    testMap.delete(test.id)
  }

  const node = new NodeClass(
    test,

    projectPath,
    projectName,
    {
      id: test.id,
      testOnly: false
    }
  )
  node.init(
    test,
    canBaseMap,
    linBaseMap,
    doips,
    ethBaseMap,
    pwmBaseMap,
    someipMap,
    serialBaseMap,
    testers
  )
  try {
    await node.start(testControl)
  } catch (err) {
    await node.closeAsync().catch(() => undefined)
    throw err
  }
  testMap.set(test.id, node)
  let info: any[] | undefined
  try {
    info = (await node.getTestInfo()) as any[] | undefined
  } catch (err: any) {
    null
  }
  if (reportPath) {
    try {
      const html = await node.generateHtml(reportPath, true)
      const abs = path.isAbsolute(reportPath) ? reportPath : path.join(process.cwd(), reportPath)
      await fsP.writeFile(abs, html)
    } catch (err: any) {
      sysLog.error(err?.message || String(err))
    }
  }
  await node.closeAsync()
  return info
}

ipcMain.handle('ipc-run-test', async (event, ...arg) => {
  const projectPath = arg[0] as string
  const projectName = arg[1] as string
  const test = arg[2] as NodeItem
  const testers = arg[3] as Record<string, TesterInfo>
  const testControl = arg[4] as Record<number, boolean>
  await executeTestRun(projectPath, projectName, test, testers, testControl)
})
ipcMain.handle('ipc-get-test-report', async (event, ...arg) => {
  const testId = arg[0] as string
  const reportPath = arg[1] as string
  const node = testMap.get(testId)
  if (node) {
    return await node.generateHtml(reportPath)
  }
  return ''
})
ipcMain.handle('ipc-stop-test', async (event, ...arg) => {
  const testId = arg[0] as string
  const worker = testMap.get(testId)
  if (worker) {
    testMap.delete(testId)
    await worker.closeAsync()
  }
})

ipcMain.handle('ipc-get-test', async (event, ...arg) => {
  return testMap.keys()
})

ipcMain.handle('ipc-delete-node', async (event, ...arg) => {
  const projectPath = arg[0] as string
  const projectName = arg[1] as string
  const node = arg[2]
  // return await deleteNode(projectPath, projectName, node)
})
ipcMain.handle('ipc-delete-tester', async (event, ...arg) => {
  const projectPath = arg[0] as string
  const projectName = arg[1] as string
  const node = arg[2]
  // return await deleteTester(projectPath, projectName, node)
})

ipcMain.handle('ipc-get-can-devices', async (event, ...arg) => {
  return getCanDevices(arg[0])
})

ipcMain.handle('ipc-get-eth-devices', async (event, ...arg) => {
  const vendor = arg[0].toUpperCase()
  if (vendor == 'SIMULATE') {
    return getEthDevices()
  }
  return []
})

ipcMain.handle('ipc-get-lin-devices', async (event, ...arg) => {
  return getLinDevices(arg[0])
})

ipcMain.handle('ipc-get-pwm-devices', async (event, ...arg) => {
  return getValidPwmDevices(arg[0])
})

interface Subscription {
  owner: string
  name: string
  displayName: string
  createdTime: string
  description: string
  user: string
  pricing: string
  plan: string
  payment: string
  startTime: string
  endTime: string
  period: string
  state: string
}

interface NodeItemA {
  close: () => void
  closeAsync?: () => Promise<void>
}

const canBaseMap = new Map<string, CanBase>()

/** CAN device opened by a running project, looked up by the name shown in Devices. */
export function findOpenCanDevice(name?: string): CanBase {
  if (name) {
    for (const base of canBaseMap.values()) {
      if (base.info.name === name) return base
    }
    throw new Error(`CAN device '${name}' is not open. Start the project first.`)
  }
  const first = canBaseMap.values().next().value as CanBase | undefined
  if (!first) throw new Error('No CAN device is open. Start the project first.')
  return first
}
const ethBaseMap = new Map<string, EthBaseInfo>()
const linBaseMap = new Map<string, LinBase>()
const pwmBaseMap = new Map<string, PwmBase>()
const serialBaseMap = new Map<string, SerialBase>()
const someipMap = new Map<string, VSomeIP_Client>()
const udsTesterMap = new Map<string, UDSTesterMain>()
const nodeMap = new Map<string, NodeItemA>()
const ortiMap = new Map<string, TraceItem>()
const replayMap = new Map<string, Replay>()
let cantps: {
  close: () => void
}[] = []
let doips: DOIP[] = []

function getDeviceSymbol(data: UdsDevice) {
  let vendor
  switch (data.type) {
    case 'can':
      vendor = data.canDevice?.vendor
      break
    case 'eth':
      vendor = data.ethDevice?.vendor
      break
    case 'lin':
      vendor = data.linDevice?.vendor
      break
    case 'pwm':
      vendor = data.pwmDevice?.vendor
      break
    case 'someip':
      vendor = 'pc'
      break
    case 'serial':
      vendor = data.serialDevice?.vendor
      break
    default:
      break
  }
  return `${data.type}-${vendor || 'N/A'}`
}
async function globalStart(
  data: DataSet,
  projectInfo: { path: string; name: string },
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const deviceSymboCnt: Record<string, number> = {}
  for (const key in data.devices) {
    const device = data.devices[key]
    const symbol = getDeviceSymbol(device)
    deviceSymboCnt[symbol] = (deviceSymboCnt[symbol] || 0) + 1
  }
  trackEvent('app_start', {
    ...deviceSymboCnt,
    tester: Object.keys(data.tester).length,
    replay: Object.keys(data.replays).length,
    node: Object.keys(data.nodes).length,
    dbc: Object.keys(data.database.can).length,
    orti: Object.keys(data.database.orti).length,
    ldf: Object.keys(data.database.lin).length,
    vars: Object.keys(data.vars).length,
    graph: Object.keys(data.graphs).length,
    guage: Object.keys(data.guages).length,
    data: Object.keys(data.datas).length,
    panel: Object.keys(data.panels).length,
    log: Object.keys(data.logs).length
  })

  let activeKey = ''
  const varLog = new VarLOG()
  const periodTaskList: ((diffMs: number, currentTs: number) => void)[] = []
  testMap.forEach((value) => {
    value.close()
  })
  testMap.clear()
  const channleList: string[] = []
  let rounterInit = false
  try {
    let cntIndex = 1
    for (const key in data.devices) {
      signal.throwIfAborted()
      const device = data.devices[key]
      global.deviceIndexMap.set(key, cntIndex++)
      if (device.type == 'can' && device.canDevice) {
        channleList.push(device.canDevice.id)
        const canDevice = device.canDevice
        activeKey = canDevice.name
        const canBase = openCanDevice(canDevice)
        if (canBase?.ready) {
          try {
            await waitForStart(canBase.ready, signal)
            signal.throwIfAborted()
          } catch (error) {
            canBase.close()
            throw error
          }
        }

        sysLog.info(`start can device ${canDevice.vendor}-${canDevice.handle} success`)
        if (canBase) {
          canBase.event.on('close', (errMsg) => {
            canBase.event.removeAllListeners()
            if (errMsg) {
              sysLog.error(`${canDevice.vendor}-${canDevice.handle} error: ${errMsg}`)
              globalStop(true)
            }
          })
          canBaseMap.set(key, canBase)
          periodTaskList.push((diffMs, currentTs) => {
            const busLoad = canBase.getBusLoading(diffMs)

            varLog.setVarByKeyBatch(
              [
                { key: `Statistics.${canDevice.id}.BusLoad`, value: busLoad.current },
                { key: `Statistics.${canDevice.id}.BusLoadMin`, value: busLoad.min },
                { key: `Statistics.${canDevice.id}.BusLoadMax`, value: busLoad.max },
                { key: `Statistics.${canDevice.id}.BusLoadAvg`, value: busLoad.average },
                { key: `Statistics.${canDevice.id}.FrameSentFreq`, value: busLoad.frameSentFreq },
                { key: `Statistics.${canDevice.id}.FrameRecvFreq`, value: busLoad.frameRecvFreq },
                { key: `Statistics.${canDevice.id}.FrameFreq`, value: busLoad.frameFreq },
                { key: `Statistics.${canDevice.id}.SentCnt`, value: busLoad.sentCnt },
                { key: `Statistics.${canDevice.id}.RecvCnt`, value: busLoad.recvCnt }
              ],
              currentTs
            )
          })
        }
      } else if (device.type == 'eth' && device.ethDevice) {
        channleList.push(device.ethDevice.id)
        const ethDevice = device.ethDevice
        activeKey = ethDevice.name
        ethBaseMap.set(key, ethDevice)
      } else if (device.type == 'lin' && device.linDevice) {
        channleList.push(device.linDevice.id)
        const linDevice = device.linDevice
        activeKey = linDevice.name
        const linBase = openLinDevice(linDevice)
        sysLog.info(`start lin device ${linDevice.vendor}-${linDevice.device.handle} success`)
        if (linBase) {
          linBase.event.on('close', (errMsg) => {
            linBase.event.removeAllListeners()
            if (errMsg) {
              sysLog.error(`${linDevice.vendor}-${linDevice.device.handle} error: ${errMsg}`)
              globalStop(true)
            }
          })
          linBaseMap.set(key, linBase)
        }
      } else if (device.type == 'pwm' && device.pwmDevice) {
        channleList.push(device.pwmDevice.id)
        const pwmDevice = device.pwmDevice
        activeKey = pwmDevice.name
        const pwmBase = createPwmDevice(pwmDevice)
        sysLog.info(`start pwm device ${pwmDevice.vendor}-${pwmDevice.device.handle} success`)
        if (pwmBase) {
          pwmBase.event.on('close', (errMsg) => {
            pwmBase.event.removeAllListeners()
            if (errMsg) {
              sysLog.error(`${pwmDevice.vendor}-${pwmDevice.device.handle} error: ${errMsg}`)
              globalStop(true)
            }
          })
          pwmBaseMap.set(key, pwmBase)
        }
      } else if (device.type == 'serial' && device.serialDevice) {
        channleList.push(device.serialDevice.id)
        const serialDevice = device.serialDevice
        activeKey = serialDevice.name
        const serialBase = await waitForStart(
          openSerialDevice(serialDevice, () => globalStop(true)).then(async (base) => {
            if (signal.aborted) await base.close()
            return base
          }),
          signal
        )
        signal.throwIfAborted()
        serialBaseMap.set(key, serialBase)
      } else if (device.type == 'someip' && device.someipDevice) {
        channleList.push(device.someipDevice.id)
        const val = device.someipDevice
        const file = await waitForStart(
          generateConfigFile(val, projectInfo.path, data.devices),
          signal
        )
        signal.throwIfAborted()
        if (rounterInit == false) {
          try {
            await waitForStart(startRouterCounter(file), signal)
            signal.throwIfAborted()
          } catch (error) {
            stopRouterCounter()
            throw error
          }
          rounterInit = true
        }
        const client = new VSomeIP_Client(val.name, file, val)
        client.init()

        client.attachSomeipMessage((msg) => {
          if (
            msg.sending === false &&
            (msg.messageType === SomeipMessageType.NOTIFICATION ||
              msg.messageType === SomeipMessageType.NOTIFICATION_ACK)
          ) {
            const payload = Buffer.isBuffer(msg.payload) ? [...msg.payload] : []
            BrowserWindow.getAllWindows().forEach((win) => {
              win.webContents.send('someip-incoming-notification', {
                deviceKey: key,
                service: msg.service,
                instance: msg.instance,
                method: msg.method,
                messageType: msg.messageType,
                returnCode: msg.returnCode,
                payload
              })
            })
          }
        })

        someipMap.set(key, client)
      }
    }
  } catch (err: any) {
    sysLog.error(`${activeKey} - ${err.toString()}`)
    if (err && typeof err === 'object') err.sysLogged = true
    throw err
  }

  //testers
  const testerRuntime = setupProjectTesters(data.tester, projectInfo.path, {
    canBaseMap,
    linBaseMap,
    ethBaseMap
  })
  cantps.push(...testerRuntime.cantps)
  doips.push(...testerRuntime.doips)
  //
  //replays
  for (const key in data.replays) {
    const replay = data.replays[key]
    if (replay.disabled) continue
    const replayItem = new Replay(
      replay,
      {
        path: projectInfo.path,
        name: projectInfo.name
      },
      canBaseMap,
      linBaseMap,
      doips,
      ethBaseMap,
      pwmBaseMap,
      someipMap
    )
    replayMap.set(key, replayItem)
  }

  // Set startTs before script nodes run Util.Init so early logs get relative timestamps.
  global.startTs = getTsUs()

  //nodes
  for (const key in data.nodes) {
    signal.throwIfAborted()
    const node = data.nodes[key]
    if (!isRunnableScriptNode(node)) {
      continue
    }
    const nodeItem = new NodeClass(node, projectInfo.path, projectInfo.name)
    nodeItem.init(
      node,
      canBaseMap,
      linBaseMap,
      doips,
      ethBaseMap,
      pwmBaseMap,
      someipMap,
      serialBaseMap,
      data.tester
    )
    try {
      await waitForStart(nodeItem.start(undefined, signal), signal)
      signal.throwIfAborted()
      nodeMap.set(key, nodeItem)
    } catch (err: any) {
      if (!signal.aborted) nodeItem.log?.systemMsg(formatError(err), 0, 'error')
      nodeItem.close()
      signal.throwIfAborted()
    }
  }

  //orti
  for (const key in data.database.orti) {
    const orti = data.database.orti[key]
    const traceItem = new TraceItem(orti, projectInfo.path)
    ortiMap.set(key, traceItem)
  }

  //plugins
  await startPlugins(
    channleList,
    canBaseMap,
    linBaseMap,
    doips,
    ethBaseMap,
    pwmBaseMap,
    someipMap,
    serialBaseMap,
    data.tester,
    signal
  )
  signal.throwIfAborted()
  canBaseMap.forEach((base) => {
    base.resetStartTs?.()
  })
  monitor = monitorEventLoopDelay({ resolution: 100 })
  monitor.enable()

  periodTaskList.push((diffMs, currentTs) => {
    varLog.setVarByKeyBatch(
      [
        {
          key: 'EventLoopDelay.min',
          value: Number(((monitor!.min - 100000000) / 1000000).toFixed(2))
        },
        {
          key: 'EventLoopDelay.max',
          value: Number(((monitor!.max - 100000000) / 1000000).toFixed(2))
        },
        {
          key: 'EventLoopDelay.avg',
          value: Number(((monitor!.mean - 100000000) / 1000000).toFixed(2))
        }
      ],
      currentTs
    )
  })
  if (periodTaskList.length > 0) {
    startTs = getTsUs()
    let lastTs = startTs
    timer = setInterval(() => {
      const now = getTsUs()
      const diff = (now - lastTs) / 1000
      periodTaskList.forEach((e) => {
        e(diff, now - startTs)
      })
      lastTs = now
    }, 200)
  }
}

const exTransportList: string[] = []
let isGlobalStarting = false
let startController: AbortController | undefined
let measurementRunning = false

export function isMeasurementRunning(): boolean {
  return measurementRunning
}

/**
 * UI prep for attach-initiated runs: mirrors the Test window's handleRun state
 * machine (discovery/expand the tree, button states, log panel clear) so a
 * guest run looks exactly like a button click. Resolves when a renderer
 * window reports ready, or after a short timeout (headless safety).
 */
async function prepareTestWindowUi(configId: string): Promise<void> {
  const windows = BrowserWindow.getAllWindows()
  if (windows.length === 0) {
    return
  }
  const reqId = `${configId}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  await new Promise<void>((resolve) => {
    let answered = false
    const finish = () => {
      clearTimeout(timer)
      ipcMain.removeListener('attach-test-begin-ready', onReady)
      if (!answered) {
        sysLog.warn('attach test UI prep timed out (no renderer ready reply)')
      }
      resolve()
    }
    const timer = setTimeout(finish, 3000)
    const onReady = (_e: any, payload: { reqId: string; found: boolean; error?: string }) => {
      if (payload?.reqId === reqId && payload.found) {
        answered = true
        if (payload.error) {
          sysLog.error(`attach test UI prep failed: ${payload.error}`)
        }
        finish()
      }
    }
    ipcMain.on('attach-test-begin-ready', onReady)
    for (const win of windows) {
      win.webContents.send('attach-test-begin', { reqId, configId })
    }
  })
}

function finishTestWindowUi(configId: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('attach-test-end', { configId })
  }
}

/**
 * Serialize the Trace window's visible rows through its own export builders
 * (ExcelJS workbook / ASC text) so a guest export is exactly what the user
 * sees. Returns the payload; the caller saves it wherever it wants.
 */
async function buildTraceExportUi(
  format: 'xlsx' | 'asc'
): Promise<{ encoding: 'base64' | 'utf8'; content: string }> {
  const windows = BrowserWindow.getAllWindows()
  if (windows.length === 0) {
    throw new Error('no GUI window available for trace export')
  }
  const reqId = `trace-${Date.now()}-${Math.random().toString(36).slice(2)}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ipcMain.removeListener('attach-export-trace-result', onResult)
      reject(new Error('trace export timed out (no renderer reply)'))
    }, 15000)
    const onResult = (
      _e: any,
      payload: {
        reqId: string
        ok: boolean
        error?: string
        encoding?: 'base64' | 'utf8'
        content?: string
      }
    ) => {
      if (payload?.reqId !== reqId) return
      clearTimeout(timer)
      ipcMain.removeListener('attach-export-trace-result', onResult)
      if (!payload.ok) {
        reject(new Error(payload.error || 'trace export failed'))
        return
      }
      resolve({ encoding: payload.encoding ?? 'utf8', content: payload.content ?? '' })
    }
    ipcMain.on('attach-export-trace-result', onResult)
    for (const win of windows) {
      win.webContents.send('attach-export-trace', { reqId, format })
    }
  })
}

/**
 * Start the measurement (same flow as the GUI's 启动 button). Usable from the
 * renderer ipc handler and from the attach RPC so a guest AI session can run
 * "global start -> test" entirely through the GUI's own execution path.
 */
export async function requestGlobalStart(
  projectInfo: { path: string; name: string },
  data: DataSet,
  signalSession?: string
): Promise<void> {
  if (isGlobalStarting) {
    return
  }
  isGlobalStarting = true
  const controller = new AbortController()
  startController = controller
  try {
    logQ.signalSession = signalSession
    prepareProjectVars(data)
    const prevTransports = exTransportList.splice(0, exTransportList.length)
    await Promise.all(prevTransports.map((t) => removeDeviceTransportAsync(t)))

    //can signal as proxy
    Object.values(global.dataSet.database.can).forEach((db) => {
      Object.values(db.messages).forEach((msg) => {
        const x = (target: any, prop: string, value: any) => {
          const ret = Reflect.set(target, prop, value)
          if (ret) {
            refreshCanPeriodData(msg.id)
          }
          return ret
        }
        msg.signals.forEach((signal, index) => {
          msg.signals[index] = new Proxy(signal, {
            set: x
          })
        })
      })
    })

    exTransportList.push(...startProjectFileLogs(data.logs, projectInfo.path, projectInfo.name))
    controller.signal.throwIfAborted()
    await prepareA2lBindings(projectInfo.path, data)
    await globalStart(data, projectInfo, controller.signal)
    measurementRunning = true
    const measurementStartMs = getMeasurementStartMs()
    // keep the renderer's start/stop UI in sync (esp. the 停止 button guard)
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('ipc-global-started', measurementStartMs)
    }
    // attach-mode RPC: let an external MCP server join this running session
    // (rebind keeps existing guest connections; ctx carries the UI-mirror hooks)
    void setupAttachRpc(projectInfo)
  } catch (err: any) {
    if (!controller.signal.aborted) {
      if (!err?.sysLogged) sysLog.error(err?.message || String(err))
      globalStop(true)
    }
    throw err
  } finally {
    if (startController === controller) startController = undefined
    isGlobalStarting = false
  }
}

/**
 * Start/refresh the attach-mode RPC for an open project. Called when a project
 * is opened (idle is fine) and on measurement start: the endpoint lifecycle
 * follows the project, not the measurement, so a guest AI session can drive
 * the whole "global start -> test" flow.
 */
async function setupAttachRpc(projectInfo: { path: string; name: string }): Promise<void> {
  const aiSettings = (store.get('ai.settings', {}) ?? {}) as { allowAiAttach?: boolean }
  if (aiSettings.allowAiAttach === false) {
    return
  }
  // before the first measurement global.dataSet is unset: fall back to the
  // project file on disk (the same file the GUI has open)
  let fileData: DataSet | undefined
  try {
    const { parseProject } = await import('src/cli/project')
    fileData = (await parseProject(path.join(projectInfo.path, projectInfo.name))).data
  } catch {
    // project file may not exist yet (e.g. new unsaved project)
  }
  void startAttachRpc({
    userDataDir: app.getPath('userData'),
    projectPath: projectInfo.path,
    projectName: projectInfo.name,
    maps: { canBaseMap, linBaseMap, doips, ethBaseMap, pwmBaseMap, someipMap, serialBaseMap },
    getDataSet: () => global.dataSet ?? fileData ?? ({} as DataSet),
    isMeasurementRunning: () => measurementRunning,
    startMeasurement: async () => {
      const { parseProject } = await import('src/cli/project')
      const parsed = await parseProject(path.join(projectInfo.path, projectInfo.name))
      await requestGlobalStart(projectInfo, parsed.data, undefined)
    },
    runTestInGui: async (test, testControl, reportPath) => {
      return executeTestRun(
        projectInfo.path,
        projectInfo.name,
        test,
        ((global.dataSet ?? fileData) as DataSet).tester ?? {},
        testControl,
        reportPath
      )
    },
    prepareTestWindow: prepareTestWindowUi,
    finishTestWindow: finishTestWindowUi,
    buildTraceExport: buildTraceExportUi,
    buildScript: async (entry, isTest) => {
      const result = await compileTsc(
        projectInfo.path,
        projectInfo.name,
        global.dataSet ?? (fileData as DataSet),
        entry,
        esbuild_executable,
        path.join(libPath, 'js'),
        isTest
      )
      if (result.length > 0) {
        for (const err of result) {
          sysLog.error(`${err.file}:${err.line} build error: ${err.message}`)
        }
        throw new Error(`Build failed for ${entry}`)
      }
    }
  })
}

// a project was opened in a window: publish/refresh the attach endpoint
ipcMain.on('ipc-project-opened', (_event, info: { path: string; name: string }) => {
  if (info?.path && info?.name) {
    void setupAttachRpc(info)
  }
})

ipcMain.handle('ipc-global-start', async (event, ...arg) => {
  const projectInfo = arg[0] as {
    path: string
    name: string
  }
  const data = arg[1] as DataSet
  await requestGlobalStart(projectInfo, data, arg[2])
})

ipcMain.handle('ipc-switch-tester-present', async (event, ...arg) => {
  const tester = arg[0] as TesterInfo
  const enable = arg[1] as boolean
  if (tester.udsTime.testerPresentEnable && tester.udsTime.testerPresentAddrIndex != undefined) {
    const addr = tester.address[tester.udsTime.testerPresentAddrIndex]

    if (addr && addr.canAddr) {
      for (const base of canBaseMap.values()) {
        if (base.info.id == tester.targetDeviceId) {
          if (enable) {
            base.setOption('enableTesterPresent', addr.canAddr)
          } else {
            base.setOption('disableTesterPresent', addr.canAddr)
          }
        }
      }
    }
  }
})

//replay
ipcMain.handle('ipc-replay-start', async (event, ...arg) => {
  const replay = replayMap.get(arg[0] as string)
  if (replay) {
    replay.start()
  }
})

ipcMain.handle('ipc-replay-stop', async (event, ...arg) => {
  const replay = replayMap.get(arg[0] as string)
  if (replay) {
    replay.stop()
  }
})
ipcMain.handle('ipc-replay-pause', async (event, ...arg) => {
  const replay = replayMap.get(arg[0] as string)
  if (replay) {
    replay.pause()
  }
})
ipcMain.handle('ipc-replay-resume', async (event, ...arg) => {
  const replay = replayMap.get(arg[0] as string)
  if (replay) {
    replay.resume()
  }
})

ipcMain.handle('ipc-replay-get-state', async (event, ...arg) => {
  const replay = replayMap.get(arg[0] as string)
  if (replay) {
    return replay.getState()
  }
  return 'idle'
})

interface timerType {
  socket: CAN_SOCKET
  period: number
  ia: CanInterAction
  timer?: NodeJS.Timeout
  taskId?: string
  data: Buffer | null
}
const timerMap = new Map<string, timerType>()
const someipPeriodMap = new Map<string, { clientKey: string }>()

let globalStopPromise: Promise<void> | undefined

export function globalStop(emit = false): Promise<void> {
  if (globalStopPromise) {
    return globalStopPromise
  }
  globalStopPromise = (async () => {
    startController?.abort(new Error('Measurement start cancelled'))
    measurementRunning = false
    clearA2lBindings()
    trackEvent('app_stop')
    stopPlugins()
    //clear all replay
    replayMap.forEach((value) => {
      value.stop()
    })
    replayMap.clear()
    //clear all timer
    clearTimeout(timer)
    udsTesterMap.forEach((value) => {
      value.close()
    })
    udsTesterMap.clear()

    timerMap.forEach((value) => {
      if (value.timer) {
        clearTimeout(value.timer)
      }
      if (value.taskId) {
        value.socket.stopPeriodSend?.(value.taskId)
      }
      value.socket.close()
    })
    timerMap.clear()
    someipPeriodMap.forEach((value, key) => {
      const client = someipMap.get(value.clientKey)
      if (client) {
        void client.stopPeriodicMessage(key)
      }
    })
    someipPeriodMap.clear()

    // Snapshot and gracefully close all test/script nodes so Util.End() runs and active loggers flush to disk
    const testsToClose = [...testMap.values()]
    testMap.clear()
    const nodesToClose = [...nodeMap.values()]
    nodeMap.clear()
    await Promise.allSettled([
      ...testsToClose.map((value) => value.closeAsync()),
      ...nodesToClose.map((value) =>
        value.closeAsync ? value.closeAsync() : Promise.resolve(value.close())
      )
    ])
    closeActiveXcpProbes()
    // Worker XCP transports are closed with their node. Clear any leftover presence.
    resetXcpWorkerPresence()

    canBaseMap.forEach((value) => {
      value.close()
      sysLog.info(`stop can device ${value.info.vendor}-${value.info.handle}`)
    })
    canBaseMap.clear()

    schMap.clear()
    // ethBaseMap.clear()
    linBaseMap.forEach((value) => {
      value.stopSch()
      value.close()
    })
    linBaseMap.clear()
    pwmBaseMap.forEach((value) => {
      value.close()
    })
    pwmBaseMap.clear()
    serialBaseMap.forEach((value) => {
      value.close()
      sysLog.info(`stop serial device ${value.info.vendor}-${value.info.device.handle}`)
    })
    serialBaseMap.clear()

    cantps.forEach((value) => {
      value.close()
    })
    cantps = []

    doips.forEach((value) => {
      value.close()
    })
    doips = []

    someipMap.forEach((e) => {
      e.stop()
    })
    stopRouterCounter()
    someipMap.clear()

    ortiMap.forEach((value) => {
      value.close()
    })
    ortiMap.clear()

    exTransportList.splice(0, exTransportList.length)
    await removeAllDeviceTransportsAsync()

    if (emit) {
      BrowserWindow.getAllWindows().forEach((win) => {
        win.webContents.send('ipc-global-stop')
      })
    }

    monitor?.disable()
  })().finally(() => {
    globalStopPromise = undefined
  })

  return globalStopPromise
}

ipcMain.handle('ipc-global-stop', async (event, ...arg) => {
  await globalStop()
})

const schMap = new Map<string, LinBase>()
ipcMain.handle('ipc-start-schedule', async (event, ...arg) => {
  const linIa: LinInter = arg[0] as LinInter
  const schName: string = arg[1] as string
  const active = arg[2]
  //find linBase by linia devices

  linIa.devices.forEach((d) => {
    const base = linBaseMap.get(d)

    if (base && base.info.database) {
      const db = global.dataSet.database.lin[base.info.database]
      base.startSch(db, schName, active, 0)
      schMap.set(base.info.id, base)
    }
  })
})
ipcMain.handle('ipc-stop-schedule', async (event, ...arg) => {
  const linIa: LinInter = arg[0] as LinInter

  //find linBase by linia devices

  linIa.devices.forEach((d) => {
    const base = linBaseMap.get(d)

    if (base) {
      base.stopSch()
    }
  })
  schMap.delete(linIa.id)
})

ipcMain.handle('ipc-get-schedule', async (event, ...arg) => {
  const id = arg[0] as string
  const val = schMap.get(id)
  return val?.getActiveSchName()
})

ipcMain.handle('ipc-run-sequence', async (event, ...arg) => {
  const projectPath = arg[0] as string
  const projectName = arg[1] as string
  const testerInfo = arg[2] as TesterInfo
  const tester = global.dataSet.tester[testerInfo.id]
  tester.seqList = testerInfo.seqList
  const device = arg[3] as UdsDevice
  const seqIndex = arg[4] as number
  const cycle = arg[5] as number
  let uds: UDSTesterMain | undefined
  try {
    uds = new UDSTesterMain(
      {
        projectPath,
        projectName
      },
      tester,
      device
    )
    if (device) {
      if (device.type == 'can' && device.canDevice) {
        const canBase = canBaseMap.get(device.canDevice.id)
        if (canBase) {
          uds.setCanBase(canBaseMap.get(device.canDevice.id))
          udsTesterMap.set(tester.id, uds)
          await uds.runSequence(seqIndex, cycle)
        } else {
          throw new Error(
            `can device ${device.canDevice.vendor}-${device.canDevice.handle} not found`
          )
        }
      } else if (device.type == 'eth' && device.ethDevice) {
        const id = device.ethDevice.id
        const ethBase = doips.find((e) => e.base.id == id)
        if (ethBase) {
          uds.setDoip(ethBase)
          udsTesterMap.set(tester.id, uds)
          await uds.runSequence(seqIndex, cycle)
        } else {
          throw new Error(
            `eth device ${device.ethDevice.vendor}-${device.ethDevice.device.handle} not found`
          )
        }
      } else if (device.type == 'lin' && device.linDevice) {
        const id = device.linDevice.id
        const linBase = linBaseMap.get(id)
        if (linBase) {
          uds.setLinBase(linBase)
          udsTesterMap.set(tester.id, uds)
          await uds.runSequence(seqIndex, cycle)
        } else {
          throw new Error(
            `lin device ${device.linDevice.vendor}-${device.linDevice.device.handle} not found`
          )
        }
      }
    } else {
      throw new Error('device not found')
    }
  } catch (err: any) {
    uds?.close()
    udsTesterMap.delete(tester.id)
    sysLog.error(`Sequence ${tester.name} ` + err.toString())

    // Convert to plain Error to avoid IPC serialization issues with socket handles
    throw new Error(err.message || err.toString())
  }
})

ipcMain.handle('ipc-stop-sequence', async (event, ...arg) => {
  const id = arg[0] as string
  const uds = udsTesterMap.get(id)

  if (uds) {
    uds.close()
    udsTesterMap.delete(id)
  }
})

ipcMain.on('ipc-pwm-set-duty', async (event, ...arg) => {
  const ia = arg[0] as PwmInter
  const duty = arg[1] as number
  for (const d of ia.devices) {
    const pwmBase = pwmBaseMap.get(d)
    if (pwmBase) {
      pwmBase.setDutyCycle(duty)
    }
  }
})

ipcMain.on('ipc-send-can', (event, ...arg) => {
  const ia = arg[0] as CanInterAction

  const canBase = canBaseMap.get(ia.channel)
  if (canBase) {
    const fd = ia.type.includes('fd')
    if (fd) {
      if (canBase.info.canfd == false) {
        sysLog.error(`can device ${canBase.info.vendor}-${canBase.info.handle} not enable canfd`)
        return
      }
    }

    const socket = new CAN_SOCKET(
      canBase,
      parseInt(ia.id, 16),
      {
        idType: ia.type.includes('e') ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
        brs: ia.brs || false,
        canfd: fd,
        remote: ia.remote || false
      },
      {
        database: ia.database,
        name: ia.name
      }
    )
    // Decode the row into DBC signals, then send the encode so the bus matches both editors.
    const b = linkedPayload(ia)

    socket
      .write(b)
      .catch(null)
      .finally(() => {
        socket.close()
      })
  } else {
    sysLog.error(`can device not found`)
  }
})

// ipcMain.handle('ipc-get-can-period', (event, ...arg) => {
//     const info: Record<string, number> = {}
//     timerMap.forEach((value, key) => {
//         info[key] = value.period
//     })
//     return info
// })

function runWithoutPeriodRefresh(fn: () => void) {
  deferPeriodRefresh++
  try {
    fn()
  } finally {
    deferPeriodRefresh--
    if (deferPeriodRefresh === 0) {
      const ids = [...deferredPeriodIds]
      deferredPeriodIds.clear()
      for (const pending of ids) refreshPeriodPayload(pending)
    }
  }
}

/** Decode ia.data into DBC signals and return the canonical payload those signals encode. */
function linkedPayload(ia: CanInterAction): Buffer {
  const db = ia.database ? global.dataSet.database.can[ia.database] : undefined
  if (!db) return buildCanInterPayload(ia)
  let canonical: string[] | undefined
  runWithoutPeriodRefresh(() => {
    canonical = linkRawHexToSignals(
      db,
      parseInt(ia.id, 16),
      ia.data,
      interactionPayloadLength(ia.dlc, ia.type.includes('fd'))
    )
  })
  if (!canonical) return buildCanInterPayload(ia)
  ia.data = canonical
  return buildCanInterPayload(ia)
}

function send(id: string) {
  const item = timerMap.get(id)
  if (!item) return
  item.socket.write(buildCanInterPayload(item.ia)).catch(() => {
    null
  })
}
ipcMain.on('ipc-update-can-signal', (event, ...arg) => {
  const dbName = arg[0] as string
  const id = arg[1] as number
  const signalName = arg[2] as string
  const signal = arg[3] as CanSignal

  const db = global.dataSet.database.can[dbName]
  if (db) {
    const message = db.messages.find((msg) => msg.id === id)
    if (message) {
      const rawsignal = message.signals.find((sig) => sig.name == signalName)
      if (rawsignal) {
        Object.assign(rawsignal, signal)
        refreshCanPeriodData(message.id)
      }
    }
  }
})
function pushPeriodPayload(item: timerType, data: Buffer) {
  const changed = !item.data || data.compare(item.data) != 0
  item.data = data
  if (changed && item.taskId && item.socket.changePeriodData) {
    item.socket.changePeriodData(item.taskId, data)
  }
}

const deferredPeriodIds = new Set<number>()
let deferPeriodRefresh = 0

function refreshPeriodPayload(messageId: number) {
  for (const [, d] of timerMap.entries()) {
    if (parseInt(d.ia.id, 16) != messageId) continue
    const db = d.ia.database ? global.dataSet.database.can[d.ia.database] : undefined
    const message = db?.messages.find((msg) => msg.id == parseInt(d.ia.id, 16))
    if (!message) continue
    // Signal edits, raw edits, and setSignal all end as signal values. The row
    // payload follows that encode so the next interval tick matches the editors.
    writePeriodRowEncode(d.ia, message)
    pushPeriodPayload(d, buildCanInterPayload(d.ia))
  }
}

export function refreshCanPeriodData(messageId: number) {
  if (deferPeriodRefresh > 0) {
    deferredPeriodIds.add(messageId)
    return
  }
  refreshPeriodPayload(messageId)
}

// Script setSignal does not rely on the measurement-start signal Proxy.
onCanSignalChanged((messageId) => {
  refreshCanPeriodData(messageId)
})

ipcMain.on(
  'ipc-sync-can-message-signals',
  (event, dbName: string, id: number, signals: CanSignal[]) => {
    const db = global.dataSet.database.can[dbName]
    const message = db?.messages.find((msg) => msg.id === id)
    if (!message || !Array.isArray(signals)) return
    runWithoutPeriodRefresh(() => {
      for (const signal of signals) {
        const target = message.signals.find((item) => item.name === signal.name)
        if (target) Object.assign(target, signal)
      }
    })
  }
)

ipcMain.on('ipc-update-can-period', (event, ...arg) => {
  const id = arg[0] as string
  const ia = arg[1] as CanInterAction

  const item = timerMap.get(id)
  if (item) {
    item.ia = ia
    pushPeriodPayload(item, linkedPayload(item.ia))
  }
})
ipcMain.on('ipc-send-can-period', (event, ...arg) => {
  const id = arg[0] as string
  const ia = arg[1] as CanInterAction

  const canBase = canBaseMap.get(ia.channel)
  if (canBase) {
    const fd = ia.type.includes('fd')
    if (fd) {
      if (canBase.info.canfd == false) {
        sysLog.error(`can device ${canBase.info.vendor}-${canBase.info.handle} not enable canfd`)
        return
      }
    }
    const socket = new CAN_SOCKET(
      canBase,
      parseInt(ia.id, 16),
      {
        idType: ia.type.includes('e') ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
        brs: ia.brs || false,
        canfd: fd,
        remote: ia.remote || false
      },
      {
        database: ia.database,
        name: ia.name
      }
    )
    //if timer exist, clear it
    const timer = timerMap.get(id)
    if (timer) {
      if (timer.timer) {
        clearTimeout(timer.timer)
      }
      if (timer.taskId) {
        timer.socket.stopPeriodSend?.(timer.taskId)
      }
      timer.socket.close()
      timerMap.delete(id)
    }
    let taskId: string | undefined
    let newTimer: NodeJS.Timeout | undefined
    // Link raw bytes to signals before the first tick so interval and hardware periods match.
    const dataSent: Buffer | null = linkedPayload(ia)
    if (socket.startPeriodSend) {
      const initMsg: CanMessage = {
        id: parseInt(ia.id, 16),
        name: ia.name,
        database: ia.database,
        msgType: {
          idType: ia.type.includes('e') ? CAN_ID_TYPE.EXTENDED : CAN_ID_TYPE.STANDARD,
          brs: ia.brs || false,
          canfd: fd,
          remote: ia.remote || false
        },
        data: dataSent,
        dir: 'OUT'
      }
      taskId = socket.startPeriodSend(initMsg, ia.trigger.period || 10)
    } else {
      newTimer = setInterval(() => {
        send(id)
      }, ia.trigger.period || 10)
    }

    //create new timer

    timerMap.set(id, {
      socket: socket,
      period: ia.trigger.period || 10,
      timer: newTimer,
      taskId: taskId,
      ia: ia,
      data: dataSent
    })
  } else {
    sysLog.error(`can device not found`)
  }
})
ipcMain.on('ipc-stop-can-period', (event, ...arg) => {
  const id = arg[0] as string
  const timer = timerMap.get(id)
  if (timer) {
    if (timer.timer) {
      clearTimeout(timer.timer)
    }
    if (timer.taskId) {
      timer.socket.stopPeriodSend?.(timer.taskId)
    }
    timer.socket.close()
    timerMap.delete(id)
  }
})

ipcMain.on('ipc-update-lin-signals', (event, ...arg) => {
  const dbIndex = arg[0] as string
  const signalName = arg[1] as string
  const value = arg[2] as any
  const db = global.dataSet.database.lin[dbIndex]
  if (db) {
    updateLinSignalVal(db, signalName, value)
  }
})

ipcMain.handle('ipc-send-someip', async (event, ...arg) => {
  const ia = arg[0] as SomeipAction

  const base = someipMap.get(ia.channel) as VSomeIP_Client
  if (base) {
    const op = ia.someipOp ?? 'send'
    if (op === 'subscribe') {
      const eg = ia.eventGroupId != null && ia.eventGroupId !== '' ? Number(ia.eventGroupId) : NaN
      if (!Number.isFinite(eg)) {
        throw new Error('Subscribe requires a valid eventGroupId')
      }
      await base.subscribeToEvent(
        Number(ia.serviceId),
        Number(ia.instanceId),
        eg,
        Number(ia.methodId),
        Number(ia.major || 0),
        Number(ia.responseTimeout || 1000),
        ia.someipEventType != null && Number.isFinite(Number(ia.someipEventType))
          ? Number(ia.someipEventType)
          : 2
      )
      return { ok: true }
    }
    if (op === 'unsubscribe') {
      const eg = ia.eventGroupId != null && ia.eventGroupId !== '' ? Number(ia.eventGroupId) : NaN
      if (!Number.isFinite(eg)) {
        throw new Error('Unsubscribe requires a valid eventGroupId')
      }
      await base.unsubscribeFromEvent(
        Number(ia.serviceId),
        Number(ia.instanceId),
        eg,
        Number(ia.methodId),
        Number(ia.major || 0),
        Number(ia.responseTimeout || 1000)
      )
      return { ok: true }
    }

    const msg: SomeipMessage = {
      service: Number(ia.serviceId),
      instance: Number(ia.instanceId),
      method: Number(ia.methodId),
      payload: getParamBuffer(ia.params),
      messageType: ia.messageType,
      client: 0,
      session: 0,
      returnCode: 0,
      protocolVersion: ia.protocolVersion != undefined ? Number(ia.protocolVersion) : 1,
      interfaceVersion: ia.interfaceVersion != undefined ? Number(ia.interfaceVersion) : 0,
      ts: 0,
      reliable: ia.reliable,
      sending: true
    }
    const skipRequest =
      ia.messageType === SomeipMessageType.NOTIFICATION ||
      ia.messageType === SomeipMessageType.NOTIFICATION_ACK
    if (!skipRequest) {
      await base.requestService(
        Number(ia.serviceId),
        Number(ia.instanceId),
        Number(ia.major || 0),
        Number(ia.minor || 0),
        1000
      )
    }
    if (ia.messageType === SomeipMessageType.REQUEST) {
      return await base.sendRequestAndWaitResponse(msg, Number(ia.responseTimeout || 1000))
    } else {
      await base.sendRequest(msg)
      return null
    }
  } else {
    const errMsg = `someip device not found: ${ia.channel || 'unknown channel'}`
    sysLog.error(errMsg)
    throw new Error(errMsg)
  }
})

ipcMain.on('ipc-send-someip-period', async (event, ...arg) => {
  const id = arg[0] as string
  const ia = arg[1] as SomeipAction
  const base = someipMap.get(ia.channel) as VSomeIP_Client
  if (!base) {
    sysLog.error(`someip device not found: ${ia.channel || 'unknown channel'}`)
    return
  }
  const op = ia.someipOp ?? 'send'
  if (op !== 'send') {
    return
  }

  const msg: SomeipMessage = {
    service: Number(ia.serviceId),
    instance: Number(ia.instanceId),
    method: Number(ia.methodId),
    payload: getParamBuffer(ia.params),
    messageType: ia.messageType,
    client: 0,
    session: 0,
    returnCode: 0,
    protocolVersion: ia.protocolVersion != undefined ? Number(ia.protocolVersion) : 1,
    interfaceVersion: ia.interfaceVersion != undefined ? Number(ia.interfaceVersion) : 0,
    ts: 0,
    reliable: ia.reliable,
    sending: true
  }

  const asNotify =
    ia.messageType === SomeipMessageType.NOTIFICATION ||
    ia.messageType === SomeipMessageType.NOTIFICATION_ACK

  try {
    if (!asNotify) {
      await base.requestService(
        Number(ia.serviceId),
        Number(ia.instanceId),
        Number(ia.major || 0),
        Number(ia.minor || 0),
        1000
      )
    }
    await base.startPeriodicMessage(id, msg, Number(ia.trigger.period || 10), asNotify, false)
    someipPeriodMap.set(id, { clientKey: ia.channel })
  } catch (e: any) {
    sysLog.error(`start someip periodic failed (${id}): ${e?.message || e}`)
  }
})

ipcMain.on('ipc-update-someip-period', async (event, ...arg) => {
  const id = arg[0] as string
  const ia = arg[1] as SomeipAction
  const rec = someipPeriodMap.get(id)
  const key = ia.channel || rec?.clientKey
  const base = key ? (someipMap.get(key) as VSomeIP_Client) : undefined
  if (!base) return
  const op = ia.someipOp ?? 'send'
  if (op !== 'send') return

  const msg: SomeipMessage = {
    service: Number(ia.serviceId),
    instance: Number(ia.instanceId),
    method: Number(ia.methodId),
    payload: getParamBuffer(ia.params),
    messageType: ia.messageType,
    client: 0,
    session: 0,
    returnCode: 0,
    protocolVersion: ia.protocolVersion != undefined ? Number(ia.protocolVersion) : 1,
    interfaceVersion: ia.interfaceVersion != undefined ? Number(ia.interfaceVersion) : 0,
    ts: 0,
    reliable: ia.reliable,
    sending: true
  }

  const asNotify =
    ia.messageType === SomeipMessageType.NOTIFICATION ||
    ia.messageType === SomeipMessageType.NOTIFICATION_ACK
  try {
    await base.updatePeriodicMessage(id, msg, asNotify, false)
  } catch {
    // ignore update failures when periodic task has already been stopped
  }
})

ipcMain.on('ipc-stop-someip-period', async (event, ...arg) => {
  const id = arg[0] as string
  const rec = someipPeriodMap.get(id)
  if (!rec) return
  const base = someipMap.get(rec.clientKey) as VSomeIP_Client
  try {
    if (base) {
      await base.stopPeriodicMessage(id)
    }
  } finally {
    someipPeriodMap.delete(id)
  }
})

// Parse BLF/ASC trace file for drag-and-drop viewing (paginated API)
type TraceFileFrame = {
  channel: number
  ts: number
  id: number
  dir: string
  msgType: { idType: string; brs: boolean; canfd: boolean; remote: boolean; esi?: boolean }
  dlc?: number
  data: number[]
  isError?: boolean
}

const traceFileSessions = new Map<
  string,
  { frames: TraceFileFrame[]; channels: number[]; measurementStartTimeMs: number }
>()
let traceSessionCounter = 0

ipcMain.handle(
  'ipc-trace-file-open',
  async (
    _event,
    filePath: string
  ): Promise<{
    sessionId: string
    totalFrames: number
    channels: number[]
    measurementStartTimeMs: number
    skippedSymbolicFrames: number
  }> => {
    const ext = path.extname(filePath).toLowerCase()
    let reader: ReplayReader
    if (ext === '.blf') {
      reader = new BlfReader(filePath, 0)
    } else if (ext === '.asc') {
      reader = new AscReader(filePath, 0)
    } else {
      throw new Error(`Unsupported file format: ${ext}`)
    }

    reader.init()
    const frames: TraceFileFrame[] = []
    const channelSet = new Set<number>()

    let frame = await reader.readFrame()
    while (frame) {
      channelSet.add(frame.channel)
      frames.push({
        channel: frame.channel,
        ts: frame.ts,
        id: frame.id,
        dir: frame.dir,
        msgType: {
          idType: frame.msgType.idType,
          brs: frame.msgType.brs,
          canfd: frame.msgType.canfd,
          remote: frame.msgType.remote,
          esi: frame.msgType.esi
        },
        dlc: frame.dlc,
        data: Array.from(frame.data),
        isError: frame.isError
      })
      frame = await reader.readFrame()
    }

    const measurementStartTimeMs = reader.measurementStartTimeMs ?? 0
    const skippedSymbolicFrames = reader.skippedSymbolicFrames ?? 0
    reader.close()

    const sessionId = `trace-${++traceSessionCounter}`
    const channels = Array.from(channelSet).sort((a, b) => a - b)
    traceFileSessions.set(sessionId, { frames, channels, measurementStartTimeMs })

    return {
      sessionId,
      totalFrames: frames.length,
      channels,
      measurementStartTimeMs,
      skippedSymbolicFrames
    }
  }
)

ipcMain.handle(
  'ipc-trace-file-page',
  async (
    _event,
    sessionId: string,
    page: number,
    pageSize: number
  ): Promise<{ frames: TraceFileFrame[]; totalFrames: number; prevLastTs: number }> => {
    const session = traceFileSessions.get(sessionId)
    if (!session) throw new Error('Session not found')

    const start = page * pageSize
    const end = Math.min(start + pageSize, session.frames.length)
    const prevLastTs = start > 0 ? session.frames[start - 1].ts : -1
    return {
      frames: session.frames.slice(start, end),
      totalFrames: session.frames.length,
      prevLastTs
    }
  }
)

// Export every frame of an opened trace file, keeping its channels and measurement start
ipcMain.handle('ipc-trace-file-export-asc', async (_event, sessionId: string): Promise<string> => {
  const session = traceFileSessions.get(sessionId)
  if (!session) throw new Error('Session not found')

  const start = session.measurementStartTimeMs > 0 ? session.measurementStartTimeMs : Date.now()
  const lines = [formatAscHeader(new Date(start))]
  for (const frame of session.frames) {
    const seconds = frame.ts / 1000_000
    if (frame.isError) {
      lines.push(formatCanError(frame.channel, seconds))
    } else {
      const msg = { ...frame, data: Buffer.from(frame.data) } as CanMessage
      lines.push(formatCanMessage(msg, frame.channel, seconds))
    }
  }
  lines.push(ASC_END, '')
  return lines.join(ASC_EOL)
})

ipcMain.handle('ipc-trace-file-close', async (_event, sessionId: string) => {
  traceFileSessions.delete(sessionId)
})
