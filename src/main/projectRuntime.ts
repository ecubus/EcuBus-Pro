import fs from 'fs'
import path from 'path'
import { cloneDeep } from 'lodash'
import { IntervalHistogram, monitorEventLoopDelay } from 'perf_hooks'
import type { DataSet, LogItem, VarItem } from 'src/preload/data'
import {
  panelStartValues,
  storeVariableValues
} from 'src/renderer/src/views/uds/panel/free/variableStart'
import { CanBase } from './docan/base'
import { openCanDevice } from './docan/can'
import { CAN_TP, TpError } from './docan/cantp'
import { findService, UDSTesterMain } from './docan/uds'
import { DOIP } from './doip'
import { openLinDevice } from './dolin'
import LinBase from './dolin/base'
import { LIN_TP, TpError as LinTpError } from './dolin/lintp'
import {
  addDeviceTransport,
  removeAllDeviceTransportsAsync,
  removeDeviceTransportAsync,
  UdsLOG,
  VarLOG
} from './log'
import { NodeClass } from './nodeItem'
import { createPwmDevice, PwmBase } from './pwm'
import { openSerialDevice, SerialBase } from './serial'
import { formatError, getTsUs, swapAddr } from './share/can'
import type { EthBaseInfo } from './share/doip'
import { LinMode } from './share/lin'
import { resolveLogSelection } from './share/logFile'
import { isRunnableScriptNode } from './share/nodeEnable'
import { getAllSysVar } from './share/sysVar'
import type { TesterInfo } from './share/tester'
import { getTxPdu, type UdsDevice } from './share/uds'
import { normalizeXcpProject } from './share/xcpConfig'
import { waitForStart } from './startCancellation'
import ascTransport from './transport/asc'
import blfTransport from './transport/blf'
import { resolveLogFilePath } from './transport/filePath'
import {
  generateConfigFile,
  startRouterCounter,
  stopRouterCounter,
  VSomeIP_Client
} from './vsomeip'

export interface ProjectRuntimeStartOptions {
  signal?: AbortSignal
  applyPanelStartValues?: boolean
  onDeviceFatalError?: (message: string) => void
}

/**
 * Normalize project dataset fields, apply panel start values when requested,
 * and initialize `global.dataSet` and `global.vars` (user variables with full
 * dotted names plus system variables). Shared by GUI and CLI so both see
 * identical initial variable state.
 */
export function prepareProjectVars(
  data: DataSet,
  options: { applyPanelStartValues?: boolean } = {}
): DataSet {
  data.devices = data.devices || {}
  data.tester = data.tester || {}
  data.nodes = data.nodes || {}
  data.vars = data.vars || {}
  data.logs = data.logs || {}
  data.panels = data.panels || {}
  data.database = data.database || { can: {}, lin: {}, orti: {} }
  data.database.can = data.database.can || {}
  data.database.lin = data.database.lin || {}
  data.database.orti = data.database.orti || {}

  if (data.xcp !== undefined) {
    data.xcp = normalizeXcpProject(data.xcp)
  }

  if (options.applyPanelStartValues) {
    storeVariableValues(data.vars, panelStartValues(data.panels, data.vars))
  }

  global.dataSet = data
  global.vars = {}

  const vars: Record<string, VarItem> = cloneDeep(data.vars)
  const sysVars = getAllSysVar(data.devices, data.tester, data.database.orti)
  for (const v of Object.values(sysVars)) {
    vars[v.id] = cloneDeep(v)
  }

  for (const key of Object.keys(vars)) {
    const v = vars[key]
    if (v.value) {
      const parentName: string[] = []
      let currentVar = v
      while (currentVar.parentId) {
        const parent = vars[currentVar.parentId]
        if (parent) {
          parentName.unshift(parent.name)
          currentVar = parent
        } else {
          break
        }
      }
      parentName.push(v.name)
      v.name = parentName.join('.')
    }
    global.vars[key] = v
  }

  return data
}

/**
 * Attach file loggers after prepareProjectVars and before opening hardware.
 * Each logger only receives its selected devices and matching record types.
 */
