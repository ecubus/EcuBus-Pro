/**
 * Match discovered test-tree nodes to node:test events.
 *
 * User scripts call the `test()` wrapper in `src/main/worker/uds.ts`, so every
 * case reports that wrapper's file/line/column. Keying nodes by
 * `name:line:column` collapses same-named cases onto one Element Plus node.
 * Discovery and runtime therefore share one walk (`createTestEventWalker`):
 * the Nth node opened is the Nth tree node.
 */

import {
  beginTestLogEntry,
  createTestLogSeparatorState,
  endTestLogEntry,
  findOpenTestLogId,
  isTestLogFrameHidden,
  isTestLogStdoutHidden,
  openTestLogFrames
} from './testLog'

export const TEST_SENTINEL_NAME = '____ecubus_pro_test___'

export type DiscoveredTestNode = {
  id: string
  label: string
  nesting?: number
  eventKey: string
  children: DiscoveredTestNode[]
}

export type MatchableTestNode = {
  id: string
  label: string
  children?: MatchableTestNode[]
  status?: 'pass' | 'fail' | 'skip' | 'running'
  time?: string
}

type TestLocation = {
  name?: string
  nesting?: number
  line?: number
  column?: number
  skip?: unknown
  details?: {
    duration_ms?: number
  }
}

export type TestEventInput = {
  type: string
  data?: unknown
}

type WalkerFrame = {
  label: string | undefined
  nesting: number | undefined
}

function readLocation(event: TestEventInput): TestLocation | undefined {
  if (!event.data || typeof event.data !== 'object') return undefined
  return event.data as TestLocation
}

function asLogNode(payload?: TestLocation) {
  return {
    name: payload?.name ?? '',
    nesting: payload?.nesting,
    line: payload?.line,
    column: payload?.column
  }
}

export function testEventKey(event: { name?: string; line?: number; column?: number }): string {
  return `${event.name}:${event.line || 0}:${event.column || 0}`
}

/**
 * Replay the open/close decisions of the test tree.
 * `____ecubus_pro_test___` is ignored, matching discovery.
 * `test:start` and every other event type are ignored.
 */
function createTestEventWalker(handlers: {
  open: (event: TestLocation, reason: 'dequeue' | 'repair') => void
  close: (event: TestLocation, type: 'test:pass' | 'test:fail', pop: boolean) => void
}): { push: (event: TestEventInput) => void } {
  let current: WalkerFrame | undefined
  const stack: WalkerFrame[] = []

  const open = (event: TestLocation, reason: 'dequeue' | 'repair') => {
    const frame: WalkerFrame = { label: event.name, nesting: event.nesting }
    stack.push(frame)
    current = frame
    handlers.open(event, reason)
  }

  return {
    push(raw: TestEventInput) {
      const data = readLocation(raw)
      if (data?.name === TEST_SENTINEL_NAME) return
      if (raw.type === 'test:dequeue') {
        open(data ?? {}, 'dequeue')
        return
      }
      if (raw.type !== 'test:pass' && raw.type !== 'test:fail') return

      const loc = data ?? {}
      if (!current) open({ name: 'root', nesting: 0, line: 0, column: 0 }, 'repair')
      if (!current || current.label !== loc.name || current.nesting !== loc.nesting) {
        open(loc, 'repair')
      }
      const pop = !!current && current.nesting === loc.nesting
      handlers.close(loc, raw.type === 'test:fail' ? 'test:fail' : 'test:pass', pop)
      if (pop) {
        stack.pop()
        current = stack[stack.length - 1]
      }
    }
  }
}

export function buildTestSubTree(
  infos: ReadonlyArray<TestEventInput>,
  idPrefix: string
): DiscoveredTestNode[] {
  const roots: DiscoveredTestNode[] = []
  const stack: DiscoveredTestNode[] = []
  let seq = 0
  const walker = createTestEventWalker({
    open(event) {
      const node: DiscoveredTestNode = {
        id: `${idPrefix}:${seq++}`,
        label: event.name ?? '',
        nesting: event.nesting,
        eventKey: testEventKey(event),
        children: []
      }
      const parent = stack[stack.length - 1]
      if (parent) parent.children.push(node)
      else roots.push(node)
      stack.push(node)
    },
    close(_event, _type, pop) {
      if (pop) stack.pop()
    }
  })
  for (const event of infos) walker.push(event)
  return roots
}

/**
 * Copy discovered nodes into the UI tree and number leaves the same way as #391.
 * Only leaves receive `testCnt`, in preorder.
 */
