import { describe, it, expect } from 'vitest'
import {
  IsrStatus,
  OverflowStatus,
  ResourceStatus,
  SpinlockStatus,
  TaskStatus,
  TaskType,
  type OsEvent
} from 'nodeCan/osEvent'
import type { ORTIFile } from '../../src/renderer/src/database/ortiParse'
import { OsTraceParser, V2StreamEncoder } from '../../src/main/ostrace/parser'
import {
  detectTraceFormat,
  exportBtfTrace,
  exportPerfettoJson,
  parseBtfTrace,
  parseSystemViewCsv
} from '../../src/renderer/src/views/ostrace/traceFormats'
import {
  analyzeEventsInRange,
  analyzeInstanceAttribution,
  buildCoreSummarySegments,
  computeActivityHeatmap,
  computeCpuLoadSeries,
  computeDistribution,
  extractCausalArrows
} from '../../src/renderer/src/views/ostrace/timingAnalyzer'
import {
  buildCoreSummaryStates,
  buildRowLodIndex,
  buildRowStates
} from '../../src/renderer/src/views/ostrace/stateAggregator'
import OsStatistics from '../../src/renderer/src/worker/osStatistics'

const nameMap: Record<string, string> = {
  '0_0_1': 'Task_Low',
  '0_0_2': 'Task_High',
  '0_0_99': 'Task_Idle',
  '0_1_10': 'ISR_Tick',
  '0_2_1': 'Spinlock_0',
  '0_3_1': 'Res_Com'
}
const nameLookup = (coreId: number, type: TaskType, id: number) =>
  nameMap[`${coreId}_${type}_${id}`] || `${TaskType[type]}_${id}`

describe('Compact V2 Binary Protocol & Packet Loss Injection', () => {
  it('encodes compact V2 frames (<7B avg), decodes chunked streams, and injects OVERFLOW on seq gap', () => {
    const orti = { id: 'v2_test', name: 'v2_test', cpuFreq: 300 } as ORTIFile
    const events: OsEvent[] = []
    const errors: string[] = []
    const parser = new OsTraceParser(orti, {
      onEvent: (ev) => events.push(ev),
      onError: (err) => errors.push(err),
      getEventLength: () => 0
    })

    const enc = new V2StreamEncoder()
    const f0 = enc.encode({
      coreId: 0,
      type: TaskType.TASK,
      status: TaskStatus.ACTIVE,
      typeId: 1,
      ts: 3000
    })
    const f1 = enc.encode({
      coreId: 0,
      type: TaskType.TASK,
      status: TaskStatus.START,
      typeId: 1,
      ts: 3150
    }) // +0.5us at 300MHz!
    const f2 = enc.encode({
      coreId: 0,
      type: TaskType.ISR,
      status: IsrStatus.START,
      typeId: 10,
      ts: 3300
    })
    const f3 = enc.encode({
      coreId: 0,
      type: TaskType.ISR,
      status: IsrStatus.STOP,
      typeId: 10,
      ts: 3390
    })
    // Simulate dropping 2 frames (f4, f5) on the wire
    enc.encode({ coreId: 0, type: TaskType.TASK, status: TaskStatus.PREEMPT, typeId: 1, ts: 4000 })
    enc.encode({ coreId: 0, type: TaskType.TASK, status: TaskStatus.START, typeId: 2, ts: 4100 })
    const f6 = enc.encode({
      coreId: 0,
      type: TaskType.TASK,
      status: TaskStatus.TERMINATE,
      typeId: 1,
      ts: 6000
    })

    // Verify compact size vs 16B V1
    expect(f1.length).toBeLessThanOrEqual(7)
    expect(f3.length).toBeLessThanOrEqual(7)

    // Feed split byte-by-byte / small chunks to test streaming resync
    const full = Buffer.concat([f0, f1, f2, f3, f6])
    for (let off = 0; off < full.length; off += 3) {
      parser.parseBinaryDataSync(full.subarray(off, off + 3), Number.MAX_SAFE_INTEGER)
    }

    // Should have detected seq gap (expected 4, got 6 -> lost 2)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('Lost: 2')

    // Synthetic OVERFLOW event injected before f6 (deltaTs of f6 = 6000 - 4100 = 1900 -> 3390 + 1900 = 5290)
    const ov = events.find((e) => e.type === TaskType.OVERFLOW)
    expect(ov).toBeDefined()
    expect(ov?.lostCount).toBe(2)
    expect(ov?.prevTs).toBe(3390)
    expect(ov?.ts).toBe(5290)

    // Sub-microsecond precision preserved in tsNs (3150 ticks / 300MHz = 10.5us = 10500ns)
    expect(events[1].tsNs).toBe(10500)
  })
})