export function startProjectFileLogs(
  logs: Record<string, LogItem> | undefined,
  projectPath: string,
  projectName: string
): string[] {
  const ids: string[] = []
  if (!logs) return ids

  const parsedProjectName = path.parse(projectName).name
  for (const log of Object.values(logs)) {
    if (log.disabled) continue
    if (log.type == 'file' && (log.format == 'asc' || log.format == 'blf')) {
      const { channels, methods, ignoredDevices, ignoredMethods, hasRecordType } =
        resolveLogSelection(log, global.dataSet?.devices ?? {})
      const issues: string[] = []
      if (!hasRecordType) {
        issues.push(log.format === 'blf' ? 'Select CAN for BLF' : 'Select CAN or LIN for ASC')
      }
      if (!channels.length && !ignoredDevices.length) issues.push('No devices connected')
      if (hasRecordType && ignoredDevices.length) {
        issues.push(`Missing or incompatible devices: ${ignoredDevices.join(', ')}`)
      }
      if (log.channel?.length && ignoredMethods.length) {
        issues.push(`Unmatched record types: ${ignoredMethods.join(', ')}`)
      }
      if (issues.length) {
        const action = channels.length ? 'Ignoring invalid selections for' : 'Skipping'
        sysLog.warn(`${action} logger "${log.name}". ${issues.join('. ')}.`)
      }
      if (!channels.length) continue

      const configuredPath = path.isAbsolute(log.path) ? log.path : path.join(projectPath, log.path)
      const logFilePath = resolveLogFilePath(configuredPath, log.format, {
        loggerName: log.name,
        projectName: parsedProjectName
      })
      fs.mkdirSync(path.dirname(logFilePath), { recursive: true })

      const id =
        log.format === 'blf'
          ? addDeviceTransport(() => blfTransport(logFilePath, channels, methods, log.compression))
          : addDeviceTransport(() => ascTransport(logFilePath, channels, methods))

      ids.push(id)
    }
  }
  return ids
}

/**
 * Set up CAN-TP (including TesterPresent), DoIP, and LIN-TP monitors for all
 * configured testers. Shared by GUI and CLI.
 */
export function setupProjectTesters(
  testers: Record<string, TesterInfo> | undefined,
  projectPath: string,
  devices: {
    canBaseMap: Map<string, CanBase>
    linBaseMap: Map<string, LinBase>
    ethBaseMap: Map<string, EthBaseInfo>
  }
): {
  cantps: { close: () => void }[]
  doips: DOIP[]
} {
  const cantps: { close: () => void }[] = []
  const doips: DOIP[] = []
  if (!testers) return { cantps, doips }

  for (const tester of Object.values(testers)) {
    if (tester.type == 'can') {
      for (const val of devices.canBaseMap.values()) {
        const cantp = new CAN_TP(val)
        for (const [index, addr] of tester.address.entries()) {
          if (addr.type == 'can' && addr.canAddr) {
            const id = cantp.getReadId(addr.canAddr, true)
            cantp.event.on(id, (data) => {
              if (!(data instanceof TpError)) {
                const log = new UdsLOG(tester.name, val.info.name)
                const item = findService(tester, data.data, true)
                if (item) {
                  log.sent(tester.id, item, data.ts, data.data)
                }
                log.close()
              }
            })
            if (index == 0) {
              const idR = cantp.getReadId(swapAddr(addr.canAddr), true)
              cantp.event.on(idR, (data) => {
                if (!(data instanceof TpError)) {
                  const log = new UdsLOG(tester.name, val.info.name)
                  const item = findService(tester, data.data, false)
                  if (item) {
                    log.recv(tester.id, item, data.ts, data.data)
                  }
                  log.close()
                }
              })
            }
          }
        }
        if (cantp.rxBaseHandleExist.size > 0) {
          cantps.push(cantp)
          if (
            tester.udsTime.testerPresentEnable &&
            tester.udsTime.testerPresentAddrIndex != undefined
          ) {
            const addr = tester.address[tester.udsTime.testerPresentAddrIndex]
            if (addr && addr.canAddr) {
              let data = Buffer.from([0x3e, 0x00])
              if (tester.udsTime.testerPresentSpecialService) {
                const service = tester.allServiceList['0x3E']?.find(
                  (e) => e.id == tester.udsTime.testerPresentSpecialService
                )
                if (service) {
                  data = getTxPdu(service)
                }
              }
              const taddr = addr.canAddr
              cantp.setOption('testerPresent', {
                addr: taddr,
                timeout: tester.udsTime.s3Time,
                action: () => {
                  return cantp.writeTp(taddr, data)
                },
                tester: tester
              })
            }
          }
        } else {
          cantp.close()
        }
      }
    } else if (tester.type == 'eth') {
      for (const val of devices.ethBaseMap.values()) {
        const doip = new DOIP(val, tester, projectPath)
        doips.push(doip)
      }
    } else if (tester.type == 'lin') {
      for (const val of devices.linBaseMap.values()) {
        const lintp = new LIN_TP(val)
        for (const addr of tester.address) {
          if (addr.type == 'lin' && addr.linAddr) {
            const id = lintp.getReadId(LinMode.MASTER, addr.linAddr)
            lintp.event.on(id, (data) => {
              if (!(data instanceof LinTpError)) {
                const log = new UdsLOG(tester.name, val.info.name)
                const item = findService(tester, data.data, true)
                if (item) {
                  log.sent(tester.id, item, data.ts, data.data)
                }
                log.close()
              }
            })
            const idR = lintp.getReadId(LinMode.SLAVE, addr.linAddr)
            lintp.event.on(idR, (data) => {
              if (!(data instanceof LinTpError)) {
                const log = new UdsLOG(tester.name, val.info.name)
                const item = findService(tester, data.data, false)
                if (item) {
                  log.recv(tester.id, item, data.ts, data.data)
                }
                log.close()
              }
            })
          }
        }
        if (lintp.rxBaseHandleExist.size > 0) {
          cantps.push(lintp)
        } else {
          lintp.close()
        }
      }
    }
  }

  return { cantps, doips }
}

