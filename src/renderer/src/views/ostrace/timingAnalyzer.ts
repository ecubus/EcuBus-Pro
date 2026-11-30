import {
  IsrStatus,
  OsEvent,
  ResourceStatus,
  SpinlockStatus,
  TaskStatus,
  TaskType,
  TimingConstraint
} from 'nodeCan/osEvent'
import { TimelineChart } from './timeline/time-graph-model'
import type { NameLookupFn } from './traceFormats'

export interface TaskTimingSummary {
  coreId: number
  id: number
  name: string
  activeCount: number
  startCount: number
  terminateCount: number
  /** Net execution time excluding ISR / higher-priority task preemption */
  cetMinUs: number
  cetMaxUs: number
  cetAvgUs: number
  maxCetTsUs: number
  /** Gross execution time: first START -> TERMINATE */
  getMinUs: number
  getMaxUs: number
  getAvgUs: number
  maxGetTsUs: number
  /** Initial pending time (delay): ACTIVE -> first START */
  iptMinUs: number
  iptMaxUs: number
  iptAvgUs: number
  maxIptTsUs: number
  /** Response time: ACTIVE -> TERMINATE */
  rtMinUs: number
  rtMaxUs: number
  rtAvgUs: number
  maxRtTsUs: number
  actIntMinUs: number
  actIntMaxUs: number
  actIntAvgUs: number
  taskLostPct: number
  jitterPct: number
  cpuPercent: number
}

export interface IsrTimingSummary {
  coreId: number
  id: number
  name: string
  runCount: number
  cetMinUs: number
  cetMaxUs: number
  cetAvgUs: number
  maxCetTsUs: number
  getMinUs: number
  getMaxUs: number
  getAvgUs: number
  callIntMinUs: number
  callIntMaxUs: number
  callIntAvgUs: number
  cpuPercent: number
}

export interface LockTimingSummary {
  coreId: number
  id: number
  type: TaskType.SPINLOCK | TaskType.RESOURCE
  name: string
  acquireCount: number
  releaseCount: number
  holdMinUs: number
  holdMaxUs: number
  holdAvgUs: number
  maxHoldTsUs: number
}

export interface CoreTimingSummary {
  coreId: number
  loadPercent: number
  busyUs: number
  totalUs: number
  overflowCount: number
  lostFrames: number
}

export interface ConstraintViolation {
  id: string
  coreId: number
  type: TaskType
  entityId: number
  name: string
  metric: 'CET' | 'GET' | 'RT' | 'IPT' | 'DEADLINE'
  actualUs: number
  limitUs: number
  startUs: number
  endUs: number
  message: string
}

export interface RangeAnalysisResult {
  startUs: number
  endUs: number
  spanUs: number
  cores: CoreTimingSummary[]
  tasks: TaskTimingSummary[]
  isrs: IsrTimingSummary[]
  locks: LockTimingSummary[]
  violations: ConstraintViolation[]
}

export interface InstanceAttribution {
  coreId: number
  taskId: number
  taskName: string
  activeTsUs: number
  startTsUs: number
  endTsUs: number
  rtUs: number
  getUs: number
  cetUs: number
  iptUs: number
  waitUs: number
  preemptedUs: number
  preemptors: Array<{
    coreId: number
    type: TaskType
    id: number
    name: string
    durationUs: number
    count: number
  }>
}

export interface DistributionResult {
  metric: 'CET' | 'GET' | 'RT' | 'IPT'
  entityName: string
  count: number
  minUs: number
  maxUs: number
  avgUs: number
  p50Us: number
  p95Us: number
  p99Us: number
  buckets: Array<{ fromUs: number; toUs: number; count: number }>
  points: Array<{ tsUs: number; durationUs: number }>
}

export interface CpuLoadPoint {
  tsUs: number
  loadPct: number
}

export interface CoreSummarySegment {
  startUs: number
  endUs: number
  coreId: number
  type: TaskType
  id: number
  status: number
  isOverflow?: boolean
  lostCount?: number
}

function getExactUs(ev: OsEvent): number {
  return ev.tsNs !== undefined ? ev.tsNs / 1000 : ev.ts
}

interface StatAcc {
  count: number
  sum: number
  min: number
  max: number
  maxTs: number
}

function makeAcc(): StatAcc {
  return { count: 0, sum: 0, min: Infinity, max: 0, maxTs: 0 }
}

function addSample(acc: StatAcc, value: number, tsUs: number) {
  if (!Number.isFinite(value) || value < 0) return
  acc.count++
  acc.sum += value
  if (value < acc.min) acc.min = value
  if (value >= acc.max) {
    acc.max = value
    acc.maxTs = tsUs
  }
}

function finalizeAcc(acc: StatAcc): { min: number; max: number; avg: number; maxTs: number } {
  if (acc.count === 0) return { min: 0, max: 0, avg: 0, maxTs: 0 }
  return {
    min: acc.min === Infinity ? 0 : acc.min,
    max: acc.max,
    avg: acc.sum / acc.count,
    maxTs: acc.maxTs
  }
}

function isIdleName(name: string): boolean {
  return /idle/i.test(name)
}

export interface AnalyzeOptions {
  startUs?: number
  endUs?: number
  nameLookup: NameLookupFn
  idleTaskKeys?: Set<string>
  constraints?: TimingConstraint[]
}

/**
 * Full T1-grade AUTOSAR timing analysis over all events or a user-selected time range.
 * Computes CET, GET, IPT, RT, activation intervals, worst-case timestamps, lock hold
 * durations, core CPU loads, overflow counts, and constraint violations.
 */
