/**
 * Trace tools: get_trace - query raw bus traffic (main-side ring buffer,
 * independent of window filters), export_trace - export the Trace window's
 * VISIBLE rows through its own ExcelJS/ASC builders (attach mode only).
 */
import { z } from 'zod'
import path from 'path'
import fsP from 'fs/promises'
import type { McpSession } from '../session'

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

/** Bus-traffic methods captured into the local ring (standalone mode). */
const TRACE_METHODS = new Set([
  'canBase',
  'canError',
  'linBase',
  'linError',
  'linWarning',
  'linEvent',
  'ipBase',
  'serialBase',
  'someipBase',
  'xcp',
  'osTrace'
])

export type TraceLine = { ts: string; level: string; method: string; entry: any }

// local ring for standalone mode (attach mode reads the GUI session's ring)
const traceBuffer: TraceLine[] = []
const MAX_TRACE_LINES = 20000

export function pushTrace(level: string, message: any) {
  if (!message || typeof message !== 'object' || !TRACE_METHODS.has(message.method)) {
    return
  }
  traceBuffer.push({ ts: new Date().toISOString(), level, method: message.method, entry: message })
  if (traceBuffer.length > MAX_TRACE_LINES) {
    traceBuffer.splice(0, traceBuffer.length - MAX_TRACE_LINES)
  }
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

function queryLocal(
  params: { method?: string; id?: string; contains?: string; limit?: number }
): { total: number; rows: TraceLine[] } {
  let rows = traceBuffer
  const sub = params.contains
  if (params.method) rows = rows.filter((r) => r.method === params.method)
  if (params.id !== undefined) {
    const id = String(params.id)
    rows = rows.filter((r) => String(r.entry?.id ?? '') === id)
  }
  if (sub) {
    rows = rows.filter((r) => JSON.stringify(r.entry).includes(sub))
  }
  const n = params.limit ?? 100
  return { total: rows.length, rows: rows.slice(-n) }
}

export function registerTraceTools(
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
    'get_trace',
    {
      title: 'Get trace',
      description:
        'Query recent bus traffic (CAN/LIN/serial/... frames) captured by the runtime. ' +
        'In attach mode reads the GUI session traffic; standalone reads this process. ' +
        'Rows carry the raw frame entries (id, data, direction, device). Read-only.',
      inputSchema: {
        method: z
          .string()
          .optional()
          .describe('Filter by entry method: canBase, canError, linBase, linError, ipBase, ...'),
        id: z.string().optional().describe('Filter by frame id (e.g. "0x7df" or decimal as string)'),
        contains: z.string().optional().describe('Only rows whose serialized entry contains this substring'),
        limit: z.number().optional().describe('Max rows to return, default 100')
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
    },
    async (args: { method?: string; id?: string; contains?: string; limit?: number }) => {
      try {
        const client = session.attach
        if (client) {
          return ok(await client.call('trace.query', args))
        }
        return ok(queryLocal(args))
      } catch (e: any) {
        return fail(`get_trace failed: ${e?.message ?? e}`)
      }
    }
  )

  server.registerTool(
    'export_trace',
    {
      title: 'Export trace',
      description:
        "Export the Trace window's VISIBLE rows to a file using the window's own export " +
        'formats (ExcelJS .xlsx or Vector .asc). What the user sees is what gets exported. ' +
        'Requires an attached GUI session (mode=attach). Read-only.',
      inputSchema: {
        format: z.enum(['xlsx', 'asc']).describe('Export format'),
        path: z.string().describe('Absolute path of the file to write')
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
    },
    async (args: { format: 'xlsx' | 'asc'; path: string }) => {
      try {
        const client = session.attach
        if (!client) {
          return fail(
            'export_trace requires an attached GUI session (it exports exactly what the Trace window shows); call open_project with mode=attach first'
          )
        }
        const result = await client.call('trace.export', { format: args.format }, 30000)
        const abs = path.isAbsolute(args.path) ? args.path : path.join(process.cwd(), args.path)
        const buf =
          result.encoding === 'base64' ? Buffer.from(result.content, 'base64') : Buffer.from(result.content, 'utf8')
        await fsP.writeFile(abs, buf)
        return ok({ path: abs, format: args.format, size: buf.length })
      } catch (e: any) {
        return fail(`export_trace failed: ${e?.message ?? e}`)
      }
    }
  )
}