/**
 * Headless project runtime that mirrors GUI globalStart/globalStop behavior:
 * - Prepares project variables (including panel start values)
 * - Opens all configured devices (CAN, ETH, LIN, PWM, Serial, SOME/IP)
 * - Sets up CAN-TP (with TesterPresent), DoIP (with projectPath), and LIN-TP
 * - Attaches project file loggers (ASC/BLF)
 * - Starts all enabled script nodes and keeps `varEvent` / `keyEvent` live
 * - Updates periodic BusLoad and EventLoopDelay system variables
 * - Gracefully shuts down script nodes (`closeAsync` -> `Util.End`) before
 *   closing hardware devices and flushing log files
 */
export class ProjectRuntime {
  canBaseMap = new Map<string, CanBase>()
  ethBaseMap = new Map<string, EthBaseInfo>()
  linBaseMap = new Map<string, LinBase>()
  pwmBaseMap = new Map<string, PwmBase>()
  serialBaseMap = new Map<string, SerialBase>()
  someipMap = new Map<string, VSomeIP_Client>()
  cantps: { close: () => void }[] = []
  doips: DOIP[] = []
  scriptNodes: NodeClass[] = []
  private fileLogIds: string[] = []
  private routerInit = false
  private monitor?: IntervalHistogram
  private statsTimer?: NodeJS.Timeout
  private statsVarLog?: VarLOG
  private stopPromise?: Promise<void>

  constructor(
    public readonly projectPath: string,
    public readonly projectName: string,
    public readonly data: DataSet
  ) {}