export function analyzeEventsInRange(events: OsEvent[], opts: AnalyzeOptions): RangeAnalysisResult {
  if (events.length === 0) {
    return {
      startUs: opts.startUs ?? 0,
      endUs: opts.endUs ?? 0,
      spanUs: 0,
      cores: [],
      tasks: [],
      isrs: [],
      locks: [],
      violations: []
    }
  }

  const startUs = opts.startUs ?? getExactUs(events[0])
  const endUs = opts.endUs ?? getExactUs(events[events.length - 1])
  const spanUs = Math.max(0, endUs - startUs)

  const constraintMap = new Map<string, TimingConstraint>()
  if (opts.constraints) {
    for (const c of opts.constraints) {
      constraintMap.set(`${c.coreId}_${c.type}_${c.id}`, c)
    }
  }

  interface TaskTracker {
    coreId: number
    id: number
    name: string
    isIdle: boolean
    activeCount: number
    startCount: number
    terminateCount: number
    lastActiveTs?: number
    cycleActiveTs?: number
    cycleFirstStartTs?: number
    runSegmentStartTs?: number
    cetAccumUs: number
    hasStartedInCycle: boolean
    cet: StatAcc
    get: StatAcc
    ipt: StatAcc
    rt: StatAcc
    actInt: StatAcc
    totalCetUs: number
  }

  interface IsrTracker {
    coreId: number
    id: number
    name: string
    runCount: number
    lastCallTs?: number
    entryStartTs?: number
    runSegmentStartTs?: number
    cetAccumUs: number
    cet: StatAcc
    get: StatAcc
    callInt: StatAcc
    totalCetUs: number
  }

  interface LockTracker {
    coreId: number
    id: number
    type: TaskType.SPINLOCK | TaskType.RESOURCE
    name: string
    acquireCount: number
    releaseCount: number
    acquireTs?: number
    hold: StatAcc
  }

  const tasks = new Map<string, TaskTracker>()
  const isrs = new Map<string, IsrTracker>()
  const locks = new Map<string, LockTracker>()
  const coreBusyUs = new Map<number, number>()
  const coreOverflows = new Map<number, { count: number; lost: number }>()
  const coreSeen = new Set<number>()
  const runningTaskOnCore = new Map<number, TaskTracker>()
  const isrStackOnCore = new Map<number, IsrTracker[]>()
  const violations: ConstraintViolation[] = []

  const getTask = (coreId: number, id: number): TaskTracker => {
    const key = `${coreId}_${id}`
    let t = tasks.get(key)
    if (!t) {
      const name = opts.nameLookup(coreId, TaskType.TASK, id)
      const idleKey = `${coreId}_${id}_${TaskType.TASK}`
      t = {
        coreId,
        id,
        name,
        isIdle: opts.idleTaskKeys ? opts.idleTaskKeys.has(idleKey) : isIdleName(name),
        activeCount: 0,
        startCount: 0,
        terminateCount: 0,
        cetAccumUs: 0,
        hasStartedInCycle: false,
        cet: makeAcc(),
        get: makeAcc(),
        ipt: makeAcc(),
        rt: makeAcc(),
        actInt: makeAcc(),
        totalCetUs: 0
      }
      tasks.set(key, t)
    }
    return t
  }

  const getIsr = (coreId: number, id: number): IsrTracker => {
    const key = `${coreId}_${id}`
    let isr = isrs.get(key)
    if (!isr) {
      isr = {
        coreId,
        id,
        name: opts.nameLookup(coreId, TaskType.ISR, id),
        runCount: 0,
        cetAccumUs: 0,
        cet: makeAcc(),
        get: makeAcc(),
        callInt: makeAcc(),
        totalCetUs: 0
      }
      isrs.set(key, isr)
    }
    return isr
  }

  const getLock = (
    coreId: number,
    id: number,
    type: TaskType.SPINLOCK | TaskType.RESOURCE
  ): LockTracker => {
    const key = `${coreId}_${type}_${id}`
    let lock = locks.get(key)
    if (!lock) {
      lock = {
        coreId,
        id,
        type,
        name: opts.nameLookup(coreId, type, id),
        acquireCount: 0,
        releaseCount: 0,
        hold: makeAcc()
      }
      locks.set(key, lock)
    }
    return lock
  }

  const addCoreBusy = (coreId: number, segStart: number, segEnd: number) => {
    const clippedStart = Math.max(segStart, startUs)
    const clippedEnd = Math.min(segEnd, endUs)
    if (clippedEnd > clippedStart) {
      coreBusyUs.set(coreId, (coreBusyUs.get(coreId) ?? 0) + (clippedEnd - clippedStart))
    }
  }

  const checkViolation = (
    coreId: number,
    type: TaskType,
    entityId: number,
    name: string,
    metric: ConstraintViolation['metric'],
    actualUs: number,
    limitUs: number | undefined,
    vStartUs: number,
    vEndUs: number
  ) => {
    if (limitUs === undefined || limitUs <= 0 || actualUs <= limitUs) return
    violations.push({
      id: `${coreId}_${type}_${entityId}_${metric}_${Math.round(vStartUs)}`,
      coreId,
      type,
      entityId,
      name,
      metric,
      actualUs,
      limitUs,
      startUs: vStartUs,
      endUs: vEndUs,
      message: `${name} ${metric} ${actualUs.toFixed(1)}us > ${limitUs}us`
    })
  }

  for (const ev of events) {
    const ts = getExactUs(ev)
    if (ts < startUs) continue
    if (ts > endUs) break

    coreSeen.add(ev.coreId)

    if (ev.type === TaskType.OVERFLOW) {
      const ov = coreOverflows.get(ev.coreId) ?? { count: 0, lost: 0 }
      ov.count++
      ov.lost += ev.lostCount ?? 1
      coreOverflows.set(ev.coreId, ov)

      // Break dangling open tasks & ISRs on this core so lost frames never inflate CET/RT
      const rt = runningTaskOnCore.get(ev.coreId)
      if (rt) {
        rt.runSegmentStartTs = undefined
        rt.cycleFirstStartTs = undefined
        rt.cycleActiveTs = undefined
        rt.cetAccumUs = 0
        rt.hasStartedInCycle = false
        runningTaskOnCore.delete(ev.coreId)
      }
      const stack = isrStackOnCore.get(ev.coreId)
      if (stack) {
        for (const isr of stack) {
          isr.runSegmentStartTs = undefined
          isr.entryStartTs = undefined
          isr.cetAccumUs = 0
        }
        stack.length = 0
      }
      continue
    }

    if (ev.type === TaskType.TASK) {
      const t = getTask(ev.coreId, ev.id)
      const st = ev.status as TaskStatus
      const constraint = constraintMap.get(`${ev.coreId}_${TaskType.TASK}_${ev.id}`)

      switch (st) {
        case TaskStatus.ACTIVE: {
          t.activeCount++
          if (t.lastActiveTs !== undefined) {
            addSample(t.actInt, ts - t.lastActiveTs, ts)
          }
          t.lastActiveTs = ts
          t.cycleActiveTs = ts
          t.cycleFirstStartTs = undefined
          t.cetAccumUs = 0
          t.hasStartedInCycle = false
          break
        }
        case TaskStatus.START: {
          if (!t.hasStartedInCycle) {
            t.startCount++
            t.hasStartedInCycle = true
            t.cycleFirstStartTs = ts
            if (t.cycleActiveTs !== undefined) {
              const ipt = ts - t.cycleActiveTs
              addSample(t.ipt, ipt, t.cycleActiveTs)
              checkViolation(
                ev.coreId,
                TaskType.TASK,
                ev.id,
                t.name,
                'IPT',
                ipt,
                constraint?.maxIptUs,
                t.cycleActiveTs,
                ts
              )
            }
          }
          // If another task was running without explicit PREEMPT, close its segment
          const prevRunning = runningTaskOnCore.get(ev.coreId)
          if (prevRunning && prevRunning !== t && prevRunning.runSegmentStartTs !== undefined) {
            const seg = ts - prevRunning.runSegmentStartTs
            if (seg > 0) {
              prevRunning.cetAccumUs += seg
              prevRunning.totalCetUs += seg
              if (!prevRunning.isIdle) addCoreBusy(ev.coreId, prevRunning.runSegmentStartTs, ts)
            }
            prevRunning.runSegmentStartTs = undefined
          }
          t.runSegmentStartTs = ts
          runningTaskOnCore.set(ev.coreId, t)
          break
        }
        case TaskStatus.PREEMPT:
        case TaskStatus.WAIT: {
          if (t.runSegmentStartTs !== undefined) {
            const seg = ts - t.runSegmentStartTs
            if (seg > 0) {
              t.cetAccumUs += seg
              t.totalCetUs += seg
              if (!t.isIdle) addCoreBusy(ev.coreId, t.runSegmentStartTs, ts)
            }
            t.runSegmentStartTs = undefined
          }
          if (runningTaskOnCore.get(ev.coreId) === t) {
            runningTaskOnCore.delete(ev.coreId)
          }
          break
        }
        case TaskStatus.TERMINATE: {
          t.terminateCount++
          if (t.runSegmentStartTs !== undefined) {
            const seg = ts - t.runSegmentStartTs
            if (seg > 0) {
              t.cetAccumUs += seg
              t.totalCetUs += seg
              if (!t.isIdle) addCoreBusy(ev.coreId, t.runSegmentStartTs, ts)
            }
            t.runSegmentStartTs = undefined
          }
          if (runningTaskOnCore.get(ev.coreId) === t) {
            runningTaskOnCore.delete(ev.coreId)
          }

          const instanceStart = t.cycleFirstStartTs ?? t.cycleActiveTs ?? ts
          if (t.cetAccumUs > 0) {
            addSample(t.cet, t.cetAccumUs, instanceStart)
            checkViolation(
              ev.coreId,
              TaskType.TASK,
              ev.id,
              t.name,
              'CET',
              t.cetAccumUs,
              constraint?.maxCetUs,
              instanceStart,
              ts
            )
          }
          if (t.cycleFirstStartTs !== undefined) {
            const getUs = ts - t.cycleFirstStartTs
            addSample(t.get, getUs, t.cycleFirstStartTs)
            checkViolation(
              ev.coreId,
              TaskType.TASK,
              ev.id,
              t.name,
              'GET',
              getUs,
              constraint?.maxGetUs,
              t.cycleFirstStartTs,
              ts
            )
          }
          if (t.cycleActiveTs !== undefined) {
            const rtUs = ts - t.cycleActiveTs
            addSample(t.rt, rtUs, t.cycleActiveTs)
            checkViolation(
              ev.coreId,
              TaskType.TASK,
              ev.id,
              t.name,
              'RT',
              rtUs,
              constraint?.maxRtUs,
              t.cycleActiveTs,
              ts
            )
            checkViolation(
              ev.coreId,
              TaskType.TASK,
              ev.id,
              t.name,
              'DEADLINE',
              rtUs,
              constraint?.deadlineUs,
              t.cycleActiveTs,
              ts
            )
          }

          t.cetAccumUs = 0
          t.cycleActiveTs = undefined
          t.cycleFirstStartTs = undefined
          t.hasStartedInCycle = false
          break
        }
      }
    } else if (ev.type === TaskType.ISR) {
      const isr = getIsr(ev.coreId, ev.id)
      const st = ev.status as IsrStatus
      const constraint = constraintMap.get(`${ev.coreId}_${TaskType.ISR}_${ev.id}`)
      let stack = isrStackOnCore.get(ev.coreId)
      if (!stack) {
        stack = []
        isrStackOnCore.set(ev.coreId, stack)
      }

      if (st === IsrStatus.START) {
        // Pause outer ISR or running task
        if (stack.length > 0) {
          const outer = stack[stack.length - 1]
          if (outer.runSegmentStartTs !== undefined) {
            const seg = ts - outer.runSegmentStartTs
            if (seg > 0) {
              outer.cetAccumUs += seg
              outer.totalCetUs += seg
              addCoreBusy(ev.coreId, outer.runSegmentStartTs, ts)
            }
            outer.runSegmentStartTs = undefined
          }
        } else {
          const rt = runningTaskOnCore.get(ev.coreId)
          if (rt && rt.runSegmentStartTs !== undefined) {
            const seg = ts - rt.runSegmentStartTs
            if (seg > 0) {
              rt.cetAccumUs += seg
              rt.totalCetUs += seg
              if (!rt.isIdle) addCoreBusy(ev.coreId, rt.runSegmentStartTs, ts)
            }
            rt.runSegmentStartTs = undefined
          }
        }

        stack.push(isr)
        isr.runCount++
        if (isr.lastCallTs !== undefined) {
          addSample(isr.callInt, ts - isr.lastCallTs, ts)
        }
        isr.lastCallTs = ts
        isr.entryStartTs = ts
        isr.runSegmentStartTs = ts
        isr.cetAccumUs = 0
      } else if (st === IsrStatus.STOP) {
        if (isr.runSegmentStartTs !== undefined) {
          const seg = ts - isr.runSegmentStartTs
          if (seg > 0) {
            isr.cetAccumUs += seg
            isr.totalCetUs += seg
            addCoreBusy(ev.coreId, isr.runSegmentStartTs, ts)
          }
          isr.runSegmentStartTs = undefined
        }
        const entryStart = isr.entryStartTs ?? ts
        if (isr.cetAccumUs > 0) {
          addSample(isr.cet, isr.cetAccumUs, entryStart)
          checkViolation(
            ev.coreId,
            TaskType.ISR,
            ev.id,
            isr.name,
            'CET',
            isr.cetAccumUs,
            constraint?.maxCetUs,
            entryStart,
            ts
          )
        }
        if (isr.entryStartTs !== undefined) {
          const getUs = ts - isr.entryStartTs
          addSample(isr.get, getUs, entryStart)
          checkViolation(
            ev.coreId,
            TaskType.ISR,
            ev.id,
            isr.name,
            'DEADLINE',
            getUs,
            constraint?.deadlineUs,
            entryStart,
            ts
          )
        }
        isr.cetAccumUs = 0
        isr.entryStartTs = undefined

        if (stack.length > 0) {
          stack.pop()
          if (stack.length > 0) {
            stack[stack.length - 1].runSegmentStartTs = ts
          } else {
            const rt = runningTaskOnCore.get(ev.coreId)
            if (rt && rt.runSegmentStartTs === undefined) {
              rt.runSegmentStartTs = ts
            }
          }
        }
      }
    } else if (ev.type === TaskType.SPINLOCK || ev.type === TaskType.RESOURCE) {
      const lock = getLock(ev.coreId, ev.id, ev.type)
      const isAcquire =
        (ev.type === TaskType.SPINLOCK && ev.status === SpinlockStatus.LOCKED) ||
        (ev.type === TaskType.RESOURCE && ev.status === ResourceStatus.START)
      if (isAcquire) {
        lock.acquireCount++
        lock.acquireTs = ts
      } else {
        lock.releaseCount++
        if (lock.acquireTs !== undefined) {
          addSample(lock.hold, ts - lock.acquireTs, lock.acquireTs)
          lock.acquireTs = undefined
        }
      }
    }
  }

  const coreSummaries: CoreTimingSummary[] = Array.from(coreSeen)
    .sort((a, b) => a - b)
    .map((coreId) => {
      const busyUs = coreBusyUs.get(coreId) ?? 0
      const ov = coreOverflows.get(coreId) ?? { count: 0, lost: 0 }
      const loadPercent = spanUs > 0 ? Math.min(100, (busyUs / spanUs) * 100) : 0
      return {
        coreId,
        loadPercent: Number(loadPercent.toFixed(2)),
        busyUs: Number(busyUs.toFixed(2)),
        totalUs: Number(spanUs.toFixed(2)),
        overflowCount: ov.count,
        lostFrames: ov.lost
      }
    })

  const taskSummaries: TaskTimingSummary[] = Array.from(tasks.values()).map((t) => {
    const cet = finalizeAcc(t.cet)
    const get = finalizeAcc(t.get)
    const ipt = finalizeAcc(t.ipt)
    const rt = finalizeAcc(t.rt)
    const act = finalizeAcc(t.actInt)
    const lostPct =
      t.activeCount > 0 ? Math.max(0, ((t.activeCount - t.startCount) / t.activeCount) * 100) : 0
    const constraint = constraintMap.get(`${t.coreId}_${TaskType.TASK}_${t.id}`)
    const jitterPct =
      constraint?.periodUs && constraint.periodUs > 0 && act.max > 0
        ? ((act.max - act.min) / constraint.periodUs) * 100
        : 0

    return {
      coreId: t.coreId,
      id: t.id,
      name: t.name,
      activeCount: t.activeCount,
      startCount: t.startCount,
      terminateCount: t.terminateCount,
      cetMinUs: Number(cet.min.toFixed(2)),
      cetMaxUs: Number(cet.max.toFixed(2)),
      cetAvgUs: Number(cet.avg.toFixed(2)),
      maxCetTsUs: cet.maxTs,
      getMinUs: Number(get.min.toFixed(2)),
      getMaxUs: Number(get.max.toFixed(2)),
      getAvgUs: Number(get.avg.toFixed(2)),
      maxGetTsUs: get.maxTs,
      iptMinUs: Number(ipt.min.toFixed(2)),
      iptMaxUs: Number(ipt.max.toFixed(2)),
      iptAvgUs: Number(ipt.avg.toFixed(2)),
      maxIptTsUs: ipt.maxTs,
      rtMinUs: Number(rt.min.toFixed(2)),
      rtMaxUs: Number(rt.max.toFixed(2)),
      rtAvgUs: Number(rt.avg.toFixed(2)),
      maxRtTsUs: rt.maxTs,
      actIntMinUs: Number(act.min.toFixed(2)),
      actIntMaxUs: Number(act.max.toFixed(2)),
      actIntAvgUs: Number(act.avg.toFixed(2)),
      taskLostPct: Number(lostPct.toFixed(2)),
      jitterPct: Number(jitterPct.toFixed(2)),
      cpuPercent: spanUs > 0 ? Number(((t.totalCetUs / spanUs) * 100).toFixed(2)) : 0
    }
  })

  const isrSummaries: IsrTimingSummary[] = Array.from(isrs.values()).map((isr) => {
    const cet = finalizeAcc(isr.cet)
    const get = finalizeAcc(isr.get)
    const call = finalizeAcc(isr.callInt)
    return {
      coreId: isr.coreId,
      id: isr.id,
      name: isr.name,
      runCount: isr.runCount,
      cetMinUs: Number(cet.min.toFixed(2)),
      cetMaxUs: Number(cet.max.toFixed(2)),
      cetAvgUs: Number(cet.avg.toFixed(2)),
      maxCetTsUs: cet.maxTs,
      getMinUs: Number(get.min.toFixed(2)),
      getMaxUs: Number(get.max.toFixed(2)),
      getAvgUs: Number(get.avg.toFixed(2)),
      callIntMinUs: Number(call.min.toFixed(2)),
      callIntMaxUs: Number(call.max.toFixed(2)),
      callIntAvgUs: Number(call.avg.toFixed(2)),
      cpuPercent: spanUs > 0 ? Number(((isr.totalCetUs / spanUs) * 100).toFixed(2)) : 0
    }
  })

  const lockSummaries: LockTimingSummary[] = Array.from(locks.values()).map((l) => {
    const h = finalizeAcc(l.hold)
    return {
      coreId: l.coreId,
      id: l.id,
      type: l.type,
      name: l.name,
      acquireCount: l.acquireCount,
      releaseCount: l.releaseCount,
      holdMinUs: Number(h.min.toFixed(2)),
      holdMaxUs: Number(h.max.toFixed(2)),
      holdAvgUs: Number(h.avg.toFixed(2)),
      maxHoldTsUs: h.maxTs
    }
  })

  return {
    startUs,
    endUs,
    spanUs,
    cores: coreSummaries,
    tasks: taskSummaries,
    isrs: isrSummaries,
    locks: lockSummaries,
    violations
  }
}

