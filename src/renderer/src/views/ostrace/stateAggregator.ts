import {
  OsEvent,
  TaskType,
  TaskStatus,
  IsrStatus,
  SpinlockStatus,
  ResourceStatus
} from 'nodeCan/osEvent'
import { TimelineChart } from './timeline/time-graph-model'
import type { CoreSummarySegment } from './timingAnalyzer'

export interface AggregatedRowResult {
  states: TimelineChart.TimeGraphState[]
  prevPossibleState: bigint
  nextPossibleState: bigint
}

export interface LodBucket {
  startTs: number
  endTs: number
  domCur: OsEvent
  lastNext: OsEvent
  domPrio: number
  count: number
}

export interface LodLevel {
  bucketUs: number
  buckets: LodBucket[]
}

export interface RowLodIndex {
  eventCount: number
  levels: LodLevel[]
}

const LOD_EVENT_THRESHOLD = 4000
const LOD_BUCKET_SIZES = [1000, 10_000] // 1ms and 10ms mipmap levels

/**
 * Binary search to find the first event index where ts >= targetTs.
 */
export function binarySearchFirst(evts: OsEvent[], targetTs: number): number {
  let left = 0
  let right = evts.length - 1
  let result = evts.length

  while (left <= right) {
    const mid = (left + right) >>> 1
    if (evts[mid].ts >= targetTs) {
      result = mid
      right = mid - 1
    } else {
      left = mid + 1
    }
  }

  return result
}

/**
 * Binary search to find the last event index where ts <= targetTs.
 */
export function binarySearchLast(evts: OsEvent[], targetTs: number): number {
  let left = 0
  let right = evts.length - 1
  let result = -1

  while (left <= right) {
    const mid = (left + right) >>> 1
    if (evts[mid].ts <= targetTs) {
      result = mid
      left = mid + 1
    } else {
      right = mid - 1
    }
  }

  return result
}

function binarySearchLodFirst(buckets: LodBucket[], targetTs: number): number {
  let left = 0
  let right = buckets.length - 1
  let result = buckets.length
  while (left <= right) {
    const mid = (left + right) >>> 1
    if (buckets[mid].endTs >= targetTs) {
      result = mid
      right = mid - 1
    } else {
      left = mid + 1
    }
  }
  return result
}

/**
 * Matches stateStyleProvider visual importance:
 *   4 = OVERFLOW hazard marker
 *   3 = running TASK (START), ISR, SPINLOCK (LOCKED), RESOURCE (START)
 *   2 = ready / preempted TASK (ACTIVE / RELEASE / PREEMPT)
 *   1 = waiting TASK (WAIT)
 */
function getStatePriority(cur: OsEvent): number {
  if (cur.type === TaskType.OVERFLOW) return 4
  if (cur.type === TaskType.ISR) return 3
  if (cur.type === TaskType.SPINLOCK || cur.type === TaskType.RESOURCE) return 3
  if (cur.type === TaskType.TASK) {
    if (cur.status === TaskStatus.START) return 3
    if (cur.status === TaskStatus.WAIT) return 1
    return 2
  }
  return 0
}

function isValidStatePair(cur: OsEvent, next: OsEvent | undefined): boolean {
  if (!next) return false
  if (cur.type === TaskType.TASK) {
    return cur.status !== TaskStatus.TERMINATE
  }
  if (cur.type === TaskType.ISR) {
    return cur.status === IsrStatus.START && next.status === IsrStatus.STOP
  }
  if (cur.type === TaskType.SPINLOCK) {
    return cur.status === SpinlockStatus.LOCKED && next.status === SpinlockStatus.UNLOCKED
  }
  if (cur.type === TaskType.RESOURCE) {
    return cur.status === ResourceStatus.START && next.status === ResourceStatus.STOP
  }
  return false
}