  async start(options: ProjectRuntimeStartOptions = {}): Promise<void> {
    const { signal, applyPanelStartValues = true, onDeviceFatalError } = options
    signal?.throwIfAborted()

    prepareProjectVars(this.data, { applyPanelStartValues })
    const varLog = new VarLOG()
    this.statsVarLog = varLog
    const periodTaskList: ((diffMs: number, currentTs: number) => void)[] = []

    const handleFatal = (msg: string) => {
      sysLog.error(msg)
      onDeviceFatalError?.(msg)
    }

    try {
      this.fileLogIds = startProjectFileLogs(this.data.logs, this.projectPath, this.projectName)

      global.deviceIndexMap.clear()
      let cntIndex = 1
      for (const key in this.data.devices) {
        signal?.throwIfAborted()
        const device = this.data.devices[key]
        global.deviceIndexMap.set(key, cntIndex++)

        if (device.type == 'can' && device.canDevice) {
          const canDevice = device.canDevice
          const canBase = openCanDevice(canDevice)
          if (canBase?.ready) {
            try {
              await waitForStart(canBase.ready, signal)
              signal?.throwIfAborted()
            } catch (error) {
              canBase.close()
              throw error
            }
          }
          sysLog.info(`start can device ${canDevice.vendor}-${canDevice.handle} success`)
          if (canBase) {
            canBase.event.on('close', (errMsg: any) => {
              canBase.event.removeAllListeners()
              if (errMsg) {
                handleFatal(`${canDevice.vendor}-${canDevice.handle} error: ${errMsg}`)
              }
            })
            this.canBaseMap.set(key, canBase)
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
          this.ethBaseMap.set(key, device.ethDevice)
        } else if (device.type == 'lin' && device.linDevice) {
          const linDevice = device.linDevice
          const linBase = openLinDevice(linDevice)
          sysLog.info(`start lin device ${linDevice.vendor}-${linDevice.device.handle} success`)
          if (linBase) {
            linBase.event.on('close', (errMsg) => {
              linBase.event.removeAllListeners()
              if (errMsg) {
                handleFatal(`${linDevice.vendor}-${linDevice.device.handle} error: ${errMsg}`)
              }
            })
            this.linBaseMap.set(key, linBase)
          }
        } else if (device.type == 'pwm' && device.pwmDevice) {
          const pwmDevice = device.pwmDevice
          const pwmBase = createPwmDevice(pwmDevice)
          sysLog.info(`start pwm device ${pwmDevice.vendor}-${pwmDevice.device.handle} success`)
          if (pwmBase) {
            pwmBase.event.on('close', (errMsg) => {
              pwmBase.event.removeAllListeners()
              if (errMsg) {
                handleFatal(`${pwmDevice.vendor}-${pwmDevice.device.handle} error: ${errMsg}`)
              }
            })
            this.pwmBaseMap.set(key, pwmBase)
          }
        } else if (device.type == 'serial' && device.serialDevice) {
          const serialDevice = device.serialDevice
          const serialBase = await waitForStart(
            openSerialDevice(serialDevice, () =>
              handleFatal(`${serialDevice.vendor}-${serialDevice.device.handle} closed`)
            ).then(async (base) => {
              if (signal?.aborted) await base.close()
              return base
            }),
            signal
          )
          signal?.throwIfAborted()
          this.serialBaseMap.set(key, serialBase)
        } else if (device.type == 'someip' && device.someipDevice) {
          const val = device.someipDevice
          const file = await waitForStart(
            generateConfigFile(val, this.projectPath, this.data.devices),
            signal
          )
          signal?.throwIfAborted()
          if (!this.routerInit) {
            try {
              await waitForStart(startRouterCounter(file), signal)
              signal?.throwIfAborted()
            } catch (error) {
              stopRouterCounter()
              throw error
            }
            this.routerInit = true
          }
          const client = new VSomeIP_Client(val.name, file, val)
          client.init()
          this.someipMap.set(key, client)
        }
      }

      const { cantps, doips } = setupProjectTesters(this.data.tester, this.projectPath, {
        canBaseMap: this.canBaseMap,
        linBaseMap: this.linBaseMap,
        ethBaseMap: this.ethBaseMap
      })
      this.cantps = cantps
      this.doips = doips

      // Match GUI: set startTs before script nodes execute Util.Init
      global.startTs = getTsUs()

      for (const node of Object.values(this.data.nodes)) {
        signal?.throwIfAborted()
        if (!isRunnableScriptNode(node)) {
          if (!node.isTest && node.disabled) {
            sysLog.info(`skip disabled node ${node.name}`)
          }
          continue
        }
        let scriptNode: NodeClass | undefined
        try {
          scriptNode = new NodeClass(node, this.projectPath, this.projectName)
          scriptNode.init(
            node,
            this.canBaseMap,
            this.linBaseMap,
            this.doips,
            this.ethBaseMap,
            this.pwmBaseMap,
            this.someipMap,
            this.serialBaseMap,
            this.data.tester
          )
          await waitForStart(scriptNode.start(undefined, signal), signal)
          signal?.throwIfAborted()
          this.scriptNodes.push(scriptNode)
          sysLog.info(`start node ${node.name}`)
        } catch (err: any) {
          if (!signal?.aborted) {
            if (scriptNode?.log) {
              scriptNode.log.systemMsg(formatError(err), 0, 'error')
            } else {
              sysLog.error(`node ${node.name}: ${formatError(err)}`)
            }
          }
          scriptNode?.close()
          signal?.throwIfAborted()
        }
      }

      this.canBaseMap.forEach((base) => {
        base.resetStartTs?.()
      })

      this.monitor = monitorEventLoopDelay({ resolution: 100 })
      this.monitor.enable()
      periodTaskList.push((_diffMs, currentTs) => {
        if (!this.monitor) return
        varLog.setVarByKeyBatch(
          [
            {
              key: 'EventLoopDelay.min',
              value: Number(((this.monitor.min - 100000000) / 1000000).toFixed(2))
            },
            {
              key: 'EventLoopDelay.max',
              value: Number(((this.monitor.max - 100000000) / 1000000).toFixed(2))
            },
            {
              key: 'EventLoopDelay.avg',
              value: Number(((this.monitor.mean - 100000000) / 1000000).toFixed(2))
            }
          ],
          currentTs
        )
      })

      if (periodTaskList.length > 0) {
        const statsStartTs = getTsUs()
        let lastTs = statsStartTs
        this.statsTimer = setInterval(() => {
          const now = getTsUs()
          const diff = (now - lastTs) / 1000
          periodTaskList.forEach((task) => {
            task(diff, now - statsStartTs)
          })
          lastTs = now
        }, 200)
        this.statsTimer.unref?.()
      }
    } catch (err) {
      await this.stop()
      throw err
    }
  }

  /**
   * Run a UDS sequence on the configured tester target device (CAN, ETH/DoIP, or LIN),
   * matching GUI `ipc-run-sequence`.
   */
  async runSequence(
    tester: TesterInfo,
    device: UdsDevice,
    seqIndex: number,
    cycle = 1
  ): Promise<void> {
    const uds = new UDSTesterMain(
      {
        projectPath: this.projectPath,
        projectName: this.projectName
      },
      tester,
      device
    )
    try {
      if (device.type == 'can' && device.canDevice) {
        const canBase = this.canBaseMap.get(device.canDevice.id)
        if (!canBase) {
          throw new Error(
            `can device ${device.canDevice.vendor}-${device.canDevice.handle} not found`
          )
        }
        uds.setCanBase(canBase)
        await uds.runSequence(seqIndex, cycle)
      } else if (device.type == 'eth' && device.ethDevice) {
        const doip = this.doips.find((e) => e.base.id == device.ethDevice!.id)
        if (!doip) {
          throw new Error(
            `eth device ${device.ethDevice.vendor}-${device.ethDevice.device.handle} not found`
          )
        }
        uds.setDoip(doip)
        await uds.runSequence(seqIndex, cycle)
      } else if (device.type == 'lin' && device.linDevice) {
        const linBase = this.linBaseMap.get(device.linDevice.id)
        if (!linBase) {
          throw new Error(
            `lin device ${device.linDevice.vendor}-${device.linDevice.device.handle} not found`
          )
        }
        uds.setLinBase(linBase)
        await uds.runSequence(seqIndex, cycle)
      } else {
        throw new Error(`unsupported device type ${device.type}`)
      }
    } finally {
      uds.close()
    }
  }

  async stop(): Promise<void> {
    if (this.stopPromise) {
      return this.stopPromise
    }
    this.stopPromise = (async () => {
      if (this.statsTimer) {
        clearInterval(this.statsTimer)
        this.statsTimer = undefined
      }
      this.monitor?.disable()
      this.monitor = undefined

      // Gracefully close all script nodes before closing devices so Util.End() and active loggers finish cleanly.
      const nodesToClose = this.scriptNodes.splice(0, this.scriptNodes.length)
      await Promise.allSettled(
        nodesToClose.map(async (node) => {
          try {
            await node.closeAsync()
          } catch (err: any) {
            sysLog.error(formatError(err))
          }
        })
      )

      for (const tp of this.cantps.splice(0, this.cantps.length)) {
        try {
          tp.close()
        } catch (err: any) {
          sysLog.error(formatError(err))
        }
      }
      for (const doip of this.doips.splice(0, this.doips.length)) {
        try {
          doip.close()
        } catch (err: any) {
          sysLog.error(formatError(err))
        }
      }

      for (const canBase of this.canBaseMap.values()) {
        await canBase.close()
      }
      this.canBaseMap.clear()

      for (const linBase of this.linBaseMap.values()) {
        linBase.stopSch()
        await linBase.close()
      }
      this.linBaseMap.clear()

      this.ethBaseMap.clear()

      for (const pwmBase of this.pwmBaseMap.values()) {
        await pwmBase.close()
      }
      this.pwmBaseMap.clear()

      for (const serialBase of this.serialBaseMap.values()) {
        await serialBase.close()
      }
      this.serialBaseMap.clear()

      for (const someipBase of this.someipMap.values()) {
        await someipBase.stop()
      }
      this.someipMap.clear()

      if (this.routerInit) {
        stopRouterCounter()
        this.routerInit = false
      }

      this.statsVarLog?.close()
      this.statsVarLog = undefined

      const logIds = this.fileLogIds.splice(0, this.fileLogIds.length)
      await Promise.allSettled(logIds.map((id) => removeDeviceTransportAsync(id)))
      await removeAllDeviceTransportsAsync()
    })().finally(() => {
      this.stopPromise = undefined
    })
    return this.stopPromise
  }
}
