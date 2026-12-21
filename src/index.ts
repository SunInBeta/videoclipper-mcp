#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { redactSecrets } from './client.js'
import { registerVideoClipperTools } from './tools.js'

async function main(): Promise<void> {
  const server = new McpServer({
    name: 'videoclipper-mcp',
    version: '1.0.0',
  })
  registerVideoClipperTools(server)
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch((error: unknown) => {
  const message = redactSecrets(error instanceof Error ? error.stack ?? error.message : String(error))
  process.stderr.write(`[videoclipper-mcp] fatal: ${message}\n`)
  process.exit(1)
})