describe('Trace Format Interop (BTF / SystemView / Perfetto)', () => {
  it('round-trips AUTOSAR BTF, imports SystemView CSV, and exports Perfetto JSON', () => {
    const btfSample = [
      '#version 2.2.0',
      '#timeScale us',
      '100,Core0,0,T,Task_Low,0,activate',
      '120,Core0,0,T,Task_Low,0,start',
      '150,Core0,0,I,ISR_Tick,0,start',
      '170,Core0,0,I,ISR_Tick,0,terminate',
      '220,Core0,0,T,Task_Low,0,terminate'
    ].join('\n')

    expect(detectTraceFormat('capture.btf', btfSample)).toBe('btf')
    const parsedBtf = parseBtfTrace(btfSample)
    expect(parsedBtf).toHaveLength(5)
    expect(parsedBtf[0].type).toBe(TaskType.TASK)
    expect(parsedBtf[0].status).toBe(TaskStatus.ACTIVE)
    expect(parsedBtf[2].type).toBe(TaskType.ISR)

    const exportedBtf = exportBtfTrace(parsedBtf, nameLookup)
    expect(exportedBtf).toContain('#version 2.2.0')
    expect(exportedBtf).toContain('#timeScale ns')
    expect(exportedBtf).toContain(',T,')
    expect(exportedBtf).toContain(',I,')

    const svCsv = [
      'Time,Context,Event,Details',
      '0.001000,Task_Low,Task Start Ready,Task_Low',
      '0.001050,Task_Low,Task Start Exec,Task_Low',
      '0.001100,ISR_Tick,ISR Enter,ISR_Tick',
      '0.001120,ISR_Tick,ISR Exit,ISR_Tick',
      '0.001200,Task_Low,Task Stop Exec,Task_Low',
      '0.001300,System,Overflow,Buffer full'
    ].join('\n')

    expect(detectTraceFormat('sv.csv', svCsv)).toBe('systemview')
    const parsedSv = parseSystemViewCsv(svCsv)
    expect(parsedSv).toHaveLength(6)
    expect(parsedSv[5].type).toBe(TaskType.OVERFLOW)

    const perfettoStr = exportPerfettoJson(parsedBtf, nameLookup)
    const perfetto = JSON.parse(perfettoStr)
    expect(perfetto.displayTimeUnit).toBe('us')
    expect(perfetto.traceEvents.some((e: any) => e.ph === 'X' && e.cat === 'task')).toBe(true)
    expect(perfetto.traceEvents.some((e: any) => e.ph === 'X' && e.cat === 'isr')).toBe(true)
  })
})

