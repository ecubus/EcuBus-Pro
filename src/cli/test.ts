import { formatError } from 'nodeCan/can'
import { isRunnableScriptNode } from 'nodeCan/nodeEnable'
import { TesterInfo } from 'nodeCan/tester'
import { exit } from 'process'
import { UdsLOG } from 'src/main/log'
import { NodeClass } from 'src/main/nodeItem'
import { getJsPath } from 'src/main/util'
import { DataSet, NodeItem } from 'src/preload/data'
import deviceMain, { closeDevice } from './device'
import { DOIP } from 'src/main/doip'
import path from 'path'
import fsP from 'fs/promises'
import { build, getBuild } from './build'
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
  //find tester by name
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
  const status = await getBuild(projectPath, projectName, testItem.script)
  if (status != 'success') {
    forceBuild = true
  }

  if (forceBuild) {
    await build(projectPath, projectName, data, testItem.script, { isTest: true })
  }
  const { canBaseMap, linBaseMap, ethBaseMap, pwmBaseMap, serialBaseMap, someipMap } =
    await deviceMain(projectPath, projectName, data.devices)

  const doips: DOIP[] = []
  for (const tester of Object.values(data.tester)) {
    if (tester.type == 'eth') {
      for (const val of ethBaseMap.values()) {
        const doip = new DOIP(val, tester, __dirname)
        doips.push(doip)
      }
    }
  }

  const scriptNodes = await startEnabledScriptNodes(
    projectPath,
    projectName,
    data,
    canBaseMap,
    linBaseMap,
    doips,
    ethBaseMap,
    pwmBaseMap,
    someipMap,
    serialBaseMap
  )

  try {
    const node = new NodeClass(
      testItem,

      projectPath,
      projectName,

      {
        testOnly: true,
        id: testItem.id
      }
    )
    node.init(
      testItem,
      canBaseMap,
      linBaseMap,
      doips,
      ethBaseMap,
      pwmBaseMap,
      someipMap,
      serialBaseMap,
      data.tester
    )
    //surpress log this stage
    node.log!.log.silent = true

    await node.start({})
    let testInfo: TestEvent[] | undefined = undefined

    try {
      testInfo = await node.getTestInfo()
    } catch (e) {
      closeScriptNodes(scriptNodes)
      exit(-1)
    }
    if (!testInfo) {
      closeScriptNodes(scriptNodes)
      exit(-1)
    }

    if (justShowTree) {
      printTestTree(testInfo)
      node.close()
      closeScriptNodes(scriptNodes)
      await closeDevice(canBaseMap, linBaseMap, ethBaseMap, pwmBaseMap, serialBaseMap, someipMap)
      return
    }
    node.close()

    const node1 = new NodeClass(testItem, projectPath, projectName, {
      id: testItem.id
    })
    node1.init(
      testItem,
      canBaseMap,
      linBaseMap,
      doips,
      ethBaseMap,
      pwmBaseMap,
      someipMap,
      serialBaseMap,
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

    if (reportPath) {
      const html = await node1.generateHtml(reportPath, true)
      reportPath = path.join(process.cwd(), reportPath)
      await fsP.writeFile(reportPath, html)
      sysLog.info(`test report saved to ${reportPath}`)
    }
    await node1.closeAsync()
    closeScriptNodes(scriptNodes)

    await closeDevice(canBaseMap, linBaseMap, ethBaseMap, pwmBaseMap, serialBaseMap, someipMap)

    if (testSummary.failed > 0) {
      exit(-1)
    }
  } finally {
    closeScriptNodes(scriptNodes)
  }
}

function closeScriptNodes(nodes: NodeClass[]) {
  while (nodes.length) {
    const node = nodes.pop()
    try {
      node?.close()
    } catch (err: any) {
      sysLog.error(formatError(err))
    }
  }
}

async function startEnabledScriptNodes(
  projectPath: string,
  projectName: string,
  data: DataSet,
  canBaseMap: Awaited<ReturnType<typeof deviceMain>>['canBaseMap'],
  linBaseMap: Awaited<ReturnType<typeof deviceMain>>['linBaseMap'],
  doips: DOIP[],
  ethBaseMap: Awaited<ReturnType<typeof deviceMain>>['ethBaseMap'],
  pwmBaseMap: Awaited<ReturnType<typeof deviceMain>>['pwmBaseMap'],
  someipMap: Awaited<ReturnType<typeof deviceMain>>['someipMap'],
  serialBaseMap: Awaited<ReturnType<typeof deviceMain>>['serialBaseMap']
) {
  const started: NodeClass[] = []
  for (const node of Object.values(data.nodes)) {
    if (!isRunnableScriptNode(node)) {
      if (!node.isTest && node.disabled) {
        sysLog.info(`skip disabled node ${node.name}`)
      }
      continue
    }
    const scriptNode = new NodeClass(node, projectPath, projectName)
    scriptNode.init(
      node,
      canBaseMap,
      linBaseMap,
      doips,
      ethBaseMap,
      pwmBaseMap,
      someipMap,
      serialBaseMap,
      data.tester
    )
    try {
      await scriptNode.start()
      started.push(scriptNode)
      sysLog.info(`start node ${node.name}`)
    } catch (err: any) {
      scriptNode.log?.systemMsg(formatError(err), 0, 'error')
      scriptNode.close()
    }
  }
  return started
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
