/**
 * Log tools: read_logs — tail the in-process log ring buffer.
 */
import { z } from 'zod'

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

export type LogLine = { ts: string; level: string; message: string }

// Ring buffer fed by the stderr logging transport in index.ts.
export const logBuffer: LogLine[] = []
const MAX_LOG_LINES = 2000

export function pushLog(level: string, message: string) {
  logBuffer.push({ ts: new Date().toISOString(), level, message })
  if (logBuffer.length > MAX_LOG_LINES) {
    logBuffer.splice(0, logBuffer.length - MAX_LOG_LINES)
  }
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

export function registerLogTools(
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
  session: { attach?: { call: (method: string, params?: any, timeoutMs?: number) => Promise<any> } }
) {
  server.registerTool(
    'read_logs',
    {
      title: 'Read logs',
      description:
        'Read recent runtime log lines captured by this MCP server (device errors, test progress, UDS traffic warnings). Useful for diagnosing failures.',
      inputSchema: {
        lines: z.number().optional().describe('Number of recent lines to return, default 50'),
        level: z
          .string()
          .optional()
          .describe('Filter by level: debug/info/warn/error. Omit for all.'),
        contains: z.string().optional().describe('Only return lines containing this substring')
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
    },
    async (args: { lines?: number; level?: string; contains?: string }) => {
      try {
        // live logs when attached to a GUI session
        const attach = session.attach
        if (attach) {
          return ok(await attach.call('log.tail', args))
        }
        let out = logBuffer
        if (args.level) {
          out = out.filter((l) => l.level === args.level)
        }
        if (args.contains) {
          out = out.filter((l) => l.message.includes(args.contains!))
        }
        const n = args.lines ?? 50
        return ok({ total: out.length, lines: out.slice(-n) })
      } catch (e: any) {
        return fail(`read_logs failed: ${e?.message ?? e}`)
      }
    }
  )
}
