/**
 * EcuBus-Pro MCP server — stdio transport entry.
 *
 * Protocol runs on stdout, so ALL logging must go to stderr
 * (winston console transport would corrupt the MCP protocol stream).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createLogs } from 'src/main/log'
import Transport from 'winston-transport'
import { format } from 'winston'
import { McpSession } from './session'
import { registerProjectTools } from './tools/project'
import { registerTestTools } from './tools/test'
import { registerLogTools, pushLog } from './tools/log'
import { registerTraceTools, pushTrace } from './tools/trace'

/** winston transport writing to stderr and feeding the MCP log ring buffer. */
class McpLogTransport extends Transport {
  log(info: any, callback: () => void) {
    const message = typeof info.message === 'string' ? info.message : JSON.stringify(info.message)
    const line = `${info.timestamp ?? ''} [${info.level}] ${message}`.trim()
    process.stderr.write(line + '\n')
    pushLog(String(info.level ?? 'info'), message)
    pushTrace(String(info.level ?? 'info'), info.message)
    callback()
  }
}

async function main() {
  // global sysLog/scriptLog are required by projectRuntime/nodeItem internals
  createLogs(
    [() => new McpLogTransport({ level: 'debug' })],
    [format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' })]
  )

  const session = new McpSession()
  const server = new McpServer({ name: 'ecubus-pro', version: '0.1.0' })

  registerProjectTools(server, session)
  registerTestTools(server, session)
  registerLogTools(server, session)
  registerTraceTools(server, session)

  const transport = new StdioServerTransport()
  await server.connect(transport)
  process.stderr.write('ecubus-pro MCP server started (stdio)\n')
}

main().catch((e) => {
  process.stderr.write(`fatal: ${e?.stack ?? e}\n`)
  process.exit(1)
})
