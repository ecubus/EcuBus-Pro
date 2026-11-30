import { describe, it, expect } from 'vitest'
import { IsrStatus, RunableStatus, TaskStatus, TaskType, type OsEvent } from 'nodeCan/osEvent'
import { buildRowStates } from '../../src/renderer/src/views/ostrace/stateAggregator'

function makeTaskEvt(ts: number, status: TaskStatus, id = 1, coreId = 0): OsEvent {
  return {
    type: TaskType.TASK,
    id,
    status,
    coreId,
    ts,
    comment: ''
  }
}

function makeIsrEvt(ts: number, status: IsrStatus, id = 2, coreId = 0): OsEvent {
  return {
    type: TaskType.ISR,
    id,
    status,
    coreId,
    ts,
    comment: ''
  }
}

describe('OS Trace overview state aggregation', () => {
  it('retains short periodic ISR bursts as distinct ticks or a merged overview bar when zoomed out', () => {
    // 20us ISR firing every 1000us (1ms) over 100ms -> 100 executions
    const evts: OsEvent[] = []
    for (let i = 0; i < 100; i++) {
      const t = i * 1000
      evts.push(makeIsrEvt(t, IsrStatus.START))
      evts.push(makeIsrEvt(t + 20, IsrStatus.STOP))
    }

    const absStart = BigInt(0)
    const fullRange = { start: BigInt(0), end: BigInt(100_000) }

    // Medium zoom: 200 us/px -> 1ms period = 5px spacing, every 20us ISR is <= 1px
    // Previously ALL 100 ISRs were dropped! Now all 100 stay visible as crisp 1px ticks.
    const medium = buildRowStates(evts, absStart, fullRange, 200)
    expect(medium.states).toHaveLength(100)
    expect(medium.states[0].range.start).toBe(BigInt(0))
    expect(medium.states[99].range.start).toBe(BigInt(99_000))

    // Extreme zoom-out: 5000 us/px (5ms/px) -> 5 ISRs per pixel, adjacent pixels filled
    // Coalesces into 1 continuous overview bar spanning the full active region!
    const overview = buildRowStates(evts, absStart, fullRange, 5000)
    expect(overview.states).toHaveLength(1)
    expect(overview.states[0].range.start).toBe(BigInt(0))
    expect(overview.states[0].range.end).toBeGreaterThanOrEqual(BigInt(99_020))
    expect(overview.states[0].data?.mergedCount).toBe(100)
  })

  it('keeps isolated ultra-short and zero-duration events visible in overview mode', () => {
    const evts: OsEvent[] = [
      makeIsrEvt(100_000, IsrStatus.START),
      makeIsrEvt(100_010, IsrStatus.STOP), // 10us pulse
      makeIsrEvt(5_000_000, IsrStatus.START),
      makeIsrEvt(5_000_000, IsrStatus.STOP) // 0us pulse (same us tick)
    ]

    const res = buildRowStates(
      evts,
      BigInt(0),
      { start: BigInt(0), end: BigInt(10_000_000) },
      10_000
    )
    expect(res.states).toHaveLength(2)
    expect(res.states[0].range.start).toBe(BigInt(100_000))
    expect(res.states[1].range.start).toBe(BigInt(5_000_000))
  })

  it('preserves dominant status per pixel without bleeding START into pure WAIT pixels', () => {
    // Resolution = 1000 us/px
    // Pixels 0..4 (0..5000us): sub-pixel WAIT intervals only
    // Pixel 5 (5000..6000us): WAIT + 20us START + WAIT -> dominant should be START
    // Pixels 6..9 (6000..10000us): sub-pixel WAIT intervals only
    const evts: OsEvent[] = []
    for (let t = 0; t < 5000; t += 500) {
      evts.push(makeTaskEvt(t, TaskStatus.WAIT))
    }
    evts.push(makeTaskEvt(5000, TaskStatus.WAIT))
    evts.push(makeTaskEvt(5200, TaskStatus.START))
    evts.push(makeTaskEvt(5220, TaskStatus.WAIT))
    for (let t = 6000; t <= 10_000; t += 500) {
      evts.push(makeTaskEvt(t, TaskStatus.WAIT))
    }
    evts.push(makeTaskEvt(10_500, TaskStatus.TERMINATE))

    const res = buildRowStates(evts, BigInt(0), { start: BigInt(0), end: BigInt(10_500) }, 1000)

    // Expect 3 overview segments: WAIT (cols 0..4), START (col 5), WAIT (cols 6..10)
    expect(res.states).toHaveLength(3)
    expect(res.states[0].data?.cur.status).toBe(TaskStatus.WAIT)
    expect(res.states[1].data?.cur.status).toBe(TaskStatus.START)
    expect(res.states[2].data?.cur.status).toBe(TaskStatus.WAIT)
  })

  it('renders a single state spanning the entire visible range (startIdx > endIdx)', () => {
    const evts: OsEvent[] = [
      makeTaskEvt(100, TaskStatus.START),
      makeTaskEvt(10_000, TaskStatus.TERMINATE)
    ]

    // Zoomed inside [2000, 3000] where no event timestamp lies inside the window
    const res = buildRowStates(evts, BigInt(0), { start: BigInt(2000), end: BigInt(3000) }, 1)
    expect(res.states).toHaveLength(1)
    expect(res.states[0].range.start).toBe(BigInt(100))
    expect(res.states[0].range.end).toBe(BigInt(10_000))
    expect(res.states[0].label).toBe('9.9ms')
  })

  it('preserves exact states, labels, and filters sub-pixel RUNABLE children appropriately', () => {
    const startEvt = makeTaskEvt(1000, TaskStatus.START)
    startEvt.children = {
      1006: [
        {
          type: TaskType.RUNABLE,
          id: 1,
          status: RunableStatus.INVOCATION,
          coreId: 0,
          ts: 1100,
          comment: ''
        },
        {
          type: TaskType.RUNABLE,
          id: 1,
          status: RunableStatus.TERMINATION,
          coreId: 0,
          ts: 1150,
          comment: ''
        }
      ]
    }
    const evts: OsEvent[] = [startEvt, makeTaskEvt(2000, TaskStatus.TERMINATE)]

    // Zoomed in (10 us/px): task is 100px wide, 50us runable is 5px wide -> both emitted
    const fine = buildRowStates(evts, BigInt(0), { start: BigInt(0), end: BigInt(5000) }, 10)
    expect(fine.states).toHaveLength(2)
    expect(fine.states[0].label).toBe('1.0ms')
    expect(fine.states[1].data?.cur.type).toBe(TaskType.RUNABLE)

    // Zoomed out (200 us/px): task is 5px wide, 50us runable is 0.25px (< 1px) -> runable skipped
    const coarse = buildRowStates(evts, BigInt(0), { start: BigInt(0), end: BigInt(5000) }, 200)
    expect(coarse.states).toHaveLength(1)
    expect(coarse.states[0].data?.cur.type).toBe(TaskType.TASK)
  })

  it('aggregates 100,000 events into bounded overview states rapidly', () => {
    // 50,000 periodic 20us task executions (100,000 raw events) over 5 seconds
    const denseEvts: OsEvent[] = []
    for (let i = 0; i < 50_000; i++) {
      const t = i * 100
      denseEvts.push(makeTaskEvt(t, TaskStatus.START))
      denseEvts.push(makeTaskEvt(t + 20, TaskStatus.TERMINATE))
    }

    const t0 = performance.now()
    const dense = buildRowStates(
      denseEvts,
      BigInt(0),
      { start: BigInt(0), end: BigInt(5_000_000) },
      5000
    )
    const elapsedDenseMs = performance.now() - t0

    expect(dense.states).toHaveLength(1)
    expect(dense.states[0].data?.mergedCount).toBe(50_000)
    expect(elapsedDenseMs).toBeLessThan(100)

    // Worst-case alternating bursts with 2-pixel spacing across a 1000px viewport
    const burstEvts: OsEvent[] = []
    for (let burst = 0; burst < 500; burst++) {
      const base = burst * 10_000 // every 2 pixels at resolution=5000
      for (let j = 0; j < 100; j++) {
        burstEvts.push(makeIsrEvt(base + j * 10, IsrStatus.START))
        burstEvts.push(makeIsrEvt(base + j * 10 + 5, IsrStatus.STOP))
      }
    }

    const t1 = performance.now()
    const burstRes = buildRowStates(
      burstEvts,
      BigInt(0),
      { start: BigInt(0), end: BigInt(5_000_000) },
      5000
    )
    const elapsedBurstMs = performance.now() - t1

    expect(burstRes.states).toHaveLength(500)
    expect(elapsedBurstMs).toBeLessThan(100)
  })
})