export function appendDiscoveredTest<T extends { children: T[]; testCnt?: number }>(
  cnt: number,
  parent: { children: T[] },
  root: DiscoveredTestNode,
  create: (root: DiscoveredTestNode) => T
): number {
  const node = create(root)
  parent.children.push(node)
  if (root.children.length > 0) {
    for (const child of root.children) {
      cnt = appendDiscoveredTest(cnt, node, child, create)
    }
  } else {
    node.testCnt = cnt
    cnt++
  }
  return cnt
}

export type RunnableTestNode = {
  id: string
  label: string
  testCnt?: number
  children: RunnableTestNode[]
}

export type TestRunPlan = {
  /** Worker `testCnt` values to execute. Only leaves are numbered, matching `appendDiscoveredTest`. */
  enable: Record<number, boolean>
  /**
   * Node ids to show when a name pattern selected part of the tree.
   * Undefined means the whole tree runs and every event is shown.
   */
  selectedIds?: string[]
  /** Ids of leaf `test()` nodes, in worker `testCnt` order. */
  leafIds: string[]
}

export type TestRunSummary = {
  total: number
  passed: number
  failed: number
  skipped: number
  failedTests: string[]
}

function labelMatches(label: string, pattern: string): boolean {
  try {
    return new RegExp(pattern).test(label)
  } catch {
    return label.includes(pattern)
  }
}

function addCnt(enable: Record<number, boolean>, node: RunnableTestNode) {
  if (node.testCnt !== undefined) enable[node.testCnt] = true
}

function addTreeCnt(enable: Record<number, boolean>, node: RunnableTestNode) {
  addCnt(enable, node)
  for (const child of node.children) addTreeCnt(enable, child)
}

function addLeafIds(selected: Set<string>, node: RunnableTestNode) {
  if (node.testCnt !== undefined) selected.add(node.id)
  for (const child of node.children) addLeafIds(selected, child)
}

function collectLeafIds(nodes: readonly RunnableTestNode[]): string[] {
  const ids: string[] = []
  const visit = (node: RunnableTestNode) => {
    if (node.testCnt !== undefined) ids.push(node.id)
    for (const child of node.children) visit(child)
  }
  for (const node of nodes) visit(node)
  return ids
}

/**
 * Build the enable map for one CLI/GUI test run.
 * `describe` suites are not `test()` calls, so they must not consume a `testCnt`.
 * Numbering every tree node shifts the index and runs a different case than the one named by `pattern`.
 */
export function collectTestRunPlan(
  roots: readonly RunnableTestNode[],
  pattern?: string
): TestRunPlan {
  const enable: Record<number, boolean> = {}
  const leafIds = collectLeafIds(roots)
  if (!pattern) {
    for (const root of roots) addTreeCnt(enable, root)
    return { enable, leafIds }
  }

  const selected = new Set<string>()
  const visit = (node: RunnableTestNode, ancestors: RunnableTestNode[]) => {
    if (labelMatches(node.label, pattern)) {
      selected.add(node.id)
      addLeafIds(selected, node)
      addTreeCnt(enable, node)
      for (const ancestor of ancestors) addCnt(enable, ancestor)
    }
    for (const child of node.children) visit(child, [...ancestors, node])
  }
  for (const root of roots) visit(root, [])
  return { enable, selectedIds: [...selected], leafIds }
}

/**
 * Discovery events to the enable map CLI and the Test window both execute.
 * Suites stay in the tree and out of `enable`.
 */
export function prepareTestRun(
  events: ReadonlyArray<TestEventInput>,
  idPrefix: string,
  pattern?: string
): TestRunPlan {
  const filtered = events.filter((item) => {
    const data = readLocation(item)
    return !!data && data.name !== TEST_SENTINEL_NAME
  })
  const roots = buildTestSubTree(filtered, idPrefix)
  const parent: { children: RunnableTestNode[] } = { children: [] }
  let cnt = 0
  for (const root of roots) {
    cnt = appendDiscoveredTest(
      cnt,
      parent,
      root,
      (source): RunnableTestNode => ({
        id: source.id,
        label: source.label,
        children: []
      })
    )
  }
  return collectTestRunPlan(parent.children, pattern)
}

/**
 * Drop test events that are outside a single-case selection.
 * The walk still records hidden frames so later case ids stay aligned with discovery.
 */