/**
 * Attributes a specific Task execution instance around `target.tsUs` into:
 * RT = IPT + CET (own run) + Wait + Preempted by [each ISR / higher-priority Task].
 */
export function analyzeInstanceAttribution(
  events: OsEvent[],
  target: { coreId: number; taskId: number; tsUs: number },
  nameLookup: NameLookupFn
): InstanceAttribution | null {
  // Find task events for target on coreId
  let cycleActiveIdx = -1
  let cycleStartIdx = -1
  let cycleEndIdx = -1

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]
    if (ev.coreId !== target.coreId) continue
    if (ev.type !== TaskType.TASK || ev.id !== target.taskId) continue
    const ts = getExactUs(ev)

    if (ts <= target.tsUs) {
      if (ev.status === TaskStatus.ACTIVE) {
        cycleActiveIdx = i
        cycleStartIdx = -1
      } else if (ev.status === TaskStatus.START && cycleStartIdx === -1) {
        cycleStartIdx = i
      } else if (ev.status === TaskStatus.TERMINATE && ts < target.tsUs) {
        cycleActiveIdx = -1
        cycleStartIdx = -1
      }
    } else if (ev.status === TaskStatus.TERMINATE) {
      cycleEndIdx = i
      break
    }
  }

  const anchorStartIdx = cycleActiveIdx >= 0 ? cycleActiveIdx : cycleStartIdx
  if (anchorStartIdx < 0) return null
  if (cycleEndIdx < 0) {
    // Fall back to last event for this task on core
    for (let i = anchorStartIdx; i < events.length; i++) {
      const ev = events[i]
      if (ev.coreId === target.coreId && ev.type === TaskType.TASK && ev.id === target.taskId) {
        cycleEndIdx = i
      }
    }
  }
  if (cycleEndIdx <= anchorStartIdx) return null

  const activeTsUs = getExactUs(events[anchorStartIdx])
  const startTsUs = cycleStartIdx >= 0 ? getExactUs(events[cycleStartIdx]) : activeTsUs
  const endTsUs = getExactUs(events[cycleEndIdx])
  const rtUs = Math.max(0, endTsUs - activeTsUs)
  const getUs = Math.max(0, endTsUs - startTsUs)
  const iptUs = Math.max(0, startTsUs - activeTsUs)

  let cetUs = 0
  let waitUs = 0
  let preemptedUs = 0
  let ownRunStart: number | undefined
  let ownWaitStart: number | undefined
  let inOwnCycle = false

  const preemptorMap = new Map<
    string,
    { coreId: number; type: TaskType; id: number; name: string; durationUs: number; count: number }
  >()
  const openOtherRun = new Map<string, { startUs: number; type: TaskType; id: number }>()

  const addPreemptor = (type: TaskType, id: number, durUs: number) => {
    if (durUs <= 0) return
    const key = `${type}_${id}`
    let entry = preemptorMap.get(key)
    if (!entry) {
      entry = {
        coreId: target.coreId,
        type,
        id,
        name: nameLookup(target.coreId, type, id),
        durationUs: 0,
        count: 0
      }
      preemptorMap.set(key, entry)
    }
    entry.durationUs += durUs
    entry.count++
    preemptedUs += durUs
  }

  for (let i = anchorStartIdx; i <= cycleEndIdx; i++) {
    const ev = events[i]
    if (ev.coreId !== target.coreId) continue
    const ts = getExactUs(ev)

    if (ev.type === TaskType.TASK && ev.id === target.taskId) {
      const st = ev.status as TaskStatus
      if (st === TaskStatus.START) {
        inOwnCycle = true
        ownRunStart = ts
        if (ownWaitStart !== undefined) {
          waitUs += Math.max(0, ts - ownWaitStart)
          ownWaitStart = undefined
        }
      } else if (st === TaskStatus.PREEMPT) {
        if (ownRunStart !== undefined) {
          cetUs += Math.max(0, ts - ownRunStart)
          ownRunStart = undefined
        }
      } else if (st === TaskStatus.WAIT) {
        if (ownRunStart !== undefined) {
          cetUs += Math.max(0, ts - ownRunStart)
          ownRunStart = undefined
        }
        ownWaitStart = ts
      } else if (st === TaskStatus.RELEASE) {
        if (ownWaitStart !== undefined) {
          waitUs += Math.max(0, ts - ownWaitStart)
          ownWaitStart = undefined
        }
      } else if (st === TaskStatus.TERMINATE) {
        if (ownRunStart !== undefined) {
          cetUs += Math.max(0, ts - ownRunStart)
          ownRunStart = undefined
        }
        inOwnCycle = false
      }
      continue
    }

    // Track other tasks / ISRs running during our task's active window [startTsUs..endTsUs]
    if (!inOwnCycle) continue
    if (ev.type === TaskType.ISR) {
      const k = `${TaskType.ISR}_${ev.id}`
      if (ev.status === IsrStatus.START) {
        // Pause target task's own run while ISR executes
        if (ownRunStart !== undefined) {
          cetUs += Math.max(0, ts - ownRunStart)
          ownRunStart = undefined
        }
        openOtherRun.set(k, { startUs: ts, type: TaskType.ISR, id: ev.id })
      } else if (ev.status === IsrStatus.STOP) {
        const open = openOtherRun.get(k)
        if (open) {
          addPreemptor(TaskType.ISR, ev.id, ts - open.startUs)
          openOtherRun.delete(k)
        }
        // Resume target task run if no other ISR/task is open and not waiting
        if (openOtherRun.size === 0 && ownWaitStart === undefined) {
          ownRunStart = ts
        }
      }
    } else if (ev.type === TaskType.TASK) {
      const k = `${TaskType.TASK}_${ev.id}`
      if (ev.status === TaskStatus.START) {
        openOtherRun.set(k, { startUs: ts, type: TaskType.TASK, id: ev.id })
      } else if (
        ev.status === TaskStatus.PREEMPT ||
        ev.status === TaskStatus.WAIT ||
        ev.status === TaskStatus.TERMINATE
      ) {
        const open = openOtherRun.get(k)
        if (open) {
          addPreemptor(TaskType.TASK, ev.id, ts - open.startUs)
          openOtherRun.delete(k)
        }
      }
    }
  }

  const preemptors = Array.from(preemptorMap.values())
    .map((p) => ({ ...p, durationUs: Number(p.durationUs.toFixed(2)) }))
    .sort((a, b) => b.durationUs - a.durationUs)

  return {
    coreId: target.coreId,
    taskId: target.taskId,
    taskName: nameLookup(target.coreId, TaskType.TASK, target.taskId),
    activeTsUs,
    startTsUs,
    endTsUs,
    rtUs: Number(rtUs.toFixed(2)),
    getUs: Number(getUs.toFixed(2)),
    cetUs: Number(cetUs.toFixed(2)),
    iptUs: Number(iptUs.toFixed(2)),
    waitUs: Number(waitUs.toFixed(2)),
    preemptedUs: Number(preemptedUs.toFixed(2)),
    preemptors
  }
}

