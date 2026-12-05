/**
 * Test tools: run_test / get_test_tree / get_test_report.
 * Execution logic mirrors `src/cli/test.ts` (same NodeClass + testTree utilities).
 */
import { z } from 'zod'
import path from 'path'
import fsP from 'fs/promises'
import type { McpSession } from '../session'
import { parseProject } from 'src/cli/project'
import { ensureScriptBuilt, ensureProjectScriptsBuilt } from 'src/cli/build'
import { NodeClass } from 'src/main/nodeItem'
import { ProjectRuntime } from 'src/main/projectRuntime'
import {
  buildTestSubTree,
  createTestLogGate,
  prepareTestRun,
  summarizeTestEvents,
  TEST_SENTINEL_NAME,
  type DiscoveredTestNode
} from 'nodeCan/testTree'
import type { TestEvent } from 'node:test/reporters'
import type { NodeItem } from 'src/preload/data'

type ToolResult = {
  [x: string]: unknown
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

type ToolAnnotations = {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

function treeToJson(node: DiscoveredTestNode): any {
  return {
    label: node.label,
    children: (node.children ?? []).map(treeToJson)
  }
}

export function registerTestTools(
  server: {
    registerTool: (
      name: string,
      config: {
        title: string
        description: string
        inputSchema: Record<string, z.ZodType>
        annotations?: ToolAnnotations
      },
      handler: (args: any) => Promise<ToolResult>
    ) => void
  },
  session: McpSession
) {
  server.registerTool(
    'get_test_tree',
    {
      title: 'Get test tree',
      description:
        'Discover the test structure of a test config without running it. Needs NO open session and no hardware.',
      inputSchema: {
        project_path: z.string().describe('Absolute path of the .ecb project file'),
        name: z.string().describe('Test config name (node name with isTest)')
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
    },
    async (args: { project_path: string; name: string }) => {
      try {
        // live discovery when attached to a GUI session
        const client = session.attachFor(args.project_path)
        if (client) {
          const tree = await client.call('test.discover', { name: args.name }, 60000)
          return ok({ name: args.name, tree })
        }
        const { data, projectPath, projectName } = await parseProject(args.project_path)
        const testItem = Object.values(data.nodes).find(
          (t) => t.name == args.name && t.isTest
        ) as NodeItem | undefined
        if (!testItem) return fail(`test config "${args.name}" not found`)
        if (!testItem.script) return fail(`test config "${args.name}" has no script`)

        // TS scripts must be compiled to .ScriptBuild before the worker can load them
        await ensureScriptBuilt(projectPath, projectName, data, testItem.script, { isTest: true })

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
        let testInfo: TestEvent[] | undefined
        try {
          await discoveryNode.start({})
          testInfo = (await discoveryNode.getTestInfo()) as TestEvent[] | undefined
        } finally {
          await discoveryNode.closeAsync()
        }

        const filtered = (testInfo ?? []).filter(
          (item: any) => typeof item === 'object' && item.data && item.data.name !== TEST_SENTINEL_NAME
        ) as TestEvent[]
        const roots = buildTestSubTree(filtered, 'view')
        return ok({ name: args.name, tree: roots.map(treeToJson) })
      } catch (e: any) {
        return fail(`get_test_tree failed: ${e?.message ?? e}`)
      }
    }
  )

  server.registerTool(
    'run_test',
    {
      title: 'Run test',
      description:
        'Run a test config in the currently open project session. Returns a summary with passed/failed/skipped counts and failed test names. ' +
        'WARNING: tests may send diagnostic requests to real ECU hardware or a live vehicle bus (e.g. UDS write/routine-control operations); ' +
        'confirm with the user before executing. Requires open_project first.',
      inputSchema: {
        name: z.string().describe('Test config name'),
        pattern: z
          .string()
          .optional()
          .describe('Only run tests whose full name matches this regex'),
        report_path: z
          .string()
          .optional()
          .describe('If set, write an HTML report to this path')
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }
    },
    async (args: { name: string; pattern?: string; report_path?: string }) => {
      let node1: NodeClass | undefined
      try {
        // attach mode: run inside the GUI's live session (shared device maps)
        const attach = session.attach
        if (attach) {
          const result = await attach.call(
            'test.run',
            { name: args.name, pattern: args.pattern, reportPath: args.report_path },
            600000
          )
          return ok(result)
        }
        const runtime = session.requireRuntime()
        const { data, projectPath, projectName } = session.requireData()

        const testItem = Object.values(data.nodes).find(
          (t) => t.name == args.name && t.isTest
        ) as NodeItem | undefined
        if (!testItem) return fail(`test config "${args.name}" not found`)
        if (!testItem.script) return fail(`test config "${args.name}" has no script`)
        if (testItem.disabled) return fail(`test config "${args.name}" is disabled`)

        // TS scripts must be compiled before the worker can load them
        await ensureScriptBuilt(projectPath, projectName, data, testItem.script, { isTest: true })
        await ensureProjectScriptsBuilt(projectPath, projectName, data)

        // discovery pass: structure + selection planning (hardware already open in session)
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
        let testInfo: TestEvent[] | undefined
        try {
          await discoveryNode.start({})
          testInfo = (await discoveryNode.getTestInfo()) as TestEvent[] | undefined
        } finally {
          await discoveryNode.closeAsync()
        }

        // run pass: real node wired to the session's hardware maps
        node1 = new NodeClass(testItem, projectPath, projectName, { id: testItem.id })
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

        const EnableObj: Record<number, boolean> = {}
        let selectedIds: string[] | undefined
        let leafIds: string[] | undefined
        const logGate = createTestLogGate(testItem.id)
        node1.log!.log.silent = true
        if (testInfo && testInfo.length > 0) {
          const plan = prepareTestRun(testInfo, testItem.id, args.pattern)
          Object.assign(EnableObj, plan.enable)
          selectedIds = plan.selectedIds
          leafIds = plan.leafIds
          logGate.setSelected(selectedIds)
        }

        await node1.start(EnableObj)
        const finalTestInfo = (await node1.getTestInfo()) as TestEvent[] | undefined
        const summary = summarizeTestEvents(finalTestInfo ?? [], {
          prefix: testItem.id,
          selectedIds,
          leafIds: leafIds ? new Set(leafIds) : undefined
        })

        let reportSaved: string | undefined
        if (args.report_path) {
          const html = await node1.generateHtml(args.report_path, true)
          const abs = path.isAbsolute(args.report_path)
            ? args.report_path
            : path.join(process.cwd(), args.report_path)
          await fsP.writeFile(abs, html)
          reportSaved = abs
        }

        return ok({
          name: args.name,
          total: summary.total,
          passed: summary.passed,
          failed: summary.failed,
          skipped: summary.skipped,
          failedTests: summary.failedTests,
          report: reportSaved
        })
      } catch (e: any) {
        return fail(`run_test failed: ${e?.message ?? e}`)
      } finally {
        if (node1) {
          await node1.closeAsync()
        }
      }
    }
  )

  server.registerTool(
    'get_test_report',
    {
      title: 'Get test report',
      description:
        'Read a previously generated HTML test report and return a text summary (size and failed-test names). No hardware needed.',
      inputSchema: {
        report_path: z.string().describe('Absolute path of the HTML report file')
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
    },
    async (args: { report_path: string }) => {
      try {
        const abs = path.isAbsolute(args.report_path)
          ? args.report_path
          : path.join(process.cwd(), args.report_path)
        const html = await fsP.readFile(abs, 'utf-8')
        // minimal extraction: failed test labels appear in the report tree
        const failedMatches = [...html.matchAll(/class="[^"]*fail[^"]*"[^>]*>([^<]{1,120})</gi)].map(
          (m) => m[1].trim()
        )
        return ok({
          path: abs,
          size: html.length,
          suspectedFailedLabels: [...new Set(failedMatches)].slice(0, 20)
        })
      } catch (e: any) {
        return fail(`get_test_report failed: ${e?.message ?? e}`)
      }
    }
  )
}
