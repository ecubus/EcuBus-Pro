import { assign, cloneDeep } from 'lodash'
import { ServiceItem } from './share/uds'
import { Worker } from 'worker_threads'
import { UdsLOG } from './log'
import { TesterInfo } from './share/tester'
import { CanMessage, formatError } from './share/can'
import { VinInfo } from './share/doip'
import { LinMsg } from './share/lin'
import { SerialMessage } from './share/serial'
import reportPath from '../../resources/lib/js/report.js?asset&asarUnpack'
import { pathToFileURL } from 'node:url'
import { TestEvent } from 'node:test/reporters'
import { UdsAddress } from './share/uds'
import { SomeipMessage } from 'nodeCan/someip'
import { VsomeipAvailabilityInfo } from './share/someip'
import type { A2lSymbolQuery } from './share/a2l'
import type { XcpInlineAddr } from './share/xcpConfig'
import type { VarUpdateItem } from './global'
import { error } from 'electron-log'
import fs from 'fs'

type HandlerMap = {
  output: (data: any) => Promise<number>
  sendDiag: (data: {
    device?: string
    address?: string
    service: ServiceItem
    isReq: boolean
    testerName: string
  }) => Promise<number>
  setSignal: (data: { signal: string; value: number | number[] }) => void
  varApi: (
    data:
      | { method: 'setVar'; name: string; value: number | number[] | string }
      | { method: 'setVars'; vars: Array<{ name: string; value: number | number[] | string }> }
  ) => void
  runUdsSeq: (data: { name: string; device?: string; progressId?: number }) => void
  stopUdsSeq: (data: { name: string; device?: string }) => void
  linApi: (
    data: linApiStartSch | linApiStopSch | linApiPowerCtrl | linApiBaudRateCtrl
  ) => void | Promise<number> | Promise<void>
  pwmApi: (data: pwmApiSetDuty) => void
  canApi: (data: any) => Promise<any>
  xcpApi: (data: XcpApiCall) => Promise<any>
  pluginEvent: (data: { name: string; data: any }) => void
  serialApi: (data: SerialApi) => Promise<number>
  someipApi: (data: SomeipApiCall) => Promise<any>
  logApi: (data: LogApiCall) => Promise<any>
}

/** Device-bound serial write request from a script node to {@link NodeClass.serialApi}. */
export type SerialApi = {
  method: 'write'
  /** Device name to write to; defaults to the node's first serial channel */
  device?: string
  data: number[]
}
export type pwmApiSetDuty = {
  method: 'setDuty'
  device?: string
  duty: number
}
export type linApiStartSch = {
  method: 'startSch'
  device?: string
  schName: string
  activeCtrl?: boolean[]
  slot?: number
}

export type linApiPowerCtrl = {
  method: 'powerCtrl'
  device?: string
  power: boolean
}
export type linApiStopSch = {
  method: 'stopSch'
  device?: string
}
export type linApiBaudRateCtrl = {
  method: 'baudRateCtrl'
  device?: string
  lincableCustomBaudRatePrescale: number
  lincableCustomBaudRateBitMap: number
}

/** Payload from worker SOME/IP script helpers to {@link NodeClass.someipApi}. */
export type SomeipApiCall =
  | {
      op: 'request'
      channel?: string
      msg: SomeipMessage
      major?: number
      minor?: number
      timeout: number
    }
  | {
      op: 'requestNoReturn'
      channel?: string
      msg: SomeipMessage
      major?: number
      minor?: number
    }
  | {
      op: 'notify'
      channel?: string
      msg: SomeipMessage
    }
  | {
      op: 'subscribe'
      channel?: string
      service: number
      instance: number
      eventgroup: number
      event: number
      major?: number
      timeout: number
      eventType: number
    }
  | {
      op: 'unsubscribe'
      channel?: string
      service: number
      instance: number
      eventgroup: number
      event?: number
      major?: number
      timeout: number
    }

/** Payload from worker log script helpers to {@link NodeClass.logApi}. */
export type LogApiCall =
  | {
      op: 'start'
      path: string
      format?: 'asc' | 'blf'
      devices?: string[]
      can?: boolean
      lin?: boolean
      compression?: number
    }
  | {
      op: 'stop'
      id: string
    }
  | {
      op: 'stopAll'
    }