describe('T1 Timing Analyzer, Attribution, Constraints & Distribution', () => {
  // Build a realistic preemption scenario on Core 0:
  // t=100: Task_Low ACTIVE
  // t=120: Task_Low START         (IPT = 20us)
  // t=150: ISR_Tick START         (Task_Low ran 30us)
  // t=170: ISR_Tick STOP          (ISR_Tick CET = 20us)
  // t=200: Task_Low PREEMPT       (Task_Low ran another 30us -> 60us total so far)
  // t=200: Task_High START
  // t=280: Task_High TERMINATE    (Task_High ran 80us)
  // t=280: Task_Low START
  // t=320: Task_Low TERMINATE     (Task_Low ran another 40us -> CET=100us, GET=200us, RT=220us!)
  const scenarioEvents: OsEvent[] = [
    { type: TaskType.TASK, id: 1, status: TaskStatus.ACTIVE, coreId: 0, ts: 100, comment: '' },
    { type: TaskType.TASK, id: 1, status: TaskStatus.START, coreId: 0, ts: 120, comment: '' },
    { type: TaskType.ISR, id: 10, status: IsrStatus.START, coreId: 0, ts: 150, comment: '' },
    { type: TaskType.ISR, id: 10, status: IsrStatus.STOP, coreId: 0, ts: 170, comment: '' },
    { type: TaskType.TASK, id: 1, status: TaskStatus.PREEMPT, coreId: 0, ts: 200, comment: '' },
    { type: TaskType.TASK, id: 2, status: TaskStatus.ACTIVE, coreId: 0, ts: 200, comment: '' },
    { type: TaskType.TASK, id: 2, status: TaskStatus.START, coreId: 0, ts: 200, comment: '' },
    { type: TaskType.TASK, id: 2, status: TaskStatus.TERMINATE, coreId: 0, ts: 280, comment: '' },
    { type: TaskType.TASK, id: 1, status: TaskStatus.START, coreId: 0, ts: 280, comment: '' },
    {
      type: TaskType.SPINLOCK,
      id: 1,
      status: SpinlockStatus.LOCKED,
      coreId: 0,
      ts: 290,
      comment: ''
    },
    {
      type: TaskType.SPINLOCK,
      id: 1,
      status: SpinlockStatus.UNLOCKED,
      coreId: 0,
      ts: 305,
      comment: ''
    },
    { type: TaskType.TASK, id: 1, status: TaskStatus.TERMINATE, coreId: 0, ts: 320, comment: '' }
  ]

  it('computes exact CET, GET, IPT, RT, lock hold time, worst-case ts, and detects constraint violations', () => {
    const res = analyzeEventsInRange(scenarioEvents, {
      nameLookup,
      constraints: [
        { coreId: 0, type: TaskType.TASK, id: 1, name: 'Task_Low', maxRtUs: 200, maxCetUs: 90 }
      ]
    })

    const low = res.tasks.find((t) => t.id === 1)!
    expect(low.cetMaxUs).toBe(100) // 30 + 30 + 40
    expect(low.getMaxUs).toBe(200) // 320 - 120
    expect(low.iptMaxUs).toBe(20) // 120 - 100
    expect(low.rtMaxUs).toBe(220) // 320 - 100
    expect(low.maxRtTsUs).toBe(100)
    expect(low.maxGetTsUs).toBe(120)

    const isr = res.isrs.find((i) => i.id === 10)!
    expect(isr.cetMaxUs).toBe(20)
    expect(isr.runCount).toBe(1)

    const lock = res.locks.find((l) => l.type === TaskType.SPINLOCK)!
    expect(lock.holdMaxUs).toBe(15)
    expect(lock.maxHoldTsUs).toBe(290)

    // Both CET (100 > 90) and RT (220 > 200) violations detected
    expect(res.violations.some((v) => v.metric === 'CET')).toBe(true)
    expect(res.violations.some((v) => v.metric === 'RT')).toBe(true)
  })

  it('attributes RT into IPT + own CET + exact preemptor breakdown (Task_High & ISR_Tick)', () => {
    const attr = analyzeInstanceAttribution(
      scenarioEvents,
      { coreId: 0, taskId: 1, tsUs: 150 },
      nameLookup
    )
    expect(attr).not.toBeNull()
    expect(attr!.rtUs).toBe(220)
    expect(attr!.iptUs).toBe(20)
    expect(attr!.cetUs).toBe(100)
    expect(attr!.preemptedUs).toBe(100) // 80us Task_High + 20us ISR_Tick
    expect(attr!.preemptors[0].name).toBe('Task_High')
    expect(attr!.preemptors[0].durationUs).toBe(80)
    expect(attr!.preemptors[1].name).toBe('ISR_Tick')
    expect(attr!.preemptors[1].durationUs).toBe(20)
  })

  it('computes distribution histogram/percentiles, CPU load curve, causal arrows, summary & heatmap', () => {
    const dist = computeDistribution(
      scenarioEvents,
      { coreId: 0, type: TaskType.TASK, id: 1, metric: 'RT' },
      nameLookup
    )
    expect(dist.count).toBe(1)
    expect(dist.maxUs).toBe(220)
    expect(dist.p95Us).toBe(220)

    const cpuCurve = computeCpuLoadSeries(scenarioEvents, 0, 100, 320, 10, nameLookup)
    expect(cpuCurve.length).toBe(10)
    expect(cpuCurve.some((p) => p.loadPct > 50)).toBe(true)

    const arrows = extractCausalArrows(
      scenarioEvents,
      100,
      320,
      BigInt(100),
      (c, id, t) => c * 1000000 + id * 1000 + t
    )
    expect(arrows.length).toBeGreaterThanOrEqual(2)

    const summarySegs = buildCoreSummarySegments(scenarioEvents, 0, 100, 320)
    expect(summarySegs.length).toBeGreaterThanOrEqual(4)
    const summaryStates = buildCoreSummaryStates(
      summarySegs,
      BigInt(100),
      { start: BigInt(0), end: BigInt(220) },
      1,
      nameLookup
    )
    expect(summaryStates.length).toBeGreaterThanOrEqual(4)

    const heat = computeActivityHeatmap(scenarioEvents, 100, 220, 20)
    expect(heat).toHaveLength(20)
    expect(Math.max(...heat)).toBe(1)
  })
})

