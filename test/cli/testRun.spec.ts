import { describe, expect, it } from 'vitest'
import {
  createTestLogGate,
  prepareTestRun,
  summarizeTestEvents,
  TEST_SENTINEL_NAME,
  type TestEventInput
} from 'nodeCan/testTree'

/**
 * The same discovery stream `ecb_cli test` turns into a worker enable map.
 * Suites are reported by node:test but do not consume a `testCnt`.
 */
function discovery(): TestEventInput[] {
  const dequeue = (name: string, nesting: number, line: number): TestEventInput => ({
    type: 'test:dequeue',
    data: { name, nesting, line, column: 1 }
  })
  const pass = (name: string, nesting: number, line: number): TestEventInput => ({
    type: 'test:pass',
    data: { name, nesting, line, column: 1 }
  })
  return [
    dequeue('suite', 0, 1),
    dequeue('alpha', 1, 2),
    pass('alpha', 1, 2),
    dequeue('inner', 1, 3),
    dequeue('beta', 2, 4),
    pass('beta', 2, 4),
    pass('inner', 1, 3),
    dequeue('gamma', 1, 5),
    pass('gamma', 1, 5),
    pass('suite', 0, 1),
    dequeue(TEST_SENTINEL_NAME, 0, 99),
    pass(TEST_SENTINEL_NAME, 0, 99)
  ]
}

function runtime(selected: 'alpha' | 'beta' | 'gamma'): TestEventInput[] {
  const names = ['alpha', 'beta', 'gamma'] as const
  const events: TestEventInput[] = [
    { type: 'test:dequeue', data: { name: 'suite', nesting: 0, line: 1, column: 1 } }
  ]
  const pushCase = (name: (typeof names)[number], nesting: number, line: number) => {
    events.push({ type: 'test:dequeue', data: { name, nesting, line, column: 1 } })
    events.push({
      type: 'test:stdout',
      data: { name, nesting, line, column: 1, message: `${name} print` }
    })
    events.push({
      type: 'test:pass',
      data: {
        name,
        nesting,
        line,
        column: 1,
        skip: name === selected ? undefined : 'not selected',
        details: { duration_ms: name === selected ? 12 : 0 }
      }
    })
  }
  pushCase('alpha', 1, 2)
  events.push({ type: 'test:dequeue', data: { name: 'inner', nesting: 1, line: 3, column: 1 } })
  pushCase('beta', 2, 4)
  events.push({ type: 'test:pass', data: { name: 'inner', nesting: 1, line: 3, column: 1 } })
  pushCase('gamma', 1, 5)
  events.push({ type: 'test:pass', data: { name: 'suite', nesting: 0, line: 1, column: 1 } })
  return events
}

describe('cli test run plan', () => {
  it('enables only the named nested case, not the suite index', () => {
    const plan = prepareTestRun(discovery(), 'cfg', '^beta$')

    expect(plan.enable).toEqual({ 1: true })
    expect(plan.leafIds).toHaveLength(3)
    expect(plan.selectedIds).toEqual([plan.leafIds[1]])
  })

  it('keeps every leaf index when no pattern is given', () => {
    const plan = prepareTestRun(discovery(), 'cfg')

    expect(plan.enable).toEqual({ 0: true, 1: true, 2: true })
    expect(plan.selectedIds).toBeUndefined()
  })

  it('shows and counts the selected case while later cases stay aligned', () => {
    const plan = prepareTestRun(discovery(), 'cfg', '^beta$')
    const gate = createTestLogGate('cfg')
    gate.setSelected(plan.selectedIds)

    const shown = runtime('beta').filter((event) => gate.accept(event))
    const shownNames = shown
      .filter((event) => event.type === 'test:dequeue' || event.type === 'test:stdout')
      .map(
        (event) =>
          (event.data as { name?: string; message?: string }).message ??
          (event.data as { name: string }).name
      )

    expect(shownNames).toEqual(['beta', 'beta print'])

    const summary = summarizeTestEvents(runtime('beta'), {
      prefix: 'cfg',
      selectedIds: plan.selectedIds,
      leafIds: new Set(plan.leafIds)
    })
    expect(summary).toMatchObject({
      total: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
      failedTests: []
    })
  })
})