/**
 * Computes execution-time histogram buckets and scatter plot points (with p50/p95/p99)
 * for a given Task or ISR.
 */
export function computeDistribution(
  events: OsEvent[],
  target: { coreId: number; type: TaskType; id: number; metric: 'CET' | 'GET' | 'RT' | 'IPT' },
  nameLookup: NameLookupFn,
  range?: { startUs: number; endUs: number },
  maxPoints = 1500,
  binCount = 24
): DistributionResult {
  const entityName = nameLookup(target.coreId, target.type, target.id)
  const samples: Array<{ tsUs: number; durationUs: number }> = []

  let activeTs: number | undefined
  let firstStartTs: number | undefined
  let runStartTs: number | undefined
  let cetAccum = 0
  let started = false
  let isrDepth = 0

  for (const ev of events) {
    if (ev.coreId !== target.coreId) continue
    const ts = getExactUs(ev)
    if (range && (ts < range.startUs || ts > range.endUs)) continue

    if (ev.type === TaskType.OVERFLOW) {
      activeTs = undefined
      firstStartTs = undefined
      runStartTs = undefined
      cetAccum = 0
      started = false
      isrDepth = 0
      continue
    }

    if (target.type === TaskType.TASK) {
      if (ev.type === TaskType.ISR) {
        if (ev.status === IsrStatus.START) {
          if (isrDepth === 0 && runStartTs !== undefined) {
            cetAccum += Math.max(0, ts - runStartTs)
            runStartTs = undefined
          }
          isrDepth++
        } else if (ev.status === IsrStatus.STOP && isrDepth > 0) {
          isrDepth--
          if (isrDepth === 0 && started && runStartTs === undefined && firstStartTs !== undefined) {
            runStartTs = ts
          }
        }
        continue
      }
      if (ev.type !== TaskType.TASK || ev.id !== target.id) continue
      const st = ev.status as TaskStatus
      if (st === TaskStatus.ACTIVE) {
        activeTs = ts
        firstStartTs = undefined
        cetAccum = 0
        started = false
      } else if (st === TaskStatus.START) {
        if (!started) {
          started = true
          firstStartTs = ts
          if (target.metric === 'IPT' && activeTs !== undefined) {
            samples.push({ tsUs: activeTs, durationUs: Math.max(0, ts - activeTs) })
          }
        }
        runStartTs = ts
      } else if (st === TaskStatus.PREEMPT || st === TaskStatus.WAIT) {
        if (runStartTs !== undefined) {
          cetAccum += Math.max(0, ts - runStartTs)
          runStartTs = undefined
        }
      } else if (st === TaskStatus.TERMINATE) {
        if (runStartTs !== undefined) {
          cetAccum += Math.max(0, ts - runStartTs)
          runStartTs = undefined
        }
        if (target.metric === 'CET' && cetAccum > 0) {
          samples.push({ tsUs: firstStartTs ?? activeTs ?? ts, durationUs: cetAccum })
        } else if (target.metric === 'GET' && firstStartTs !== undefined) {
          samples.push({ tsUs: firstStartTs, durationUs: Math.max(0, ts - firstStartTs) })
        } else if (target.metric === 'RT' && activeTs !== undefined) {
          samples.push({ tsUs: activeTs, durationUs: Math.max(0, ts - activeTs) })
        }
        activeTs = undefined
        firstStartTs = undefined
        cetAccum = 0
        started = false
      }
    } else if (target.type === TaskType.ISR) {
      if (ev.type !== TaskType.ISR || ev.id !== target.id) continue
      if (ev.status === IsrStatus.START) {
        firstStartTs = ts
      } else if (ev.status === IsrStatus.STOP && firstStartTs !== undefined) {
        samples.push({ tsUs: firstStartTs, durationUs: Math.max(0, ts - firstStartTs) })
        firstStartTs = undefined
      }
    }
  }

  if (samples.length === 0) {
    return {
      metric: target.metric,
      entityName,
      count: 0,
      minUs: 0,
      maxUs: 0,
      avgUs: 0,
      p50Us: 0,
      p95Us: 0,
      p99Us: 0,
      buckets: [],
      points: []
    }
  }

  const sortedDurs = samples.map((s) => s.durationUs).sort((a, b) => a - b)
  const minUs = sortedDurs[0]
  const maxUs = sortedDurs[sortedDurs.length - 1]
  const sum = sortedDurs.reduce((acc, v) => acc + v, 0)
  const avgUs = sum / sortedDurs.length
  const pct = (p: number) =>
    sortedDurs[Math.min(sortedDurs.length - 1, Math.floor(p * sortedDurs.length))]

  const effectiveBins = Math.max(1, Math.min(binCount, samples.length))
  const span = Math.max(1e-6, maxUs - minUs)
  const step = span / effectiveBins
  const buckets = Array.from({ length: effectiveBins }, (_, i) => ({
    fromUs: Number((minUs + i * step).toFixed(2)),
    toUs: Number((minUs + (i + 1) * step).toFixed(2)),
    count: 0
  }))
  for (const s of samples) {
    const idx = Math.min(effectiveBins - 1, Math.floor((s.durationUs - minUs) / step))
    buckets[idx].count++
  }

  // Peak-preserving downsampling for scatter plot when samples > maxPoints
  let points = samples
  if (samples.length > maxPoints) {
    const stride = samples.length / maxPoints
    const sampled: Array<{ tsUs: number; durationUs: number }> = []
    for (let i = 0; i < maxPoints; i++) {
      const from = Math.floor(i * stride)
      const to = Math.min(samples.length, Math.floor((i + 1) * stride))
      let peak = samples[from]
      for (let j = from + 1; j < to; j++) {
        if (samples[j].durationUs > peak.durationUs) peak = samples[j]
      }
      sampled.push(peak)
    }
    points = sampled
  }

  return {
    metric: target.metric,
    entityName,
    count: samples.length,
    minUs: Number(minUs.toFixed(2)),
    maxUs: Number(maxUs.toFixed(2)),
    avgUs: Number(avgUs.toFixed(2)),
    p50Us: Number(pct(0.5).toFixed(2)),
    p95Us: Number(pct(0.95).toFixed(2)),
    p99Us: Number(pct(0.99).toFixed(2)),
    buckets,
    points
  }
}