export function createTestLogGate(prefix: string) {
  const state = createTestLogSeparatorState()
  state.prefix = prefix
  let selectedIds: string[] | undefined
  return {
    setSelected(ids?: string[]) {
      selectedIds = ids
    },
    accept(event: TestEventInput): boolean {
      const payload = readLocation(event)
      if (payload?.name === TEST_SENTINEL_NAME) return false
      if (!selectedIds) return true
      if (event.type === 'test:dequeue') {
        const begun = beginTestLogEntry(state, asLogNode(payload))
        return !isTestLogFrameHidden(selectedIds, begun.id)
      }
      if (event.type === 'test:pass' || event.type === 'test:fail') {
        const node = asLogNode(payload)
        const openId = findOpenTestLogId(state, node)
        const hidden = isTestLogFrameHidden(selectedIds, openId)
        endTestLogEntry(state, node)
        return !hidden
      }
      if (event.type === 'test:stdout') {
        const openIds = openTestLogFrames(state).map((frame) => frame.id)
        return !isTestLogStdoutHidden(selectedIds, openIds)
      }
      return true
    }
  }
}

/** Count leaf cases. Suites are not cases, and a skipped case is not a pass. */
export function summarizeTestEvents(
  events: ReadonlyArray<TestEventInput>,
  options: { prefix: string; selectedIds?: string[]; leafIds?: ReadonlySet<string> }
): TestRunSummary {
  const summary: TestRunSummary = {
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    failedTests: []
  }
  const state = createTestLogSeparatorState()
  state.prefix = options.prefix
  const countFrame = (id: string | undefined) => {
    if (!id) return false
    if (options.leafIds && !options.leafIds.has(id)) return false
    if (options.selectedIds && !options.selectedIds.includes(id)) return false
    return true
  }
  for (const event of events) {
    if (event.type !== 'test:dequeue' && event.type !== 'test:pass' && event.type !== 'test:fail') {
      continue
    }
    const payload = readLocation(event)
    if (!payload || payload.name === TEST_SENTINEL_NAME) continue
    const node = asLogNode(payload)
    if (event.type === 'test:dequeue') {
      const begun = beginTestLogEntry(state, node)
      if (countFrame(begun.id)) summary.total++
      continue
    }
    const openId = findOpenTestLogId(state, node)
    const counted = countFrame(openId)
    endTestLogEntry(state, node)
    if (!counted) continue
    if (event.type === 'test:fail') {
      summary.failed++
      if (payload.name) summary.failedTests.push(payload.name)
    } else if (payload.skip) {
      summary.skipped++
    } else {
      summary.passed++
    }
  }
  return summary
}

function flattenTestNodes(nodes: readonly MatchableTestNode[]): MatchableTestNode[] {
  const flat: MatchableTestNode[] = []
  const visit = (node: MatchableTestNode) => {
    flat.push(node)
    for (const child of node.children ?? []) visit(child)
  }
  for (const node of nodes) visit(node)
  return flat
}

function formatDuration(durationMs: number | undefined): string | undefined {
  if (typeof durationMs !== 'number') return undefined
  return Number(durationMs / 1000).toFixed(3)
}

/**
 * Apply runtime `test:dequeue` / `test:pass` / `test:fail` events to an already
 * built tree. `selectedIds` limits painting to those node ids (single-test run).
 * Unselected nodes stay untouched, including skipped ones, but still consume a
 * slot so later cases stay aligned.
 */
export class TestTreeMatcher {
  private readonly nodes: MatchableTestNode[]
  private readonly selected?: ReadonlySet<string>
  private index = 0
  private readonly stack: Array<MatchableTestNode | undefined> = []
  private readonly walker: { push: (event: TestEventInput) => void }

  constructor(roots: readonly MatchableTestNode[], selectedIds?: readonly string[]) {
    this.nodes = flattenTestNodes(roots)
    if (selectedIds) this.selected = new Set(selectedIds)
    this.walker = createTestEventWalker({
      open: (_event, reason) => {
        const node = this.nodes[this.index++]
        this.stack.push(node)
        if (reason === 'dequeue' && node) this.paint(node, 'running')
      },
      close: (event, type, pop) => {
        const node = this.stack[this.stack.length - 1]
        if (node) {
          let status: 'pass' | 'fail' | 'skip' = type === 'test:fail' ? 'fail' : 'pass'
          if (type === 'test:pass' && event.skip) status = 'skip'
          this.paint(node, status, formatDuration(event.details?.duration_ms))
        }
        if (pop) this.stack.pop()
      }
    })
  }

  apply(event: TestEventInput) {
    this.walker.push(event)
  }

  private paint(
    node: MatchableTestNode,
    status: NonNullable<MatchableTestNode['status']>,
    time?: string
  ) {
    if (this.selected && !this.selected.has(node.id)) return
    node.status = status
    if (time !== undefined) node.time = time
  }
}
