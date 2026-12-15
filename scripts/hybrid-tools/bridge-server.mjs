// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Test-only lifecycle process for the browser closed-loop suite.
 *
 * Owns a real hybrid SSE MCP server (its own listen port) and a loopback HTTP bridge that
 * uses the real MCP SDK client to call that server. The browser fixture only talks to the
 * bridge; every business call still crosses SDK JSON-RPC/SSE. Endpoints:
 *   GET  /inventory -> real tools/list result
 *   POST /call      -> real tools/call result
 *   GET  /audit     -> server execution counters
 * Prints one `MCP_BRIDGE_READY {"bridgeUrl":...}` line and exits on SIGTERM/SIGINT.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startTestMcpServer } from '../linux-extension-test/mcp-sse-server.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../..');
const chromeRequire = createRequire(path.join(repoRoot, 'chrome-extension/package.json'));
const { Client } = chromeRequire('@modelcontextprotocol/sdk/client/index.js');
const { SSEClientTransport } = chromeRequire('@modelcontextprotocol/sdk/client/sse.js');

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Request body exceeds 1 MiB'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const mcp = await startTestMcpServer({ hybrid: true, quiet: true });
const client = new Client({ name: 'hybrid-closed-loop-bridge', version: '1.0.0' });
const transport = new SSEClientTransport(new URL(mcp.uri));
await client.connect(transport);

const bridge = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && req.url === '/inventory') {
      const tools = await client.listTools();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(tools));
      return;
    }

    if (req.method === 'GET' && req.url === '/audit') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ stats: mcp.getStats(), tempDir: mcp.tempDir }));
      return;
    }

    if (req.method === 'POST' && req.url === '/call') {
      const body = JSON.parse(await readBody(req));
      const result = await client.callTool({ name: body.name, arguments: body.arguments ?? {} });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
  }
});

const port = await new Promise((resolve, reject) => {
  bridge.once('error', reject);
  bridge.listen(0, '127.0.0.1', () => {
    bridge.off('error', reject);
    resolve(bridge.address().port);
  });
});

const bridgeUrl = `http://127.0.0.1:${port}`;
console.log(`MCP_BRIDGE_READY ${JSON.stringify({ bridgeUrl, sseUrl: mcp.uri, tempDir: mcp.tempDir })}`);

let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  await new Promise(resolve => {
    bridge.close(() => resolve());
    bridge.closeAllConnections?.();
  });
  await transport.close().catch(() => {});
  await client.close().catch(() => {});
  await mcp.close();
  const tempDir = mcp.tempDir;
  if (tempDir && fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(0);
};

process.on('SIGTERM', () => void close());
process.on('SIGINT', () => void close());
process.on('uncaughtException', err => {
  console.error(`[hybrid-bridge] ${err?.stack || err}`);
  void close();
});
process.on('unhandledRejection', err => {
  console.error(`[hybrid-bridge] ${err?.stack || err}`);
  void close();
});