describe('State Aggregator: Spinlock/Resource, Overflow Truncation & 1M-Event LOD Pyramid', () => {
  it('renders SPINLOCK & RESOURCE states and truncates dangling states across OVERFLOW gaps', () => {
    const lockEvts: OsEvent[] = [
      {
        type: TaskType.SPINLOCK,
        id: 1,
        status: SpinlockStatus.LOCKED,
        coreId: 0,
        ts: 100,
        comment: ''
      },
      {
        type: TaskType.SPINLOCK,
        id: 1,
        status: SpinlockStatus.UNLOCKED,
        coreId: 0,
        ts: 150,
        comment: ''
      }
    ]
    const lockRes = buildRowStates(lockEvts, BigInt(0), { start: BigInt(0), end: BigInt(500) }, 1)
    expect(lockRes.states).toHaveLength(1)
    expect(lockRes.states[0].range.end - lockRes.states[0].range.start).toBe(BigInt(50))

    // Dangling task START at 100, TERMINATE at 10000, but OVERFLOW happened at [200..5000]
    const taskEvts: OsEvent[] = [
      { type: TaskType.TASK, id: 1, status: TaskStatus.START, coreId: 0, ts: 100, comment: '' },
      {
        type: TaskType.TASK,
        id: 1,
        status: TaskStatus.TERMINATE,
        coreId: 0,
        ts: 10_000,
        comment: ''
      }
    ]
    const overflows: OsEvent[] = [
      {
        type: TaskType.OVERFLOW,
        id: 0,
        status: OverflowStatus.GAP,
        coreId: 0,
        prevTs: 200,
        ts: 5000,
        lostCount: 12,
        comment: ''
      }
    ]
    const ovRes = buildRowStates(
      taskEvts,
      BigInt(0),
      { start: BigInt(0), end: BigInt(10_000) },
      10,
      undefined,
      overflows
    )
    // Task state must be truncated at 200 instead of stretched to 10000, plus 1 red overflow overlay!
    expect(ovRes.states).toHaveLength(2)
    expect(ovRes.states[0].range.end).toBe(BigInt(200))
    expect(ovRes.states[1].data?.isOverflow).toBe(true)
    expect(ovRes.states[1].data?.lostCount).toBe(12)
  })

  it('queries a 500,000-event row via LOD pyramid in a few milliseconds', () => {
    const evts: OsEvent[] = []
    for (let i = 0; i < 250_000; i++) {
      const t = i * 40 // 10 seconds total
      evts.push({
        type: TaskType.ISR,
        id: 1,
        status: IsrStatus.START,
        coreId: 0,
        ts: t,
        comment: ''
      })
      evts.push({
        type: TaskType.ISR,
        id: 1,
        status: IsrStatus.STOP,
        coreId: 0,
        ts: t + 10,
        comment: ''
      })
    }
    const lod = buildRowLodIndex(evts)
    expect(lod).toBeDefined()

    const t0 = performance.now()
    const res = buildRowStates(
      evts,
      BigInt(0),
      { start: BigInt(0), end: BigInt(10_000_000) },
      20_000, // 20ms/px -> hits coarsest LOD level!
      lod
    )
    const elapsedMs = performance.now() - t0
    expect(res.states).toHaveLength(1)
    expect(elapsedMs).toBeLessThan(15)
  })
})

