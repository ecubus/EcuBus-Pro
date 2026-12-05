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
        // live view when attached to a GUI session that has this project open
        const client = session.attachFor(args.project_path)
        if (client) {
          return ok(await client.call('project.info'))
        }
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
        'Open an EcuBus-Pro project session. By default (mode=auto) it ATTACHES to a running ' +
        'EcuBus-Pro GUI instance that already has this project open (guest lease: shared session, ' +
        'hardware stays owned by the GUI, close_project only detaches). If no GUI instance is ' +
        'found, it opens hardware standalone in this process. ' +
        'WARNING (standalone mode): the configured devices may be attached to real ECU hardware ' +
        'or a live vehicle bus; confirm with the user before executing. ' +
        'Call close_project when done.',
      inputSchema: {
        project_path: z.string().describe('Absolute path of the .ecb project file'),
        mode: z
          .enum(['auto', 'attach', 'standalone'])
          .optional()
          .describe(
            'auto (default): attach to a running GUI session if present, else standalone; ' +
              'attach: require a running GUI session, never open hardware here; ' +
              'standalone: always open hardware in this process'
          )
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }
    },
    async (args: { project_path: string; mode?: 'auto' | 'attach' | 'standalone' }) => {
      try {
        const { data, mode } = await session.open(args.project_path, args.mode)
        return ok({
          opened: true,
          mode,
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
      description:
        'Close the current project session. In attach mode this only detaches (releases the ' +
        'lease) — the GUI session and its hardware are never touched. In standalone mode this ' +
        'stops all hardware devices opened by this process.',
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