/**
 * Builds a 2-level pre-aggregated LOD (mipmap) pyramid for rows with many events.
 * Enables sub-millisecond overview queries even on 1,000,000+ event traces.
 */
export function buildRowLodIndex(evts: OsEvent[]): RowLodIndex | undefined {
  if (evts.length < LOD_EVENT_THRESHOLD) return undefined

  const originTs = evts[0].ts
  const levels: LodLevel[] = []

  // Level 0 (finest LOD) built directly from raw events
  const baseBucketUs = LOD_BUCKET_SIZES[0]
  const invBase = 1 / baseBucketUs
  const baseBuckets: LodBucket[] = []

  let curBucketIdx = -1
  let bStart = 0
  let bEnd = 0
  let bDomCur!: OsEvent
  let bDomPrio = -1
  let bLastNext!: OsEvent
  let bCount = 0

  const pushBase = () => {
    if (curBucketIdx < 0) return
    baseBuckets.push({
      startTs: bStart,
      endTs: bEnd,
      domCur: bDomCur,
      lastNext: bLastNext,
      domPrio: bDomPrio,
      count: bCount
    })
    curBucketIdx = -1
  }

  for (let i = 0; i < evts.length - 1; i++) {
    const cur = evts[i]
    const next = evts[i + 1]
    if (!isValidStatePair(cur, next)) continue

    const startTs = cur.ts
    const endTs = next.ts
    const prio = getStatePriority(cur)
    const idx = Math.floor((startTs - originTs) * invBase)

    if (idx === curBucketIdx) {
      if (endTs >= bEnd) {
        bEnd = endTs
        bLastNext = next
      }
      if (prio > bDomPrio) {
        bDomPrio = prio
        bDomCur = cur
      }
      bCount++
    } else {
      pushBase()
      curBucketIdx = idx
      bStart = startTs
      bEnd = endTs
      bDomCur = cur
      bDomPrio = prio
      bLastNext = next
      bCount = 1
    }
  }
  pushBase()
  levels.push({ bucketUs: baseBucketUs, buckets: baseBuckets })

  // Higher LOD levels built directly from the previous LOD level
  for (let l = 1; l < LOD_BUCKET_SIZES.length; l++) {
    const prevBuckets = levels[l - 1].buckets
    const bucketUs = LOD_BUCKET_SIZES[l]
    const invUs = 1 / bucketUs
    const out: LodBucket[] = []
    let pIdx = -1
    let pStart = 0
    let pEnd = 0
    let pDomCur!: OsEvent
    let pDomPrio = -1
    let pLastNext!: OsEvent
    let pCount = 0

    const pushCoarse = () => {
      if (pIdx < 0) return
      out.push({
        startTs: pStart,
        endTs: pEnd,
        domCur: pDomCur,
        lastNext: pLastNext,
        domPrio: pDomPrio,
        count: pCount
      })
      pIdx = -1
    }

    for (let i = 0; i < prevBuckets.length; i++) {
      const b = prevBuckets[i]
      const idx = Math.floor((b.startTs - originTs) * invUs)
      if (idx === pIdx) {
        if (b.endTs >= pEnd) {
          pEnd = b.endTs
          pLastNext = b.lastNext
        }
        if (b.domPrio > pDomPrio) {
          pDomPrio = b.domPrio
          pDomCur = b.domCur
        }
        pCount += b.count
      } else {
        pushCoarse()
        pIdx = idx
        pStart = b.startTs
        pEnd = b.endTs
        pDomCur = b.domCur
        pDomPrio = b.domPrio
        pLastNext = b.lastNext
        pCount = b.count
      }
    }
    pushCoarse()
    levels.push({ bucketUs, buckets: out })
  }

  return { eventCount: evts.length, levels }
}

/**
 * Appends overflow hazard overlay states for any packet-loss gaps on this core
 * that intersect `[rangeStartTs, rangeEndTs]`.
 */
