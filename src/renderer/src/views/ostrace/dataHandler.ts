/*
  Offline & runtime OS Trace data provider worker
  - Parses CSV, BTF, and SystemView CSV files into OsEvent
  - Builds TimelineChart rows/states per core/type/id (including Summary, CPU Load, Spinlock, Resource)
  - Maintains LOD mipmap pyramids & overflow markers
  - Runs T1-grade timing analysis, preemption attribution, distribution, constraint detection, and exports
*/

import { OsEvent, TaskType, TaskStatus, IsrStatus, TimingConstraint } from 'nodeCan/osEvent'
import { TimelineChart } from './timeline/time-graph-model'
import {
  binarySearchFirst,
  buildCoreSummaryStates,
  buildRowLodIndex,
  buildRowStates,
  type RowLodIndex
} from './stateAggregator'
import {
  analyzeEventsInRange,
  analyzeInstanceAttribution,
  buildCoreSummarySegments,
  computeActivityHeatmap,
  computeCpuLoadSeries,
  computeDistribution,
  extractCausalArrows,
  type ConstraintViolation
} from './timingAnalyzer'
import {
  detectTraceFormat,
  exportBtfTrace,
  exportPerfettoJson,
  parseBtfTrace,
  parseSystemViewCsv
} from './traceFormats'

let isRuntime = false

