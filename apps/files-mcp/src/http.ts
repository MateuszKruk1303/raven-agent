#!/usr/bin/env bun
/**
 * MCP HTTP Server Entry Point
 *
 * Starts files-mcp as an HTTP server using the StreamableHTTP transport.
 * Spawned by raven-agent when a user launches a local MCP server.
 *
 * Environment variables:
 *   PORT     - Port to listen on (default: 3030)
 *   FS_ROOT  - Root directory for filesystem access
 *   FS_ROOTS - Comma-separated list of root directories
 */

import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { config } from './config/env.js';
import { buildServer } from './core/mcp.js';

const port = parseInt(process.env['PORT'] ?? '3030', 10);

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : undefined);
      } catch {
        resolve(undefined);
      }
    });
    req.on('error', reject);
  });
}

// Session map: sessionId -> transport
const sessions = new Map<string, StreamableHTTPServerTransport>();

const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Mcp-Session-Id');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = req.url?.split('?')[0];

  if (url === '/mcp') {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    const body = req.method === 'POST' ? await readJsonBody(req) : undefined;

    // Route to existing session
    if (sessionId && sessions.has(sessionId)) {
      const transport = sessions.get(sessionId)!;
      await transport.handleRequest(req, res, body);
      return;
    }

    // New session: must be an initialize request
    if (req.method === 'POST' && isInitializeRequest(body)) {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, transport);
        },
      });

      transport.onclose = () => {
        if (transport.sessionId) {
          sessions.delete(transport.sessionId);
        }
      };

      const mcpServer = buildServer({
        name: config.NAME,
        version: config.VERSION,
        instructions: config.INSTRUCTIONS,
      });

      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    // No valid session and not an initialize request
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'No valid session. Send an initialize request first.' }));
    return;
  }

  if (url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('OK');
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

httpServer.listen(port, () => {
  process.stderr.write(`[files-mcp] HTTP server running on http://localhost:${port}\n`);
  process.stderr.write(`[files-mcp] MCP endpoint: http://localhost:${port}/mcp\n`);
  if (config.MOUNTS.length > 0) {
    process.stderr.write(
      `[files-mcp] Mounts: ${config.MOUNTS.map((m) => `${m.name} → ${m.absolutePath}`).join(', ')}\n`,
    );
  }
});

process.on('SIGINT', () => { httpServer.close(); process.exit(0); });
process.on('SIGTERM', () => { httpServer.close(); process.exit(0); });