function appendOverflowOverlays(
  states: TimelineChart.TimeGraphState[],
  coreOverflows: OsEvent[] | undefined,
  absoluteStart: bigint,
  rangeStartTs: number,
  rangeEndTs: number
) {
  if (!coreOverflows || coreOverflows.length === 0) return
  for (let i = 0; i < coreOverflows.length; i++) {
    const ov = coreOverflows[i]
    const sTs = ov.prevTs !== undefined ? ov.prevTs : ov.ts
    const eTs = ov.ts
    if (eTs < rangeStartTs || sTs > rangeEndTs) continue
    states.push({
      id: `overflow_${ov.coreId}_${sTs}_${eTs}_${i}`,
      label: `LOST(${ov.lostCount ?? 1})`,
      range: {
        start: BigInt(Math.trunc(sTs)) - absoluteStart,
        end: BigInt(Math.trunc(Math.max(eTs, sTs))) - absoluteStart
      },
      data: {
        cur: ov,
        next: ov,
        isOverflow: true,
        lostCount: ov.lostCount ?? 1,
        style: {}
      }
    } as unknown as TimelineChart.TimeGraphState)
  }
}

/**
 * Checks whether an interval `[startTs, endTs]` crosses an overflow gap on this core.
 * If so, returns the truncated end timestamp (`ov.prevTs`), breaking dangling states.
 */
function findOverflowCut(
  coreOverflows: OsEvent[] | undefined,
  startTs: number,
  endTs: number
): number | null {
  if (!coreOverflows || coreOverflows.length === 0) return null
  for (let i = 0; i < coreOverflows.length; i++) {
    const ov = coreOverflows[i]
    const gapStart = ov.prevTs !== undefined ? ov.prevTs : ov.ts
    if (gapStart > startTs && gapStart < endTs) {
      return gapStart
    }
    if (ov.ts > startTs && ov.ts < endTs) {
      return Math.max(startTs, gapStart)
    }
  }
  return null
}

function buildFromLodLevel(
  level: LodLevel,
  absoluteStart: bigint,
  rangeStartTs: number,
  rangeEndTs: number,
  res: number,
  prevPossibleState: bigint,
  nextPossibleState: bigint,
  coreOverflows?: OsEvent[]
): AggregatedRowResult {
  const buckets = level.buckets
  const states: TimelineChart.TimeGraphState[] = []
  if (buckets.length === 0) {
    appendOverflowOverlays(states, coreOverflows, absoluteStart, rangeStartTs, rangeEndTs)
    return { states, prevPossibleState, nextPossibleState }
  }

  const invRes = 1 / res
  const firstIdx = binarySearchLodFirst(buckets, rangeStartTs)

  let hasRun = false
  let runFirstCol = 0
  let runLastCol = 0
  let runStartTs = 0
  let runEndTs = 0
  let runDomCur!: OsEvent
  let runDomPrio = -1
  let runLastNext!: OsEvent
  let runCount = 0

  const flushRun = () => {
    if (!hasRun) return
    hasRun = false
    const startBig = BigInt(Math.trunc(runStartTs)) - absoluteStart
    let visualEndTs = runEndTs
    if (runLastCol > runFirstCol) {
      const colEndTs = Math.min(rangeEndTs, Math.ceil(rangeStartTs + (runLastCol + 1) * res))
      if (colEndTs > visualEndTs) visualEndTs = colEndTs
    }
    const endBig = BigInt(Math.trunc(visualEndTs)) - absoluteStart
    const curEvent: OsEvent =
      runDomCur.ts === runStartTs ? runDomCur : { ...runDomCur, ts: runStartTs }
    states.push({
      id: `${curEvent.coreId}_${curEvent.id}_${curEvent.type}_${runStartTs}_m${runCount}`,
      label: undefined,
      range: { start: startBig, end: endBig },
      data: {
        cur: curEvent,
        next: runLastNext,
        mergedCount: runCount,
        style: {}
      }
    } as unknown as TimelineChart.TimeGraphState)
  }

  for (let i = firstIdx; i < buckets.length; i++) {
    const b = buckets[i]
    if (b.startTs > rangeEndTs) break
    if (b.endTs < rangeStartTs) continue

    const startCol = Math.floor((Math.max(b.startTs, rangeStartTs) - rangeStartTs) * invRes)
    const endCol = Math.floor((Math.min(b.endTs, rangeEndTs) - rangeStartTs) * invRes)

    if (hasRun && startCol <= runLastCol + 1 && b.domPrio === runDomPrio) {
      if (endCol > runLastCol) runLastCol = endCol
      if (b.endTs >= runEndTs) {
        runEndTs = b.endTs
        runLastNext = b.lastNext
      }
      runCount += b.count
    } else if (hasRun && startCol === runLastCol && b.domPrio > runDomPrio) {
      // Upgrade same pixel column to higher priority
      runDomPrio = b.domPrio
      runDomCur = b.domCur
      if (endCol > runLastCol) runLastCol = endCol
      if (b.endTs >= runEndTs) {
        runEndTs = b.endTs
        runLastNext = b.lastNext
      }
      runCount += b.count
    } else {
      flushRun()
      hasRun = true
      runFirstCol = startCol
      runLastCol = Math.max(startCol, endCol)
      runStartTs = b.startTs
      runEndTs = b.endTs
      runDomCur = b.domCur
      runDomPrio = b.domPrio
      runLastNext = b.lastNext
      runCount = b.count
    }
  }
  flushRun()
  appendOverflowOverlays(states, coreOverflows, absoluteStart, rangeStartTs, rangeEndTs)

  return { states, prevPossibleState, nextPossibleState }
}