function toNumberSafe(v: any): number {
  if (v === undefined || v === null || v === '') return 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function trimQuotes(s: string): string {
  if (s == null) return ''
  return s.replace(/^\s*"/, '').replace(/"\s*$/, '').trim()
}

function convertTsToUs(rawTs: number, cpuFreq: number): number {
  return Math.floor(rawTs / cpuFreq)
}

function convertTsToNs(rawTs: number, cpuFreq: number): number {
  return Math.round((rawTs * 1000) / cpuFreq)
}

export function makeRowId(coreId: number, id: number, type: number): number {
  return Number(coreId) * 1000000 + Number(id) * 1000 + Number(type)
}

export function makeSummaryRowId(coreId: number): number {
  return Number(coreId) * 1000000 + 998000
}

export function makeCpuLoadRowId(coreId: number): number {
  return Number(coreId) * 1000000 + 999000
}

function parseVirtualRowId(rowId: number): { kind: 'SUMMARY' | 'CPU_LOAD'; coreId: number } | null {
  const coreId = Math.floor(rowId / 1000000)
  const rem = rowId - coreId * 1000000
  if (rem === 998000) return { kind: 'SUMMARY', coreId }
  if (rem === 999000) return { kind: 'CPU_LOAD', coreId }
  return null
}

function extractCoreIdFromRowId(rowId: number): number {
  return Math.floor(rowId / 1000000)
}

class OfflineDataProvider {
  events: OsEvent[] = []
  rowids: number[] = []
  maxEvents: number = 500_000
  private absoluteStartNumber: number = 0
  private absoluteStart: bigint = BigInt(0)
  private totalLength: bigint = BigInt(0)
  perActor: Map<number, OsEvent[]> = new Map()
  perActorLod: Map<number, RowLodIndex> = new Map()
  perCoreOverflows: Map<number, OsEvent[]> = new Map()
  private actorNames: Map<number, string> = new Map()
  currentTaskByCore: Map<number, { type: TaskType; id: number } | null> = new Map()
  constraints: TimingConstraint[] = []
  violations: ConstraintViolation[] = []
  private coreConfigs: Array<{
    id: number
    name: string
    buttons: Array<{ name: string; color: string; id: string; numberId: number }>
  }> = []
  private triggerConfig: {
    enabled: boolean
    type: TaskType | null
    coreId: number | null
    id: number | null
    status: number | null
  } = {
    enabled: false,
    type: null,
    coreId: null,
    id: null,
    status: null
  }

  constructor() {}

  private updateCurrentTask(e: OsEvent) {
    if (e.type === TaskType.TASK) {
      if (e.status === TaskStatus.START) {
        this.currentTaskByCore.set(e.coreId, { type: e.type, id: e.id })
      } else if (e.status === TaskStatus.TERMINATE) {
        const current = this.currentTaskByCore.get(e.coreId)
        if (current && current.type === e.type && current.id === e.id) {
          this.currentTaskByCore.set(e.coreId, null)
        }
      }
    } else if (e.type === TaskType.OVERFLOW) {
      this.currentTaskByCore.set(e.coreId, null)
    }
  }

  nameLookup = (coreId: number, type: TaskType, id: number): string => {
    const rid = makeRowId(coreId, id, type)
    const known = this.actorNames.get(rid)
    if (known) return known
    return `${TaskType[type] ?? 'Entity'}_${id}`
  }

  public buildIndexes() {
    this.perActor.clear()
    this.perActorLod.clear()
    this.perCoreOverflows.clear()
    this.actorNames.clear()
    this.currentTaskByCore.clear()
    this.buildRowIds()

    for (const core of this.coreConfigs) {
      for (const btn of core.buttons) {
        this.actorNames.set(btn.numberId, btn.name)
      }
    }

    if (this.events.length === 0) {
      this.absoluteStart = BigInt(0)
      this.totalLength = BigInt(0)
      return
    }

    let minTs = Number.POSITIVE_INFINITY
    let maxTs = Number.NEGATIVE_INFINITY

    for (const e of this.events) {
      this.updateCurrentTask(e)
      if (e.ts < minTs) minTs = e.ts
      if (e.ts > maxTs) maxTs = e.ts

      if (e.type === TaskType.OVERFLOW) {
        if (!this.perCoreOverflows.has(e.coreId)) this.perCoreOverflows.set(e.coreId, [])
        this.perCoreOverflows.get(e.coreId)!.push(e)
        continue
      }

      const rid = makeRowId(e.coreId, e.id, e.type)
      if (
        e.type === TaskType.TASK ||
        e.type === TaskType.ISR ||
        e.type === TaskType.SPINLOCK ||
        e.type === TaskType.RESOURCE
      ) {
        if (!this.perActor.has(rid)) this.perActor.set(rid, [])
        this.perActor.get(rid)!.push(e)
        if (!this.actorNames.has(rid)) {
          this.actorNames.set(rid, `${TaskType[e.type]}_${e.id}`)
        }
      } else if (e.type === TaskType.RUNABLE) {
        const currentTask = this.currentTaskByCore.get(e.coreId)
        if (currentTask) {
          const lrid = makeRowId(e.coreId, currentTask.id, currentTask.type)
          const taskEvts = this.perActor.get(lrid)
          const lastEvent = taskEvts?.at(-1)
          if (lastEvent) {
            if (!lastEvent.children) lastEvent.children = {}
            if (!lastEvent.children[rid]) lastEvent.children[rid] = []
            lastEvent.children[rid].push(e)
          }
        }
      }
    }

    if (!Number.isFinite(minTs)) minTs = 0
    if (!Number.isFinite(maxTs)) maxTs = minTs

    // Build LOD pyramids for dense rows
    for (const [rid, evts] of this.perActor.entries()) {
      const lod = buildRowLodIndex(evts)
      if (lod) this.perActorLod.set(rid, lod)
    }

    this.absoluteStart = BigInt(Math.trunc(minTs))
    this.totalLength = BigInt(Math.trunc(maxTs)) - this.absoluteStart

    if (this.constraints.length > 0) {
      this.recomputeViolations()
    }
  }

  public appendEvents(newEvents: OsEvent[], cpuFreq: number) {
    if (newEvents.length === 0) return

    if (isRuntime && this.events.length === 0 && newEvents.length > 0) {
      const firstTs = Math.floor(newEvents[0].ts / cpuFreq)
      this.absoluteStartNumber = firstTs
    }

    for (const e of newEvents) {
      const rawTicks = e.ts
      e.tsNs = convertTsToNs(rawTicks, cpuFreq)
      e.ts = Math.floor(rawTicks / cpuFreq)
      if (e.prevTs !== undefined) {
        e.prevTs = Math.floor(e.prevTs / cpuFreq)
      }
      if (isRuntime) {
        e.ts = e.ts - this.absoluteStartNumber
        e.tsNs = e.tsNs - this.absoluteStartNumber * 1000
        if (e.prevTs !== undefined) {
          e.prevTs = e.prevTs - this.absoluteStartNumber
        }
      }

      this.updateCurrentTask(e)
      this.events.push(e)

      if (this.triggerConfig.enabled && this.checkTrigger(e)) {
        respond({
          type: 'triggerTime',
          payload: { triggerTime: e.ts }
        })
      }

      if (e.type === TaskType.OVERFLOW) {
        if (!this.perCoreOverflows.has(e.coreId)) this.perCoreOverflows.set(e.coreId, [])
        this.perCoreOverflows.get(e.coreId)!.push(e)
        continue
      }

      const rid = makeRowId(e.coreId, e.id, e.type)
      if (
        e.type === TaskType.TASK ||
        e.type === TaskType.ISR ||
        e.type === TaskType.SPINLOCK ||
        e.type === TaskType.RESOURCE
      ) {
        if (!this.perActor.has(rid)) {
          this.perActor.set(rid, [])
          if (!this.actorNames.has(rid)) {
            this.actorNames.set(rid, `${TaskType[e.type]}_${e.id}`)
          }
        }
        this.perActor.get(rid)!.push(e)
        this.perActorLod.delete(rid) // invalidate stale LOD on append
      } else if (e.type === TaskType.RUNABLE) {
        const currentTask = this.currentTaskByCore.get(e.coreId)
        if (currentTask) {
          const lrid = makeRowId(e.coreId, currentTask.id, currentTask.type)
          const taskEvts = this.perActor.get(lrid)
          const lastEvent = taskEvts?.at(-1)
          if (lastEvent) {
            if (!lastEvent.children) lastEvent.children = {}
            if (!lastEvent.children[rid]) lastEvent.children[rid] = []
            lastEvent.children[rid].push(e)
          }
        }
      }
    }

    // Fast timestamp-based binary-search trimming instead of O(N) Set construction
    if (this.events.length > this.maxEvents) {
      const removeCount = this.events.length - this.maxEvents
      this.events.splice(0, removeCount)
      const cutoffTs = this.events[0].ts

      for (const [rid, evts] of this.perActor.entries()) {
        const keepIdx = binarySearchFirst(evts, cutoffTs)
        if (keepIdx >= evts.length) {
          this.perActor.delete(rid)
          this.perActorLod.delete(rid)
        } else if (keepIdx > 0) {
          this.perActor.set(rid, evts.slice(keepIdx))
          this.perActorLod.delete(rid)
        }
      }
      for (const [coreId, ovs] of this.perCoreOverflows.entries()) {
        const keepIdx = binarySearchFirst(ovs, cutoffTs)
        if (keepIdx >= ovs.length) this.perCoreOverflows.delete(coreId)
        else if (keepIdx > 0) this.perCoreOverflows.set(coreId, ovs.slice(keepIdx))
      }
    }

    const maxTs = this.events[this.events.length - 1].ts
    this.totalLength = BigInt(Math.trunc(maxTs)) - this.absoluteStart
  }

  setCoreConfigs(
    coreConfigs: Array<{
      id: number
      name: string
      buttons: Array<{ name: string; color: string; id: string; numberId: number }>
    }>
  ) {
    this.coreConfigs = coreConfigs
    for (const core of coreConfigs) {
      for (const btn of core.buttons) {
        this.actorNames.set(btn.numberId, btn.name)
      }
    }
  }

  buildRowIds() {
    const orderedRowIds: number[] = []
    for (const core of this.coreConfigs) {
      for (const button of core.buttons) {
        orderedRowIds.push(button.numberId)
      }
    }
    this.rowids = orderedRowIds
  }

  getActiveRowIds(): number[] {
    const active: number[] = []
    for (const [rid, evts] of this.perActor.entries()) {
      if (evts.length > 0) active.push(rid)
    }
    return active
  }

  getHeatmap(bins = 200): number[] {
    return computeActivityHeatmap(
      this.events,
      Number(this.absoluteStart),
      Number(this.totalLength),
      bins
    )
  }

  getTotalLength(): bigint {
    return this.totalLength
  }

  getAbsoluteStart(): bigint {
    return this.absoluteStart
  }

  recomputeViolations(): ConstraintViolation[] {
    if (this.constraints.length === 0 || this.events.length === 0) {
      this.violations = []
      return []
    }
    const analysis = analyzeEventsInRange(this.events, {
      nameLookup: this.nameLookup,
      constraints: this.constraints
    })
    this.violations = analysis.violations
    return this.violations
  }

  setTriggerConfig(config: {
    enabled: boolean
    type: TaskType | null
    coreId: number | null
    id: number | null
    status: number | null
  }) {
    this.triggerConfig = config
  }

  checkTrigger(event: OsEvent): boolean {
    if (!this.triggerConfig.enabled) return false
    if (
      this.triggerConfig.type === null ||
      this.triggerConfig.coreId === null ||
      this.triggerConfig.id === null ||
      this.triggerConfig.status === null
    ) {
      return false
    }
    return (
      event.type === this.triggerConfig.type &&
      event.coreId === this.triggerConfig.coreId &&
      event.id === this.triggerConfig.id &&
      event.status === this.triggerConfig.status
    )
  }

  getData(opts: {
    range?: TimelineChart.TimeGraphRange
    resolution?: number
    rowIds?: number[]
    includeArrows?: boolean
  }): {
    rows: TimelineChart.TimeGraphRowModel[]
    range: TimelineChart.TimeGraphRange
    resolution: number
    arrows?: TimelineChart.TimeGraphArrow[]
  } {
    const range =
      opts.range || ({ start: BigInt(0), end: this.totalLength } as TimelineChart.TimeGraphRange)
    const resolution = opts.resolution ?? Math.max(1, Number(this.totalLength) / 1000)
    const rangeStartTs = Number(this.absoluteStart + range.start)
    const rangeEndTs = Number(this.absoluteStart + range.end)

    const targetRowIds = opts.rowIds !== undefined ? opts.rowIds : this.rowids
    const rows: TimelineChart.TimeGraphRowModel[] = []

    // Index violations by rowId for fast annotation attachment
    let violationsByRow: Map<number, ConstraintViolation[]> | undefined
    if (this.violations.length > 0) {
      violationsByRow = new Map()
      for (const v of this.violations) {
        if (v.endUs < rangeStartTs || v.startUs > rangeEndTs) continue
        const rid = makeRowId(v.coreId, v.entityId, v.type)
        if (!violationsByRow.has(rid)) violationsByRow.set(rid, [])
        violationsByRow.get(rid)!.push(v)
      }
    }

    for (const rowId of targetRowIds) {
      const virtual = parseVirtualRowId(rowId)
      if (virtual) {
        if (virtual.kind === 'SUMMARY') {
          const segs = buildCoreSummarySegments(
            this.events,
            virtual.coreId,
            rangeStartTs,
            rangeEndTs
          )
          const states = buildCoreSummaryStates(
            segs,
            this.absoluteStart,
            range,
            resolution,
            this.nameLookup
          )
          rows.push({
            id: rowId,
            name: `Core ${virtual.coreId} Summary`,
            range: { start: BigInt(0), end: this.totalLength },
            data: { type: 'OFFLINE', rowKind: 'SUMMARY', hasStates: states.length > 0 },
            states,
            annotations: [],
            prevPossibleState: BigInt(0),
            nextPossibleState: this.totalLength
          })
        } else {
          // CPU_LOAD curve row
          const cpuLoadPoints = computeCpuLoadSeries(
            this.events,
            virtual.coreId,
            rangeStartTs,
            rangeEndTs,
            160,
            this.nameLookup
          )
          rows.push({
            id: rowId,
            name: `Core ${virtual.coreId} CPU Load`,
            range: { start: BigInt(0), end: this.totalLength },
            data: {
              type: 'OFFLINE',
              rowKind: 'CPU_LOAD',
              hasStates: cpuLoadPoints.length > 0,
              cpuLoadPoints,
              absoluteStart: Number(this.absoluteStart)
            },
            states: [],
            annotations: [],
            prevPossibleState: BigInt(0),
            nextPossibleState: this.totalLength
          })
        }
        continue
      }

      const evts = this.perActor.get(rowId)
      if (!evts || evts.length === 0) {
        const name = this.actorNames.get(rowId) || `${rowId}`
        rows.push({
          id: rowId,
          name,
          range: { start: BigInt(0), end: BigInt(0) },
          data: { type: 'OFFLINE', hasStates: false },
          states: [],
          annotations: [],
          prevPossibleState: BigInt(0),
          nextPossibleState: this.totalLength
        })
        continue
      }

      const firstTs = evts[0].ts
      const lastTs = evts[evts.length - 1].ts
      const name = this.actorNames.get(rowId) || `${rowId}`
      const coreId = extractCoreIdFromRowId(rowId)
      const coreOverflows = this.perCoreOverflows.get(coreId)

      const { states, prevPossibleState, nextPossibleState } = buildRowStates(
        evts,
        this.absoluteStart,
        range,
        resolution,
        this.perActorLod.get(rowId),
        coreOverflows
      )

      const rowViolations = violationsByRow?.get(rowId)
      const annotations: TimelineChart.TimeGraphAnnotation[] = rowViolations
        ? rowViolations.slice(0, 60).map((v) => ({
            id: v.id,
            category: 'violation',
            label: v.message,
            range: {
              start: BigInt(Math.trunc(v.startUs)) - this.absoluteStart,
              end: BigInt(Math.trunc(v.endUs)) - this.absoluteStart
            },
            data: {
              color: 0xe53935,
              symbol: 'cross',
              verticalAlign: 'top',
              height: 1.0,
              opacity: 0.95,
              violation: v
            }
          }))
        : []

      rows.push({
        id: rowId,
        name,
        range: {
          start: BigInt(0),
          end: BigInt(Math.trunc(lastTs - firstTs))
        },
        data: { type: 'OFFLINE', hasStates: states.length > 0 },
        states,
        annotations,
        prevPossibleState,
        nextPossibleState
      })
    }

    const arrows = opts.includeArrows
      ? extractCausalArrows(
          this.events,
          rangeStartTs,
          rangeEndTs,
          this.absoluteStart,
          makeRowId,
          250
        )
      : undefined

    return { rows, range, resolution, arrows }
  }
}

const provider = new OfflineDataProvider()

type InMsg =
  | {
      type: 'loadCsv'
      payload: {
        file: File
        database: string
        cpuFreq: number
        coreConfigs: Array<{
          id: number
          name: string
          buttons: Array<{ name: string; color: string; id: string; numberId: number }>
        }>
      }
    }
  | {
      type: 'getRowIds'
      payload: {
        coreConfigs: Array<{
          id: number
          name: string
          buttons: Array<{ name: string; color: string; id: string; numberId: number }>
        }>
      }
    }
  | {
      type: 'getData'
      payload: {
        range?: TimelineChart.TimeGraphRange
        resolution?: number
        rowIds?: number[]
        includeArrows?: boolean
      }
    }
  | {
      type: 'findState'
      payload: {
        direction: 'left' | 'right'
        rowId: number
        cursor?: bigint
      }
    }
  | {
      type: 'updateEvents'
      payload: {
        cpuFreq: number
        events: OsEvent[]
      }
    }
  | {
      type: 'setTriggerConfig'
      payload: {
        enabled: boolean
        type: TaskType | null
        coreId: number | null
        id: number | null
        status: number | null
      }
    }
  | {
      type: 'analyzeRange'
      payload: {
        startUs?: number
        endUs?: number
        constraints?: TimingConstraint[]
      }
    }
  | {
      type: 'getAttribution'
      payload: {
        coreId: number
        taskId: number
        tsUs: number
      }
    }
  | {
      type: 'getDistribution'
      payload: {
        coreId: number
        type: TaskType
        id: number
        metric: 'CET' | 'GET' | 'RT' | 'IPT'
        startUs?: number
        endUs?: number
      }
    }
  | {
      type: 'setConstraints'
      payload: {
        constraints: TimingConstraint[]
      }
    }
  | {
      type: 'exportTrace'
      payload: {
        format: 'perfetto' | 'btf'
      }
    }
  | {
      type: 'setMaxEvents'
      payload: {
        maxEvents: number
      }
    }
  | {
      type: 'getHeatmap'
      payload?: { bins?: number }
    }

type OutMsg =
  | {
      type: 'loaded'
      payload: {
        rowIds: number[]
        activeRowIds: number[]
        heatmap: number[]
        totalLength: bigint
        start: bigint
        events: {
          message: {
            ts: number
            data: OsEvent
          }
        }[]
      }
    }
  | { type: 'rowIds'; payload: { rowIds: number[] } }
  | {
      type: 'data'
      payload: {
        rows: TimelineChart.TimeGraphRowModel[]
        range: TimelineChart.TimeGraphRange
        resolution: number
        arrows?: TimelineChart.TimeGraphArrow[]
      }
    }
  | { type: 'triggerTime'; payload: { triggerTime: number } }
  | { type: 'foundState'; payload: any }
  | { type: 'rangeAnalysis'; payload: any }
  | { type: 'attribution'; payload: any }
  | { type: 'distribution'; payload: any }
  | { type: 'violations'; payload: ConstraintViolation[] }
  | { type: 'exportedTrace'; payload: { format: 'perfetto' | 'btf'; content: string } }
  | { type: 'heatmap'; payload: { bins: number[]; activeRowIds: number[] } }
  | { type: 'error'; payload: { message: string } }

function respond(msg: OutMsg) {
  // @ts-ignore – worker global
  self.postMessage(msg)
}

async function parseCsvStream(
  stream: ReadableStream<Uint8Array>,
  cpuFreq: number
): Promise<OsEvent[]> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const events: OsEvent[] = []
  let headerChecked = false

  const flushLines = (text: string, isFinal = false) => {
    const lines = text.split(/\r?\n/)
    if (!isFinal) {
      buffer = lines.pop() || ''
    } else {
      buffer = ''
    }
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line) continue
      if (!headerChecked) {
        headerChecked = true
        if (/ts|time/i.test(line) && /type/i.test(line)) continue
      }
      const cols = line.split(',')
      if (cols.length < 5) continue
      const rawTs = toNumberSafe(trimQuotes(cols[0]))
      const type = toNumberSafe(trimQuotes(cols[1])) as TaskType
      const id = toNumberSafe(trimQuotes(cols[2]))
      const status = toNumberSafe(trimQuotes(cols[3]))
      const coreId = toNumberSafe(trimQuotes(cols[4]))
      events.push({
        type,
        id,
        status,
        coreId,
        ts: convertTsToUs(rawTs, cpuFreq),
        tsNs: convertTsToNs(rawTs, cpuFreq),
        comment: ''
      })
    }
  }

  flushLines(buffer)
  let readerDone = false
  while (!readerDone) {
    const res = await reader.read()
    readerDone = !!res.done
    if (readerDone) break
    buffer += decoder.decode(res.value, { stream: true })
    flushLines(buffer)
  }
  if (buffer.length) flushLines(buffer, true)
  return events
}