/** Payload from worker XCP script helpers to {@link NodeClass.xcpApi}. */
export type XcpApiCall =
  | {
      op: 'createConnection'
      /** Saved connection name. */
      name?: string
      /** Inline CAN / UDP / TCP address. */
      addr?: XcpInlineAddr
      /** CAN device name override. */
      device?: string
    }
  | {
      op: 'closeConnection'
      handle: string
    }
  | {
      op: 'command'
      handle: string
      method: string
      args?: unknown[]
    }
  | {
      op: 'getA2lSummary'
      target: string
      strict?: boolean
    }
  | {
      op: 'getA2l'
      target: string
      moduleName?: string
      strict?: boolean
    }
  | {
      op: 'getA2lSymbol'
      target: string
      name: string
      moduleName?: string
      strict?: boolean
    }
  | {
      op: 'queryA2lSymbols'
      target: string
      filter?: A2lSymbolQuery
      strict?: boolean
    }
  | {
      op: 'getA2lIfData'
      target: string
      moduleName?: string
      strict?: boolean
    }

type EventHandlerMap = {
  [K in keyof HandlerMap]: HandlerMap[K]
}

export interface TestData {
  event: boolean
  eventData: TestEvent
  data: {
    label: string
    message: {
      method: string
    }
  }
}

export default class UdsTester {
  worker: Worker
  selfStop = false
  private stopping = false
  log: UdsLOG
  testEvents: TestEvent[] = []
  getInfoPromise?: { resolve: (v: any[]) => void; reject: (e: any) => void }
  serviceMap: Record<string, ServiceItem> = {}
  ts = 0
  private cb: any
  private varCb: any
  private readyForEvents = false
  private pendingVarUpdates: Array<VarUpdateItem | VarUpdateItem[]> = []
  methods: string[] = []
  eventHandlerMap: Partial<EventHandlerMap> = {}
  /** Invoked when the worker crashes or exits unexpectedly so the owner can release resources. */
  onExit?: () => void

  private pendingRequests = new Map<
    number,
    { resolve: (value: any) => void; reject: (reason?: any) => void }
  >()
  private reqId = 0