/**
 * Builds timeline states for a single row over `range` at `resolution` (us/px).
 *
 * - Supports TASK, ISR, SPINLOCK, RESOURCE, RUNABLE children, and OVERFLOW markers.
 * - Uses pre-aggregated LOD pyramid when available and `resolution >= lodLevel.bucketUs`.
 * - Sub-pixel states (`duration <= resolution`) are bucketed per pixel column preserving
 *   dominant priority, then run-length merged across adjacent columns.
 * - Automatically truncates dangling states across packet-loss (OVERFLOW) gaps.
 */
export function buildRowStates(
  evts: OsEvent[],
  absoluteStart: bigint,
  range: TimelineChart.TimeGraphRange,
  resolution: number,
  lod?: RowLodIndex,
  coreOverflows?: OsEvent[]
): AggregatedRowResult {
  const lastTs = evts[evts.length - 1].ts
  let prevPossibleState = BigInt(0)
  let nextPossibleState = BigInt(Math.trunc(lastTs)) - absoluteStart

  if (evts.length < 2) {
    return { states: [], prevPossibleState, nextPossibleState }
  }

  const res = Number.isFinite(resolution) && resolution > 0 ? resolution : 1
  const invRes = 1 / res
  const rangeStartTs = Number(absoluteStart + range.start)
  const rangeEndTs = Number(absoluteStart + range.end)

  // Fast-path: use LOD pyramid when zoomed out past LOD bucket size and no overflow splitting needed
  if (lod && lod.eventCount === evts.length && (!coreOverflows || coreOverflows.length === 0)) {
    for (let l = lod.levels.length - 1; l >= 0; l--) {
      if (res >= lod.levels[l].bucketUs * 1.5) {
        return buildFromLodLevel(
          lod.levels[l],
          absoluteStart,
          rangeStartTs,
          rangeEndTs,
          res,
          prevPossibleState,
          nextPossibleState,
          coreOverflows
        )
      }
    }
  }

  const startIdx = binarySearchFirst(evts, rangeStartTs)
  const endIdx = binarySearchLast(evts, rangeEndTs)

  if (startIdx >= evts.length || endIdx < 0) {
    const states: TimelineChart.TimeGraphState[] = []
    appendOverflowOverlays(states, coreOverflows, absoluteStart, rangeStartTs, rangeEndTs)
    return { states, prevPossibleState, nextPossibleState }
  }

  const states: TimelineChart.TimeGraphState[] = []
  const processStartIdx = Math.max(0, startIdx - 1)
  const processEndIdx = Math.min(evts.length - 1, endIdx + 1)

  // Current pixel-column bucket for sub-pixel states (duration <= res)
  let hasBucket = false
  let bucketCol = 0
  let bucketStartTs = 0
  let bucketEndTs = 0
  let bucketDomCur!: OsEvent
  let bucketDomPrio = -1
  let bucketLastNext!: OsEvent
  let bucketCount = 0

  // Consecutive-column run merger for adjacent columns sharing dominant priority
  let hasRun = false
  let runFirstCol = 0
  let runLastCol = 0
  let runStartTs = 0
  let runEndTs = 0
  let runDomCur!: OsEvent
  let runDomPrio = -1
  let runLastNext!: OsEvent
  let runCount = 0

  const flushRun = () => {
    if (!hasRun) return
    hasRun = false

    const startBig = BigInt(Math.trunc(runStartTs)) - absoluteStart
    let visualEndTs = runEndTs
    if (runLastCol > runFirstCol) {
      const colEndTs = Math.min(rangeEndTs, Math.ceil(rangeStartTs + (runLastCol + 1) * res))
      if (colEndTs > visualEndTs) {
        visualEndTs = colEndTs
      }
    }
    const endBig = BigInt(Math.trunc(visualEndTs)) - absoluteStart

    if (runCount === 1) {
      states.push({
        id: `${runDomCur.coreId}_${runDomCur.id}_${runDomCur.type}_${runDomCur.ts}`,
        label: undefined,
        range: { start: startBig, end: endBig },
        data: { cur: runDomCur, next: runLastNext, style: {} }
      } as unknown as TimelineChart.TimeGraphState)
    } else {
      const curEvent: OsEvent =
        runDomCur.ts === runStartTs ? runDomCur : { ...runDomCur, ts: runStartTs }
      states.push({
        id: `${curEvent.coreId}_${curEvent.id}_${curEvent.type}_${runStartTs}_m${runCount}`,
        label: undefined,
        range: { start: startBig, end: endBig },
        data: {
          cur: curEvent,
          next: runLastNext,
          mergedCount: runCount,
          style: {}
        }
      } as unknown as TimelineChart.TimeGraphState)
    }
  }

  const commitBucket = () => {
    if (!hasBucket) return
    hasBucket = false

    if (hasRun && bucketCol <= runLastCol + 1 && bucketDomPrio === runDomPrio) {
      runLastCol = bucketCol
      if (bucketEndTs >= runEndTs) {
        runEndTs = bucketEndTs
        runLastNext = bucketLastNext
      }
      runCount += bucketCount
    } else {
      flushRun()
      hasRun = true
      runFirstCol = bucketCol
      runLastCol = bucketCol
      runStartTs = bucketStartTs
      runEndTs = bucketEndTs
      runDomCur = bucketDomCur
      runDomPrio = bucketDomPrio
      runLastNext = bucketLastNext
      runCount = bucketCount
    }
  }

  for (let i = processStartIdx; i < processEndIdx; i++) {
    const cur = evts[i]
    const next = evts[i + 1]

    if (!isValidStatePair(cur, next)) continue

    const startTs = cur.ts
    let endTs = next.ts
    let effectiveNext = next

    // Break dangling state if an overflow gap occurred between cur and next
    const cutTs = findOverflowCut(coreOverflows, startTs, endTs)
    if (cutTs !== null) {
      endTs = cutTs
      effectiveNext = { ...next, ts: cutTs }
    }

    // Filter by visible range (also retain zero-duration events inside range bounds)
    if (endTs > startTs) {
      if (!(endTs > rangeStartTs && startTs < rangeEndTs)) continue
    } else {
      if (!(startTs >= rangeStartTs && startTs <= rangeEndTs)) continue
    }

    const durationUs = endTs - startTs

    if (i === 0) prevPossibleState = BigInt(Math.trunc(startTs)) - absoluteStart
    if (i === evts.length - 2) nextPossibleState = BigInt(Math.trunc(endTs)) - absoluteStart

    if (durationUs * invRes <= 1) {
      const clampedStartTs = startTs < rangeStartTs ? rangeStartTs : startTs
      const col = Math.floor((clampedStartTs - rangeStartTs) * invRes)
      const prio = getStatePriority(cur)

      if (hasBucket && col === bucketCol) {
        if (endTs >= bucketEndTs) {
          bucketEndTs = endTs
          bucketLastNext = effectiveNext
        }
        if (prio > bucketDomPrio) {
          bucketDomPrio = prio
          bucketDomCur = cur
        }
        bucketCount++
      } else {
        commitBucket()
        hasBucket = true
        bucketCol = col
        bucketStartTs = startTs
        bucketEndTs = endTs
        bucketDomCur = cur
        bucketDomPrio = prio
        bucketLastNext = effectiveNext
        bucketCount = 1
      }
      continue
    }

    // State wider than 1px: flush pending overview states first, then emit exact state
    commitBucket()
    flushRun()

    const start = BigInt(Math.trunc(startTs)) - absoluteStart
    const end = BigInt(Math.trunc(endTs)) - absoluteStart

    let durationLabel: string | undefined = undefined
    if (cur.type === TaskType.TASK && cur.status != TaskStatus.START) {
      durationLabel = undefined
    } else {
      durationLabel = durationUs >= 1000 ? `${(durationUs / 1000).toFixed(1)}ms` : `${durationUs}us`
    }

    states.push({
      id: `${cur.coreId}_${cur.id}_${cur.type}_${cur.ts}`,
      label: durationLabel,
      range: { start, end },
      data: { cur, next: effectiveNext, style: {} }
    } as unknown as TimelineChart.TimeGraphState)

    if (cur.children) {
      for (const children of Object.values(cur.children)) {
        for (let j = 0; j < children.length - 1; j++) {
          const curChild = children[j]
          const nextChild = children[j + 1]
          const cStartTs = curChild.ts
          const cEndTs = nextChild.ts
          if (!(cEndTs > rangeStartTs && cStartTs < rangeEndTs)) continue
          if ((cEndTs - cStartTs) * invRes < 1) continue
          states.push({
            id: `${curChild.coreId}_${curChild.id}_${curChild.type}_${curChild.ts}`,
            range: {
              start: BigInt(Math.trunc(cStartTs)) - absoluteStart,
              end: BigInt(Math.trunc(cEndTs)) - absoluteStart
            },
            data: { cur: curChild, next: nextChild, style: {} }
          } as unknown as TimelineChart.TimeGraphState)
        }
      }
    }
  }

  commitBucket()
  flushRun()
  appendOverflowOverlays(states, coreOverflows, absoluteStart, rangeStartTs, rangeEndTs)

  return { states, prevPossibleState, nextPossibleState }
}