/**
 * Computes windowed CPU Load % time series for a core over [rangeStartUs, rangeEndUs].
 */
export function computeCpuLoadSeries(
  events: OsEvent[],
  coreId: number,
  rangeStartUs: number,
  rangeEndUs: number,
  bucketCount: number,
  nameLookup: NameLookupFn,
  idleTaskKeys?: Set<string>
): CpuLoadPoint[] {
  const span = rangeEndUs - rangeStartUs
  if (span <= 0 || bucketCount <= 0) return []
  const bins = Math.max(4, Math.min(400, Math.floor(bucketCount)))
  const binWidth = span / bins
  const busy = new Float64Array(bins)

  const addBusyInterval = (s: number, e: number) => {
    const cs = Math.max(s, rangeStartUs)
    const ce = Math.min(e, rangeEndUs)
    if (ce <= cs) return
    const firstBin = Math.max(0, Math.floor((cs - rangeStartUs) / binWidth))
    const lastBin = Math.min(bins - 1, Math.floor((ce - rangeStartUs) / binWidth))
    for (let b = firstBin; b <= lastBin; b++) {
      const bs = rangeStartUs + b * binWidth
      const be = bs + binWidth
      const overlap = Math.min(ce, be) - Math.max(cs, bs)
      if (overlap > 0) busy[b] += overlap
    }
  }

  let runningTaskId: number | null = null
  let runningTaskIsIdle = false
  let runSegStart: number | undefined
  let isrDepth = 0
  let isrSegStart: number | undefined

  for (const ev of events) {
    if (ev.coreId !== coreId) continue
    const ts = getExactUs(ev)
    if (ts > rangeEndUs) break

    if (ev.type === TaskType.OVERFLOW) {
      runningTaskId = null
      runSegStart = undefined
      isrDepth = 0
      isrSegStart = undefined
      continue
    }

    if (ev.type === TaskType.ISR) {
      if (ev.status === IsrStatus.START) {
        if (isrDepth === 0) {
          if (runSegStart !== undefined && !runningTaskIsIdle) {
            addBusyInterval(runSegStart, ts)
          }
          runSegStart = undefined
          isrSegStart = ts
        }
        isrDepth++
      } else if (ev.status === IsrStatus.STOP && isrDepth > 0) {
        isrDepth--
        if (isrDepth === 0) {
          if (isrSegStart !== undefined) {
            addBusyInterval(isrSegStart, ts)
            isrSegStart = undefined
          }
          if (runningTaskId !== null) {
            runSegStart = ts
          }
        }
      }
    } else if (ev.type === TaskType.TASK) {
      const st = ev.status as TaskStatus
      if (st === TaskStatus.START) {
        if (runSegStart !== undefined && !runningTaskIsIdle) {
          addBusyInterval(runSegStart, ts)
        }
        runningTaskId = ev.id
        const idleKey = `${coreId}_${ev.id}_${TaskType.TASK}`
        runningTaskIsIdle = idleTaskKeys
          ? idleTaskKeys.has(idleKey)
          : isIdleName(nameLookup(coreId, TaskType.TASK, ev.id))
        runSegStart = isrDepth === 0 ? ts : undefined
      } else if (
        st === TaskStatus.PREEMPT ||
        st === TaskStatus.WAIT ||
        st === TaskStatus.TERMINATE
      ) {
        if (runningTaskId === ev.id) {
          if (runSegStart !== undefined && !runningTaskIsIdle) {
            addBusyInterval(runSegStart, ts)
          }
          runningTaskId = null
          runSegStart = undefined
        }
      }
    }
  }

  // Close trailing open execution at rangeEndUs
  if (isrSegStart !== undefined) addBusyInterval(isrSegStart, rangeEndUs)
  else if (runSegStart !== undefined && !runningTaskIsIdle) addBusyInterval(runSegStart, rangeEndUs)

  const points: CpuLoadPoint[] = []
  for (let b = 0; b < bins; b++) {
    const loadPct = Math.min(100, (busy[b] / binWidth) * 100)
    points.push({
      tsUs: rangeStartUs + (b + 0.5) * binWidth,
      loadPct: Number(loadPct.toFixed(1))
    })
  }
  return points
}