describe('OsStatistics Engine: GET/RT/Spinlock/Overflow', () => {
  it('emits GET, RT, worst-case timestamps, Spinlock hold stats, and handles OVERFLOW cleanly', () => {
    const orti = { id: 'stat_test', name: 'stat_test', cpuFreq: 100, coreConfigs: [] } as any
    const stats = new OsStatistics('stat_test', 100, orti)

    stats.processEvent({
      type: TaskType.TASK,
      id: 1,
      status: TaskStatus.ACTIVE,
      coreId: 0,
      ts: 10_000,
      comment: ''
    })
    stats.processEvent({
      type: TaskType.TASK,
      id: 1,
      status: TaskStatus.START,
      coreId: 0,
      ts: 12_000,
      comment: ''
    })
    stats.processEvent({
      type: TaskType.ISR,
      id: 2,
      status: IsrStatus.START,
      coreId: 0,
      ts: 15_000,
      comment: ''
    })
    stats.processEvent({
      type: TaskType.ISR,
      id: 2,
      status: IsrStatus.STOP,
      coreId: 0,
      ts: 17_000,
      comment: ''
    })
    const termVars = stats.processEvent({
      type: TaskType.TASK,
      id: 1,
      status: TaskStatus.TERMINATE,
      coreId: 0,
      ts: 22_000,
      comment: ''
    })

    const byId = new Map(termVars.map((v) => [v.id, v.value.value]))
    // CET = (3000 + 5000) / 100 = 80us; GET = (22000 - 12000)/100 = 100us; RT = (22000 - 10000)/100 = 120us
    expect(byId.get('OsTrace.stat_test.Task.0_1_0.ExecutionTimeMax')).toBe(80)
    expect(byId.get('OsTrace.stat_test.Task.0_1_0.GetMax')).toBe(100)
    expect(byId.get('OsTrace.stat_test.Task.0_1_0.RtMax')).toBe(120)
    expect(byId.get('OsTrace.stat_test.Task.0_1_0.RtMaxTs')).toBe(100)

    stats.processEvent({
      type: TaskType.SPINLOCK,
      id: 3,
      status: SpinlockStatus.LOCKED,
      coreId: 0,
      ts: 30_000,
      comment: ''
    })
    const splVars = stats.processEvent({
      type: TaskType.SPINLOCK,
      id: 3,
      status: SpinlockStatus.UNLOCKED,
      coreId: 0,
      ts: 31_500,
      comment: ''
    })
    const splMap = new Map(splVars.map((v) => [v.id, v.value.value]))
    expect(splMap.get('OsTrace.stat_test.Spinlock.2_3_0.HoldTimeMax')).toBe(15)

    const ovVars = stats.processEvent({
      type: TaskType.OVERFLOW,
      id: 0,
      status: OverflowStatus.GAP,
      coreId: 0,
      ts: 40_000,
      lostCount: 5,
      comment: ''
    })
    const ovMap = new Map(ovVars.map((v) => [v.id, v.value.value]))
    expect(ovMap.get('OsTrace.stat_test.Core0.OverflowCount')).toBe(1)
    expect(ovMap.get('OsTrace.stat_test.Core0.LostFrames')).toBe(5)
  })
})