/**
 * Aggregates Core Summary segments (who is currently running on the core) using
 * pixel-bucket overview coalescing so summary lanes stay fast at every zoom level.
 */
export function buildCoreSummaryStates(
  segments: CoreSummarySegment[],
  absoluteStart: bigint,
  range: TimelineChart.TimeGraphRange,
  resolution: number,
  nameLookup?: (coreId: number, type: TaskType, id: number) => string
): TimelineChart.TimeGraphState[] {
  if (segments.length === 0) return []
  const res = Number.isFinite(resolution) && resolution > 0 ? resolution : 1
  const invRes = 1 / res
  const rangeStartTs = Number(absoluteStart + range.start)
  const rangeEndTs = Number(absoluteStart + range.end)
  const states: TimelineChart.TimeGraphState[] = []

  let hasRun = false
  let runActorKey = ''
  let runFirstCol = 0
  let runLastCol = 0
  let runStartTs = 0
  let runEndTs = 0
  let runSeg!: CoreSummarySegment
  let runCount = 0

  const flush = () => {
    if (!hasRun) return
    hasRun = false
    const startBig = BigInt(Math.trunc(runStartTs)) - absoluteStart
    let visualEndTs = runEndTs
    if (runLastCol > runFirstCol) {
      const colEndTs = Math.min(rangeEndTs, Math.ceil(rangeStartTs + (runLastCol + 1) * res))
      if (colEndTs > visualEndTs) visualEndTs = colEndTs
    }
    const endBig = BigInt(Math.trunc(visualEndTs)) - absoluteStart
    const cur: OsEvent = {
      type: runSeg.type,
      id: runSeg.id,
      status: runSeg.status,
      coreId: runSeg.coreId,
      ts: runStartTs,
      lostCount: runSeg.lostCount,
      comment: ''
    }
    const next: OsEvent = {
      ...cur,
      ts: runEndTs
    }
    const label = runSeg.isOverflow
      ? `LOST(${runSeg.lostCount ?? 1})`
      : nameLookup
        ? nameLookup(runSeg.coreId, runSeg.type, runSeg.id)
        : undefined
    states.push({
      id: `sum_${runSeg.coreId}_${runSeg.type}_${runSeg.id}_${runStartTs}_${runCount}`,
      label,
      range: { start: startBig, end: endBig },
      data: {
        cur,
        next,
        isOverflow: runSeg.isOverflow,
        lostCount: runSeg.lostCount,
        mergedCount: runCount > 1 ? runCount : undefined,
        style: {}
      }
    } as unknown as TimelineChart.TimeGraphState)
  }

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const dur = seg.endUs - seg.startUs
    const actorKey = seg.isOverflow ? 'OVF' : `${seg.type}_${seg.id}`
    if (dur * invRes <= 1) {
      const col = Math.floor((Math.max(seg.startUs, rangeStartTs) - rangeStartTs) * invRes)
      if (hasRun && col <= runLastCol + 1 && actorKey === runActorKey) {
        runLastCol = col
        if (seg.endUs > runEndTs) runEndTs = seg.endUs
        runCount++
      } else {
        flush()
        hasRun = true
        runActorKey = actorKey
        runFirstCol = col
        runLastCol = col
        runStartTs = seg.startUs
        runEndTs = seg.endUs
        runSeg = seg
        runCount = 1
      }
    } else {
      flush()
      const startBig = BigInt(Math.trunc(seg.startUs)) - absoluteStart
      const endBig = BigInt(Math.trunc(seg.endUs)) - absoluteStart
      const cur: OsEvent = {
        type: seg.type,
        id: seg.id,
        status: seg.status,
        coreId: seg.coreId,
        ts: seg.startUs,
        lostCount: seg.lostCount,
        comment: ''
      }
      const next: OsEvent = { ...cur, ts: seg.endUs }
      const label = seg.isOverflow
        ? `LOST(${seg.lostCount ?? 1})`
        : nameLookup
          ? nameLookup(seg.coreId, seg.type, seg.id)
          : undefined
      states.push({
        id: `sum_${seg.coreId}_${seg.type}_${seg.id}_${seg.startUs}`,
        label,
        range: { start: startBig, end: endBig },
        data: {
          cur,
          next,
          isOverflow: seg.isOverflow,
          lostCount: seg.lostCount,
          style: {}
        }
      } as unknown as TimelineChart.TimeGraphState)
    }
  }

  flush()
  return states
}