/**
 * Extracts causal arrows (activation & preemption relationships) in [rangeStartUs, rangeEndUs].
 */
export function extractCausalArrows(
  events: OsEvent[],
  rangeStartUs: number,
  rangeEndUs: number,
  absoluteStart: bigint,
  makeRowId: (coreId: number, id: number, type: number) => number,
  maxArrows = 250
): TimelineChart.TimeGraphArrow[] {
  const arrows: TimelineChart.TimeGraphArrow[] = []
  const currentActorByCore = new Map<number, { rowId: number; ts: number }>()

  for (const ev of events) {
    const ts = ev.ts
    if (ts < rangeStartUs) {
      if (ev.type === TaskType.TASK && ev.status === TaskStatus.START) {
        currentActorByCore.set(ev.coreId, {
          rowId: makeRowId(ev.coreId, ev.id, TaskType.TASK),
          ts
        })
      } else if (ev.type === TaskType.ISR && ev.status === IsrStatus.START) {
        currentActorByCore.set(ev.coreId, {
          rowId: makeRowId(ev.coreId, ev.id, TaskType.ISR),
          ts
        })
      }
      continue
    }
    if (ts > rangeEndUs || arrows.length >= maxArrows) break

    const curActor = currentActorByCore.get(ev.coreId)
    const dstRowId = makeRowId(ev.coreId, ev.id, ev.type)

    if (ev.type === TaskType.TASK) {
      if (ev.status === TaskStatus.ACTIVE || ev.status === TaskStatus.RELEASE) {
        if (curActor && curActor.rowId !== dstRowId) {
          const tBig = BigInt(Math.trunc(ts)) - absoluteStart
          arrows.push({
            sourceId: curActor.rowId,
            destinationId: dstRowId,
            range: { start: tBig, end: tBig },
            data: { kind: ev.status === TaskStatus.ACTIVE ? 'activate' : 'release' }
          })
        }
      } else if (ev.status === TaskStatus.START) {
        if (curActor && curActor.rowId !== dstRowId) {
          const tBig = BigInt(Math.trunc(ts)) - absoluteStart
          arrows.push({
            sourceId: curActor.rowId,
            destinationId: dstRowId,
            range: { start: tBig, end: tBig },
            data: { kind: 'switch' }
          })
        }
        currentActorByCore.set(ev.coreId, { rowId: dstRowId, ts })
      } else if (ev.status === TaskStatus.TERMINATE || ev.status === TaskStatus.WAIT) {
        if (curActor && curActor.rowId === dstRowId) {
          currentActorByCore.delete(ev.coreId)
        }
      }
    } else if (ev.type === TaskType.ISR) {
      if (ev.status === IsrStatus.START) {
        if (curActor && curActor.rowId !== dstRowId) {
          const tBig = BigInt(Math.trunc(ts)) - absoluteStart
          arrows.push({
            sourceId: curActor.rowId,
            destinationId: dstRowId,
            range: { start: tBig, end: tBig },
            data: { kind: 'preempt' }
          })
        }
        currentActorByCore.set(ev.coreId, { rowId: dstRowId, ts })
      }
    } else if (ev.type === TaskType.OVERFLOW) {
      currentActorByCore.delete(ev.coreId)
    }
  }

  return arrows
}