  constructor(
    private id: string,
    private env: {
      PROJECT_ROOT: string
      PROJECT_NAME: string
      MODE: 'node' | 'sequence' | 'test'
      NAME: string
      ONLY?: string
    },
    private jsFilePath: string,
    log: UdsLOG,
    private testers?: Record<string, TesterInfo>,
    private testOptions?: {
      testOnly?: boolean
      id?: string
    }
  ) {
    if (testers) {
      this.buildServiceMap(testers)
    }
    this.log = log
    const execArgv = ['--enable-source-maps']
    if (this.env.MODE == 'test') {
      execArgv.push(`--test-reporter=${pathToFileURL(reportPath).toString()}`)
      if (this.testOptions?.testOnly) {
        execArgv.push('--test-only')
        this.env.ONLY = 'true'
      } else {
        this.env.ONLY = 'false'
      }
    }
    if (!fs.existsSync(jsFilePath)) {
      throw new Error(`script file not found`)
    }
    this.worker = new Worker(jsFilePath, {
      workerData: this.env,
      stdout: true,
      stderr: true,
      env: this.env,
      execArgv: execArgv
    })

    this.worker.on('message', (msg: any) => {
      if (msg && msg.type === 'rpc_response') {
        const p = this.pendingRequests.get(msg.id)
        if (p) {
          this.pendingRequests.delete(msg.id)
          if (msg.error) {
            const error = new Error(msg.error.message)
            error.stack = msg.error.stack
            p.reject(error)
          } else {
            p.resolve(msg.result)
          }
        }
      } else if (msg && msg.type === 'event') {
        this.eventHandler(
          msg.payload,
          () => {},
          () => {}
        )
      }
    })

    this.worker.on('error', (error) => {
      if (!this.selfStop) {
        this.log.systemMsg(`worker terminated by error: ${formatError(error)}`, this.ts, 'error')
      }
      if (this.getInfoPromise) {
        this.getInfoPromise.reject(new Error('worker terminated'))
      }
      this.stop(true)
    })

    this.worker.on('exit', (code) => {
      // An interrupted Init or TxPending call can no longer receive an RPC reply.
      for (const request of this.pendingRequests.values()) {
        request.reject(new Error('worker terminated'))
      }
      this.pendingRequests.clear()
      if (code !== 0 && !this.selfStop) {
        this.log.systemMsg(`worker terminated with code ${code}`, this.ts, 'error')
      }
      if (!this.selfStop && !this.stopping) void this.stop(true)
    })

    this.worker.stdout.on('data', (data: any) => {
      if (this.selfStop) return
      // Test mode prints are forwarded with their case. Raw stdout repeats
      // them after the run, which would look like a second unscoped copy.
      if (this.env.MODE == 'test') return
      this.log.scriptMsg(data.toString().replace(/\n$/, ''), this.ts)
    })

    this.worker.stderr.on('data', (data: any) => {
      if (!this.selfStop) {
        if (this.env.MODE == 'test') {
          const testStartRegex = /^<<< TEST START .+>>>$/
          const testEndRegex = /^<<< TEST END .+>>>$/
          const str = data.toString().trim()
          if (testStartRegex.test(str) || testEndRegex.test(str)) {
            return
          }
          if (str.includes('Util.Init function failed')) {
            this.stop(true)
          }
        }
        this.log.systemMsg(data.toString().replace(/\n$/, ''), this.ts, 'error')
      }
    })

    this.cb = this.keyHandle.bind(this)
    this.varCb = this.varHandle.bind(this)
    if (!this.testOptions?.testOnly) {
      globalThis.keyEvent?.on('keydown', this.cb)
      globalThis.varEvent?.on('update', this.varCb)
    }
  }
  buildServiceMap(testers?: Record<string, TesterInfo>) {
    if (testers) {
      for (const tester of Object.values(testers)) {
        for (const [_name, serviceList] of Object.entries(tester.allServiceList)) {
          for (const service of serviceList) {
            this.serviceMap[`${tester.name}.${service.name}`] = service
          }
        }
      }
    }
  }
  async getTestInfo() {
    return new Promise<TestEvent[]>((resolve, reject) => {
      if (this.env.MODE != 'test') {
        reject(new Error('not in test mode'))
        return
      }
      for (const testEvent of this.testEvents) {
        if (testEvent.type == 'test:pass' && testEvent.data.name == '____ecubus_pro_test___') {
          resolve(this.testEvents)
          return
        }
      }
      this.getInfoPromise = { resolve, reject }
    })
  }
  updateTs(ts: number) {
    this.ts = ts
  }
  keyHandle(key: string) {
    if (!this.selfStop && this.readyForEvents) {
      this.workerEmit('__keyDown', key).catch((e: any) => {
        this.log.systemMsg(e.toString(), this.ts, 'error')
      })
    }
  }
  varHandle(data: VarUpdateItem | VarUpdateItem[]) {
    if (this.selfStop) return
    let payload: VarUpdateItem | VarUpdateItem[] | undefined
    if (Array.isArray(data)) {
      const filtered = data.filter((item) => item.uuid != this.id)
      if (filtered.length > 0) {
        payload = filtered
      }
    } else if (data.uuid != this.id) {
      payload = data
    }
    if (!payload) return
    if (!this.readyForEvents) {
      this.pendingVarUpdates.push(payload)
      return
    }
    this.workerEmit('__varUpdate', payload).catch((e: any) => {
      this.log.systemMsg(e.toString(), this.ts, 'error')
    })
  }
  async setTxPending(msg: CanMessage) {
    return await this.exec('__setTxPending', [msg])
  }
  async workerEmit(method: string, data: any): Promise<any> {
    if (this.selfStop) {
      // check selfStop instead of terminated
      return Promise.resolve(new Error('worker terminated'))
    }
    return this.exec('__on', [method, data])
  }
  /**
   * Fire-and-forget version of workerEmit
   * Sends data to worker without waiting for response
   * Useful for high-frequency events like serial port data
   */
  workerEmitNoWait(method: string, data: any): void {
    if (this.selfStop) {
      return
    }
    this.worker.postMessage({
      type: 'rpc',
      id: -1, // -1 indicates no response needed
      method: '__on',
      params: [method, data]
    })
  }
  eventHandler(payload: any, resolve: any, reject: any) {
    const id = payload.id
    const event = payload.event
    const data = payload.data

    if (event == 'set' && this.testers) {
      const service = data.service as ServiceItem
      const isReq = data.isRequest as boolean
      const name = data.testerName as string
      if (this.serviceMap[`${name}.${service.name}`]) {
        if (isReq) {
          service.params = service.params.map((p: any) => {
            p.value = Buffer.from(p.value)
            return p
          })
        } else {
          service.respParams = service.respParams.map((p: any) => {
            p.value = Buffer.from(p.value)
            return p
          })
        }
        assign(this.serviceMap[`${name}.${service.name}`], service)
      }
      this.exec('__eventDone', [id]).catch(reject)
    } else if (event == 'test' && this.env.MODE == 'test') {
      const testEvent = data as TestEvent

      // Process source map for test failures to get correct TypeScript line numbers

      if (!this.testOptions?.testOnly) {
        // Add the missing third parameter (message) to fix the linter error
        this.log.testInfo(this.testOptions?.id, testEvent)
      }
      // User prints are not part of the test tree.
      if ((testEvent.type as string) !== 'test:stdout') {
        this.testEvents.push(testEvent)
      }
      if (this.getInfoPromise) {
        if (testEvent.type == 'test:pass' && testEvent.data.name == '____ecubus_pro_test___') {
          this.getInfoPromise.resolve(this.testEvents)
          this.getInfoPromise = undefined
        }
      }
    } else {
      const eventKey = event as keyof EventHandlerMap
      const handler = this.eventHandlerMap[eventKey]
      if (handler) {
        // 调用handler并处理结果
        try {
          const result = handler(data)
          if (result instanceof Promise) {
            result
              .then((r) => {
                if (id !== undefined) {
                  this.exec('__eventDone', [
                    id,
                    {
                      data: r
                    }
                  ]).catch(reject)
                }
              })
              .catch((e) => {
                if (id !== undefined) {
                  const errCode = typeof e?.code === 'number' ? e.code : undefined
                  this.exec('__eventDone', [
                    id,
                    {
                      err: e.toString(),
                      ...(errCode !== undefined ? { errCode } : {})
                    }
                  ]).catch(reject)
                }
              })
          } else {
            if (id !== undefined) {
              this.exec('__eventDone', [
                id,
                {
                  data: result
                }
              ]).catch(reject)
            }
          }
        } catch (e) {
          if (id !== undefined) {
            const errCode = typeof (e as any)?.code === 'number' ? (e as any).code : undefined
            this.exec('__eventDone', [
              id,
              {
                err: e instanceof Error ? e.toString() : 'Unknown error',
                ...(errCode !== undefined ? { errCode } : {})
              }
            ]).catch(reject)
          }
        }
      } else {
        if (id !== undefined) {
          this.exec('__eventDone', [
            id,
            {
              err: `API ${event} can't be used in this ${this.env.MODE} mode, or application is not started`
            }
          ]).catch(reject)
        }
      }
    }
  }
  registerHandler<T extends keyof HandlerMap>(id: T, handler: HandlerMap[T]): void {
    this.eventHandlerMap[id] = handler
  }

