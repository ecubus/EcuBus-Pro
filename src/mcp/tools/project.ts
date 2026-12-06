/**
 * Project lifecycle tools: open_project / close_project / list_devices.
 */
import { z } from 'zod'
import type { McpSession } from '../session'
import { parseProject } from 'src/cli/project'
import type { UdsDevice } from 'nodeCan/uds'
import type { TesterInfo } from 'src/main/share/tester'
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

function deviceSummary(id: string, device: UdsDevice) {
  const vendor =
    device.type === 'can'
      ? device.canDevice?.vendor
      : device.type === 'lin'
        ? device.linDevice?.vendor
        : device.type === 'eth'
          ? device.ethDevice?.vendor
          : device.type === 'serial'
            ? device.serialDevice?.vendor
            : device.type === 'pwm'
              ? device.pwmDevice?.vendor
              : undefined
  return { id, type: device.type, vendor }
}

export function registerProjectTools(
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
    'list_devices',
    {
      title: 'List devices',
      description:
        'Read an EcuBus-Pro project file and list its devices, testers, sequences and test items. Read-only, no hardware access.',
      inputSchema: {
        project_path: z.string().describe('Absolute path of the .ecb project file')
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
    },
    async (args: { project_path: string }) => {
      try {
        const { data } = await parseProject(args.project_path)
        return ok({
          devices: Object.entries(data.devices).map(([id, d]) => deviceSummary(id, d)),
          testers: Object.values(data.tester).map((t: TesterInfo) => ({
            name: t.name,
            device: t.targetDeviceId,
            sequences: t.seqList?.map((s) => s.name) ?? []
          })),
          nodes: Object.values(data.nodes).map((n: NodeItem) => ({
            id: n.id,
            name: n.name,
            type: n.isTest ? 'test' : 'node',
            script: n.script,
            disabled: n.disabled ?? false
          }))
        })
      } catch (e: any) {
        return fail(`list_devices failed: ${e?.message ?? e}`)
      }
    }
  )

  server.registerTool(
    'open_project',
    {
      title: 'Open project',
      description:
        'Open an EcuBus-Pro project and start its hardware devices (CAN/LIN/DoIP/serial). ' +
        'WARNING: the configured devices may be attached to real ECU hardware or a live vehicle bus; ' +
        'confirm with the user before executing. Creates a stateful session required by run_test. ' +
        'Call close_project when done.',
      inputSchema: {
        project_path: z.string().describe('Absolute path of the .ecb project file')
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }
    },
    async (args: { project_path: string }) => {
      try {
        const data = await session.open(args.project_path)
        return ok({
          opened: true,
          devices: Object.keys(data.devices).length,
          testers: Object.keys(data.tester).length,
          nodes: Object.keys(data.nodes).length
        })
      } catch (e: any) {
        return fail(`open_project failed: ${e?.message ?? e}`)
      }
    }
  )

  server.registerTool(
    'close_project',
    {
      title: 'Close project',
      description: 'Stop all hardware devices and close the current project session.',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
    },
    async () => {
      try {
        await session.close()
        return ok({ closed: true })
      } catch (e: any) {
        return fail(`close_project failed: ${e?.message ?? e}`)
      }
    }
  )
}