/**
 * Builds a flat sequence of "currently executing actor" segments for a Core Summary Lane.
 */
export function buildCoreSummarySegments(
  events: OsEvent[],
  coreId: number,
  rangeStartUs: number,
  rangeEndUs: number
): CoreSummarySegment[] {
  const segments: CoreSummarySegment[] = []
  let activeTask: { id: number; status: number } | null = null
  const isrStack: Array<{ id: number }> = []
  let curStart: number | undefined
  let curActor: { type: TaskType; id: number; status: number } | null = null

  const emitCurrent = (endTs: number) => {
    if (curActor && curStart !== undefined && endTs > curStart) {
      if (endTs > rangeStartUs && curStart < rangeEndUs) {
        segments.push({
          startUs: curStart,
          endUs: endTs,
          coreId,
          type: curActor.type,
          id: curActor.id,
          status: curActor.status
        })
      }
    }
  }

  for (const ev of events) {
    if (ev.coreId !== coreId) continue
    const ts = ev.ts
    if (ts > rangeEndUs) {
      emitCurrent(rangeEndUs)
      curActor = null
      break
    }

    if (ev.type === TaskType.OVERFLOW) {
      emitCurrent(ev.prevTs ?? ts)
      const gapStart = ev.prevTs ?? ts
      if (ts >= rangeStartUs && gapStart <= rangeEndUs) {
        segments.push({
          startUs: gapStart,
          endUs: Math.max(gapStart, ts),
          coreId,
          type: TaskType.OVERFLOW,
          id: 0,
          status: 0,
          isOverflow: true,
          lostCount: ev.lostCount ?? 1
        })
      }
      activeTask = null
      isrStack.length = 0
      curActor = null
      curStart = undefined
      continue
    }

    if (ev.type === TaskType.ISR) {
      if (ev.status === IsrStatus.START) {
        emitCurrent(ts)
        isrStack.push({ id: ev.id })
        curActor = { type: TaskType.ISR, id: ev.id, status: IsrStatus.START }
        curStart = ts
      } else if (ev.status === IsrStatus.STOP) {
        emitCurrent(ts)
        if (isrStack.length > 0) isrStack.pop()
        if (isrStack.length > 0) {
          curActor = {
            type: TaskType.ISR,
            id: isrStack[isrStack.length - 1].id,
            status: IsrStatus.START
          }
          curStart = ts
        } else if (activeTask) {
          curActor = { type: TaskType.TASK, id: activeTask.id, status: TaskStatus.START }
          curStart = ts
        } else {
          curActor = null
          curStart = undefined
        }
      }
    } else if (ev.type === TaskType.TASK) {
      const st = ev.status as TaskStatus
      if (st === TaskStatus.START) {
        if (isrStack.length === 0) {
          emitCurrent(ts)
          curActor = { type: TaskType.TASK, id: ev.id, status: TaskStatus.START }
          curStart = ts
        }
        activeTask = { id: ev.id, status: TaskStatus.START }
      } else if (
        st === TaskStatus.PREEMPT ||
        st === TaskStatus.WAIT ||
        st === TaskStatus.TERMINATE
      ) {
        if (activeTask && activeTask.id === ev.id) {
          if (isrStack.length === 0) {
            emitCurrent(ts)
            curActor = null
            curStart = undefined
          }
          activeTask = null
        }
      }
    }
  }

  return segments
}

/**
 * Computes normalized [0..1] activity density across `bins` for the Navigator heatmap.
 */
export function computeActivityHeatmap(
  events: OsEvent[],
  absoluteStartUs: number,
  totalLengthUs: number,
  bins = 200
): number[] {
  if (events.length === 0 || totalLengthUs <= 0 || bins <= 0) return []
  const counts = new Uint32Array(bins)
  const invSpan = bins / totalLengthUs
  let maxCount = 0

  for (let i = 0; i < events.length; i++) {
    const idx = Math.floor((events[i].ts - absoluteStartUs) * invSpan)
    if (idx >= 0 && idx < bins) {
      const c = ++counts[idx]
      if (c > maxCount) maxCount = c
    }
  }

  if (maxCount === 0) return Array(bins).fill(0)
  const out: number[] = new Array(bins)
  const invMax = 1 / maxCount
  for (let i = 0; i < bins; i++) {
    out[i] = counts[i] * invMax
  }
  return out
}