  clearHandlers() {
    this.eventHandlerMap = {}
  }
  // async triggerPreSend(serviceName: string) {
  //   if (this.tester) {
  //     await this.workerEmit(`${this.tester.name}.${serviceName}.preSend`, `${this.tester.name}.${serviceName}`)
  //   }
  // }
  async triggerSend(testerName: string, service: ServiceItem, addr: UdsAddress, ts: number) {
    this.updateTs(ts)
    if (this.testers) {
      try {
        await this.workerEmit(`${testerName}.${service.name}.send`, { service, addr })
      } catch (e: any) {
        throw formatError(e)
      }
    }
  }
  async triggerRecv(testerName: string, service: ServiceItem, ts: number, addr?: UdsAddress) {
    this.updateTs(ts)
    if (this.testers) {
      try {
        await this.workerEmit(`${testerName}.${service.name}.recv`, { service, addr })
      } catch (e: any) {
        throw formatError(e)
      }
    }
  }
  async triggerCanFrame(msg: CanMessage) {
    try {
      const r = await this.workerEmit('__canMsg', msg)
      return r
    } catch (e: any) {
      throw formatError(e)
    }
  }
  async triggerSomeipFrame(msg: SomeipMessage) {
    try {
      const r = await this.workerEmit('__someipMsg', msg)
      return r
    } catch (e: any) {
      throw formatError(e)
    }
  }
  async triggerSomeipServiceValid(info: VsomeipAvailabilityInfo) {
    try {
      const r = await this.workerEmit('__someipServiceValid', info)
      return r
    } catch (e: any) {
      throw formatError(e)
    }
  }
  async triggerLinFrame(msg: LinMsg) {
    try {
      const r = await this.workerEmit('__linMsg', msg)
      return r
    } catch (e: any) {
      throw formatError(e)
    }
  }
  async triggerSerialFrame(msg: SerialMessage) {
    try {
      const r = await this.workerEmit('__serialMsg', msg)
      return r
    } catch (e: any) {
      throw formatError(e)
    }
  }
  async start(
    projectPath: string,
    testerName?: string,
    testControl?: Record<number, boolean>,
    signal?: AbortSignal,
    onTxPending?: () => void
  ) {
    this.readyForEvents = false
    this.pendingVarUpdates.length = 0
    await this.exec('__start', [
      cloneDeep(global.dataSet),
      this.serviceMap,
      testerName,
      testControl
    ])
    signal?.throwIfAborted()
    // The script's top-level registrations are available before queued variable
    // events and Util.Init can start transmitting. Keep older bundles supported.
    if (onTxPending) {
      const registered: string[] = await this.exec('methods', [])
      signal?.throwIfAborted()
      if (registered.includes('__setTxPending')) {
        onTxPending()
        onTxPending = undefined
      }
    }
    if (!this.testOptions?.testOnly) {
      this.readyForEvents = true
      while (this.pendingVarUpdates.length > 0) {
        const queued = this.pendingVarUpdates.shift()!
        await this.workerEmit('__varUpdate', queued)
        signal?.throwIfAborted()
      }
    }
    await this.workerEmit('__varFc', null)
    signal?.throwIfAborted()
    const methods = await this.exec('methods', [])
    signal?.throwIfAborted()
    this.methods = methods
    // Some scripts register their handler inside Init.
    if (this.methods.includes('__setTxPending')) onTxPending?.()
  }
  async stopEmit() {
    if (this.selfStop) {
      return
    }
    await this.workerEmit('__end', [])
  }

