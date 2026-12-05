import { exit } from 'process'
import { NodeClass } from 'src/main/nodeItem'
import { ProjectRuntime } from 'src/main/projectRuntime'
import { DataSet } from 'src/preload/data'
import path from 'path'
import fsP from 'fs/promises'
import { ensureProjectScriptsBuilt, ensureScriptBuilt } from './build'
import type { TestEvent } from 'node:test/reporters'
import { format } from 'winston'
import {
  buildTestSubTree,
  createTestLogGate,
  prepareTestRun,
  summarizeTestEvents,
  TEST_SENTINEL_NAME,
  type DiscoveredTestNode
} from 'nodeCan/testTree'

export default async function main(
  projectPath: string,
  projectName: string,
  data: DataSet,
  testName: string,
  reportPath?: string,
  forceBuild?: boolean,
  justShowTree?: boolean,
  pattern?: string
) {
  const testItem = Object.values(data.nodes).find((t) => t.name == testName && t.isTest)
  if (!testItem) {
    sysLog.error(`test config ${testName} not found`)
    exit(-1)
  }
  if (testItem.script == undefined) {
    sysLog.error(`test config ${testName} script is required`)
    exit(-1)
  }
  if (testItem.disabled) {
    sysLog.error(`test config ${testName} is disabled`)
    exit(-1)
  }

  await ensureScriptBuilt(projectPath, projectName, data, testItem.script, {
    isTest: true,
    forceBuild
  })

  // Discover test structure before opening hardware or starting script nodes
  // (matches GUI `ipc-get-test-info`, so `--view` needs no hardware and live nodes
  // do not sit idle during discovery).
  let testInfo: TestEvent[] | undefined
  const discoveryNode = new NodeClass(testItem, projectPath, projectName, {
    testOnly: true,
    id: testItem.id
  })
  discoveryNode.init(
    testItem,
    new Map(),
    new Map(),
    [],
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    data.tester
  )
  discoveryNode.log!.log.silent = true
  try {
    await discoveryNode.start({})
    testInfo = await discoveryNode.getTestInfo()
  } finally {
    await discoveryNode.closeAsync()
  }

  if (!testInfo) {
    exit(-1)
  }

  if (justShowTree) {
    printTestTree(testInfo)
    return
  }

  // Build enabled script nodes (same auto-build check as GUI Global Start)
  await ensureProjectScriptsBuilt(projectPath, projectName, data, { forceBuild })

  const runtime = new ProjectRuntime(projectPath, projectName, data)
  await runtime.start({
    applyPanelStartValues: false, // already applied in parseProject
    onDeviceFatalError: () => {
      exit(-1)
    }
  })

  let failedCount = 0
  let node1: NodeClass | undefined
  try {
    node1 = new NodeClass(testItem, projectPath, projectName, {
      id: testItem.id
    })
    node1.init(
      testItem,
      runtime.canBaseMap,
      runtime.linBaseMap,
      runtime.doips,
      runtime.ethBaseMap,
      runtime.pwmBaseMap,
      runtime.someipMap,
      runtime.serialBaseMap,
      data.tester
    )
    // Numbering and single-case filtering live in main (`nodeCan/testTree`), same as the Test window.
    const EnableObj: Record<number, boolean> = {}
    let selectedIds: string[] | undefined
    let leafIds: string[] | undefined
    const logGate = createTestLogGate(testItem.id)

    const filter = format((info: any) => {
      const event = info?.message?.method === 'testInfo' ? info.message.data : undefined
      if (!event || typeof event !== 'object' || typeof event.type !== 'string') return info
      return logGate.accept(event) ? info : false
    })

    node1.log!.log.format = format.combine(filter(), node1.log!.log.format)
    if (testInfo && testInfo.length > 0) {
      const plan = prepareTestRun(testInfo, testItem.id, pattern)
      Object.assign(EnableObj, plan.enable)
      selectedIds = plan.selectedIds
      leafIds = plan.leafIds
      logGate.setSelected(selectedIds)
    }

    await node1.start(EnableObj)
    const finalTestInfo = await node1.getTestInfo()

    const testSummary = summarizeTestEvents(finalTestInfo ?? [], {
      prefix: testItem.id,
      selectedIds,
      leafIds: leafIds ? new Set(leafIds) : undefined
    })
    printTestSummary(testSummary)
    failedCount = testSummary.failed

    if (reportPath) {
      const html = await node1.generateHtml(reportPath, true)
      const resolvedReportPath = path.isAbsolute(reportPath)
        ? reportPath
        : path.join(process.cwd(), reportPath)
      await fsP.writeFile(resolvedReportPath, html)
      sysLog.info(`test report saved to ${resolvedReportPath}`)
    }
  } finally {
    if (node1) {
      await node1.closeAsync()
    }
    await runtime.stop()
  }

  if (failedCount > 0) {
    exit(-1)
  }
}

// Print tree structure to terminal with proper indentation
function printTreeNode(node: DiscoveredTestNode, indent: string = '', isLast: boolean = true) {
  const prefix = isLast ? '└── ' : '├── '
  const connector = isLast ? '    ' : '│   '

  sysLog.info(`${indent}${prefix}${node.label}`)

  if (node.children && node.children.length > 0) {
    node.children.forEach((child, index) => {
      const isLastChild = index === node.children.length - 1
      printTreeNode(child, indent + connector, isLastChild)
    })
  }
}

// Main function to print test tree (similar to Vue component logic)
function printTestTree(testInfo: (TestEvent | string)[] | undefined) {
  if (!testInfo || testInfo.length === 0) {
    console.log('No tests found.')
    return
  }

  const filteredTestInfo = testInfo.filter(
    (item: any) => typeof item === 'object' && item.data && item.data.name !== TEST_SENTINEL_NAME
  ) as TestEvent[]

  if (filteredTestInfo.length === 0) {
    sysLog.info('No tests found.')
    return
  }

  const roots = buildTestSubTree(filteredTestInfo, 'view')

  sysLog.info('\nTest Structure:')
  sysLog.info('==============')

  if (roots.length === 0) {
    sysLog.info('No test structure found.')
    return
  }

  roots.forEach((root, index) => {
    const isLast = index === roots.length - 1
    printTreeNode(root, '', isLast)
  })

  sysLog.info('') // Add empty line at the end
}

function printTestSummary(summary: ReturnType<typeof summarizeTestEvents>): void {
  const successRate = summary.total > 0 ? ((summary.passed / summary.total) * 100).toFixed(1) : 0
  const result = summary.failed > 0 ? 'FAILED' : 'PASSED'

  sysLog.info(
    `Test Summary:\n` +
      `  Total: ${summary.total}\n` +
      `  Passed: ${summary.passed} ✅\n` +
      `  Failed: ${summary.failed} ❌\n` +
      `  Skipped: ${summary.skipped} ⏭️\n` +
      `  Success Rate: ${successRate}%`
  )
  if (result == 'FAILED') {
    sysLog.error(`Result: ${result}`)
  } else {
    sysLog.info(`Result: ${result}`)
  }

  if (summary.failed > 0 && summary.failedTests.length > 0) {
    sysLog.error(`Failed Tests: ${summary.failedTests.join(', ')}`)
  }
}