// @ts-ignore – worker global
self.onmessage = async (e: MessageEvent<InMsg>) => {
  try {
    const msg = e.data
    if (msg.type === 'loadCsv') {
      isRuntime = false
      const { file, cpuFreq, coreConfigs, database } = msg.payload
      let events: OsEvent[] = []
      if (file && typeof file.stream === 'function') {
        const sampleText = await file.slice(0, 2048).text()
        const fmt = detectTraceFormat(file.name || '', sampleText)
        if (fmt === 'btf') {
          const fullText = await file.text()
          events = parseBtfTrace(fullText, coreConfigs)
        } else if (fmt === 'systemview') {
          const fullText = await file.text()
          events = parseSystemViewCsv(fullText, coreConfigs)
        } else {
          events = await parseCsvStream(file.stream(), cpuFreq)
        }

        provider.events = events
        if (coreConfigs) {
          provider.setCoreConfigs(coreConfigs)
        }
        provider.buildIndexes()
      } else {
        throw new Error('loadCsv requires file')
      }

      respond({
        type: 'loaded',
        payload: {
          rowIds: provider.rowids,
          activeRowIds: provider.getActiveRowIds(),
          heatmap: provider.getHeatmap(200),
          totalLength: provider.getTotalLength(),
          start: provider.getAbsoluteStart(),
          events: events.map((event, index) => ({
            message: {
              ts: event.ts,
              data: {
                ...event,
                ts: event.ts * cpuFreq,
                database: database,
                index: index
              }
            }
          }))
        }
      })
      return
    }
    if (msg.type === 'getRowIds') {
      isRuntime = true
      provider.events = []
      provider.setCoreConfigs(msg.payload.coreConfigs)
      provider.buildIndexes()
      respond({ type: 'rowIds', payload: { rowIds: provider.rowids } })
      return
    }
    if (msg.type === 'getData') {
      const result = provider.getData(msg.payload)
      respond({ type: 'data', payload: result })
      return
    }
    if (msg.type === 'findState') {
      const { direction, rowId, cursor } = msg.payload
      const evts = provider.perActor.get(rowId) as OsEvent[] | undefined
      if (!evts || evts.length === 0) {
        respond({ type: 'foundState', payload: {} })
        return
      }
      const absoluteStart = provider.getAbsoluteStart()
      const starts: { id: string; start: bigint; event: OsEvent }[] = []
      for (let i = 0; i < evts.length; i++) {
        const cur = evts[i]
        if (cur.type === TaskType.TASK) {
          if (cur.status !== TaskStatus.START) continue
        } else if (cur.type === TaskType.ISR) {
          if (cur.status !== IsrStatus.START) continue
        } else if (cur.type === TaskType.SPINLOCK || cur.type === TaskType.RESOURCE) {
          if (cur.status !== 0) continue
        } else {
          continue
        }
        const start = BigInt(Math.trunc(cur.ts)) - absoluteStart
        const id = `${cur.coreId}_${cur.id}_${cur.type}_${cur.ts}`
        starts.push({ id, start, event: cur })
      }
      if (starts.length === 0) {
        respond({ type: 'foundState', payload: {} })
        return
      }
      const curPos =
        cursor !== undefined
          ? cursor
          : direction === 'left'
            ? starts[starts.length - 1].start
            : starts[0].start
      let found: { id: string; start: bigint; event: OsEvent } | undefined
      if (direction === 'left') {
        for (let i = starts.length - 1; i >= 0; i--) {
          if (starts[i].start < curPos) {
            found = starts[i]
            break
          }
        }
        if (!found) found = starts[0]
      } else {
        for (let i = 0; i < starts.length; i++) {
          if (starts[i].start > curPos) {
            found = starts[i]
            break
          }
        }
        if (!found) found = starts[starts.length - 1]
      }
      if (found) {
        let nextEvent: OsEvent | undefined
        const foundIndex = evts.findIndex(
          (e) =>
            e.ts === found!.event.ts &&
            e.coreId === found!.event.coreId &&
            e.id === found!.event.id &&
            e.type === found!.event.type
        )
        if (foundIndex >= 0 && foundIndex < evts.length - 1) {
          nextEvent = evts[foundIndex + 1]
        }
        respond({
          type: 'foundState',
          payload: {
            id: found.id,
            start: found.start,
            event: found.event,
            nextEvent
          }
        })
      } else {
        respond({ type: 'foundState', payload: {} })
      }
      return
    }
    if (msg.type === 'updateEvents') {
      const { events, cpuFreq } = msg.payload
      provider.appendEvents(events, cpuFreq)
      return
    }
    if (msg.type === 'setTriggerConfig') {
      provider.setTriggerConfig(msg.payload)
      return
    }
    if (msg.type === 'analyzeRange') {
      const absStartNum = Number(provider.getAbsoluteStart())
      const startUs =
        msg.payload.startUs !== undefined ? absStartNum + msg.payload.startUs : undefined
      const endUs = msg.payload.endUs !== undefined ? absStartNum + msg.payload.endUs : undefined
      const analysis = analyzeEventsInRange(provider.events, {
        startUs,
        endUs,
        nameLookup: provider.nameLookup,
        constraints: msg.payload.constraints ?? provider.constraints
      })
      respond({ type: 'rangeAnalysis', payload: analysis })
      return
    }
    if (msg.type === 'getAttribution') {
      const { coreId, taskId, tsUs } = msg.payload
      const attr = analyzeInstanceAttribution(
        provider.events,
        { coreId, taskId, tsUs },
        provider.nameLookup
      )
      respond({ type: 'attribution', payload: attr })
      return
    }
    if (msg.type === 'getDistribution') {
      const { coreId, type, id, metric, startUs, endUs } = msg.payload
      const absStartNum = Number(provider.getAbsoluteStart())
      const range =
        startUs !== undefined && endUs !== undefined
          ? { startUs: absStartNum + startUs, endUs: absStartNum + endUs }
          : undefined
      const dist = computeDistribution(
        provider.events,
        { coreId, type, id, metric },
        provider.nameLookup,
        range
      )
      respond({ type: 'distribution', payload: dist })
      return
    }
    if (msg.type === 'setConstraints') {
      provider.constraints = msg.payload.constraints || []
      const violations = provider.recomputeViolations()
      respond({ type: 'violations', payload: violations })
      return
    }
    if (msg.type === 'exportTrace') {
      const format = msg.payload.format
      const content =
        format === 'btf'
          ? exportBtfTrace(provider.events, provider.nameLookup)
          : exportPerfettoJson(provider.events, provider.nameLookup)
      respond({ type: 'exportedTrace', payload: { format, content } })
      return
    }
    if (msg.type === 'setMaxEvents') {
      provider.maxEvents = Math.max(10_000, Math.min(5_000_000, msg.payload.maxEvents || 500_000))
      return
    }
    if (msg.type === 'getHeatmap') {
      respond({
        type: 'heatmap',
        payload: {
          bins: provider.getHeatmap(msg.payload?.bins ?? 200),
          activeRowIds: provider.getActiveRowIds()
        }
      })
      return
    }
  } catch (err: any) {
    console.error('onmessage error', err)
    respond({ type: 'error', payload: { message: err?.message || String(err) } })
  }
}