  async exec(method: string, param: any[]): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.selfStop) {
        reject(new Error('worker terminated'))
        return
      }
      const id = this.reqId++
      this.pendingRequests.set(id, { resolve, reject })

      this.worker.postMessage({
        type: 'rpc',
        id,
        method,
        params: param
      })
    })
  }
  async stop(error = false) {
    if (this.selfStop || this.stopping) {
      return // 避免重复调用
    }

    this.stopping = true
    this.readyForEvents = false
    this.pendingVarUpdates.length = 0

    globalThis.keyEvent?.off('keydown', this.cb)
    globalThis.varEvent?.off('update', this.varCb)
    if (this.getInfoPromise) {
      this.getInfoPromise.reject(new Error('worker terminated'))
    }
    if (error) {
      try {
        this.onExit?.()
      } catch {
        /* ignore */
      }
    } else {
      // 尝试优雅地结束worker（必须在 selfStop = true 之前发送，否则 workerEmit 会直接短路）
      let timer: NodeJS.Timeout | undefined
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5000)
        timer.unref?.()
      })
      try {
        await Promise.any([this.workerEmit('__end', []), timeoutPromise])
      } catch (e) {
        null
      } finally {
        if (timer) {
          clearTimeout(timer)
        }
      }
    }

    this.selfStop = true

    try {
      await this.worker.terminate()
    } catch (e) {
      null
    }
  }

  // 检查worker是否健康
  isHealthy(): boolean {
    return !this.selfStop && !!this.worker
  }

  // 获取worker状态信息
  getWorkerStatus(): { healthy: boolean; selfStop: boolean; hasPool: boolean; hasWorker: boolean } {
    return {
      healthy: this.isHealthy(),
      selfStop: this.selfStop,
      hasPool: false, // Removed pool concept
      hasWorker: !!this.worker
    }
  }
}
