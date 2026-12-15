#!/usr/bin/env node

// One private, short-lived Edge process per task. No enumeration of browser targets.
import { controls, route } from './gemini-route.mjs';
import { chatTurn } from './gemini-turn.mjs';
import { workspace, workspaceRoot, workspaceTool } from './gemini-workspace.mjs';
import { startEdge, profileFor } from './start-gemini-edge.mjs';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { truncate } from './gemini-output.mjs';
export { truncate };

const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_OUTPUT_CHARS = 2_000;
const MAX_OUTPUT_CHARS = 20_000;
const METRICS_ENABLED = process.env.GEMINI_EDGE_METRICS === '1';
let requestBytes = 0;
let responseBytes = 0;
let requestCount = 0;
let responseCount = 0;

// This is deliberately a dependency-free estimate for orchestration accounting.
// Exact Gemini billing tokens are unavailable through the Web UI.
export function estimateTokens(text) {
  return Math.ceil((typeof text === 'number' ? text : String(text).length) / 4);
}

function recordMetrics(kind, payload) {
  const bytes = Buffer.byteLength(payload, 'utf8');
  if (kind === 'request') {
    requestBytes += bytes;
    requestCount += 1;
  } else {
    responseBytes += bytes;
    responseCount += 1;
  }
}

function printMetrics() {
  if (!METRICS_ENABLED) return;
  process.stderr.write(
    `[gemini-edge-mcp metrics] requests=${requestCount} responses=${responseCount} ` +
      `request_bytes=${requestBytes} response_bytes=${responseBytes} ` +
      `estimated_wire_tokens=${estimateTokens(requestBytes + responseBytes)}\n`,
  );
}

const TOOL = {
  name: 'gemini_run',
  description: 'Keep short questions and small edits local. Delegate substantial reviews or analysis to Gemini Chat. Prefer gemini_workspace for larger bounded edits. Never paste rejected files or secrets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...controls,
      prompt: { type: 'string', minLength: 1, maxLength: 20000 },
      timeout_ms: { type: 'integer', minimum: 1000, maximum: 300000, default: 120000 },
      max_output_chars: { type: 'integer', minimum: 100, maximum: 20000, default: 2000 },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

async function launch(signal, profile) {
  const child = startEdge({ managed: true, profile });
  const exit = once(child, 'exit').catch(() => {});
  let browser;
  const stop = async () => {
    if (browser) {
      await Promise.race([browser.command('Browser.close').catch(() => {}), sleep(500)]);
      browser.close();
    }
    await Promise.race([exit, sleep(1200)]);
    if (child.exitCode === null && child.pid) child.kill();
  };
  try {
    // Only use the ephemeral endpoint announced by this child.
    const url = await new Promise((resolve, reject) => {
      let tail = '';
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Close the dedicated Edge profile before running a task.')));
      child.stderr.on('data', chunk => {
        tail = (tail + chunk).slice(-2048);
        const match = tail.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]+)\s/i);
        if (match) {
          signal.removeEventListener('abort', abort);
          resolve(new URL(match[1]));
        }
      });
    });
    browser = new CdpPage(url.href);
    const cancel = () => browser.close();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      await browser.ready;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
    return { endpoint: new URL('http://' + url.host), stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function openChat(endpoint, signal) {
  const response = await fetch(new URL('/json/new?about:blank', endpoint), {
    method: 'PUT', redirect: 'error', signal,
  });
  if (!response.ok) throw new Error('Could not open the isolated Edge tab.');
  const target = await response.json();
  const ws = new URL(target.webSocketDebuggerUrl);
  if (ws.protocol !== 'ws:' || ws.host !== endpoint.host || ws.pathname !== '/devtools/page/' + target.id) {
    throw new Error('Unexpected Edge target.');
  }
  return target;
}

class CdpPage {
  constructor(webSocketDebuggerUrl) {
    this.socket = new WebSocket(webSocketDebuggerUrl);
    this.nextId = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.socket.addEventListener('close', () => reject(new Error('Edge closed.')), { once: true });
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', () => reject(new Error('Could not connect to the Edge CDP WebSocket.')), { once: true });
    });
    this.socket.addEventListener('message', event => this.handleMessage(event.data));
    this.socket.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('Edge CDP connection closed.'));
      this.pending.clear();
    });
  }

  handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!message.id) return;
    const request = this.pending.get(message.id);
    if (!request) return;
    this.pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message || 'Edge CDP command failed.'));
    else request.resolve(message.result);
  }

  async command(method, params = {}) {
    await this.ready;
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.command('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result?.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'Gemini page evaluation failed.');
    }
    return result?.result?.value;
  }

  close() {
    try { this.socket.close(); } catch { /* already closed */ }
  }
}

async function runGemini({ prompt, timeoutMs, maxOutputChars, signal, rawCode, selection }) {
  const deadline = Date.now() + timeoutMs;
  const log = msg => { if (METRICS_ENABLED) console.error(Date.now() - deadline + timeoutMs, msg); };
  const edge = await launch(signal, profileFor(selection.account));
  log('launched');
  let page;
  const abort = () => page?.close();
  try {
    const target = await openChat(edge.endpoint, signal);
    signal.throwIfAborted();
    page = new CdpPage(target.webSocketDebuggerUrl);
    signal.addEventListener('abort', abort, { once: true });
    await page.command('Page.addScriptToEvaluateOnNewDocument', {
      source: `if (location.origin === 'https://gemini.google.com') {
        const observer = new MutationObserver(() => {
          if (!document.documentElement) return;
          observer.disconnect();
          const style = document.createElement('style');
          style.textContent = 'mat-sidenav, [aria-label="Side Navigation" i] { display:none!important;visibility:hidden!important }';
          document.documentElement.append(style);
        });
        observer.observe(document, { childList: true });
      }`,
    });
    log('before navigate');
    await page.command('Page.navigate', { url: 'https://gemini.google.com/app' });
    for (;;) {
      signal.throwIfAborted();
      const ready = await page.evaluate(`document.readyState === 'complete' && location.origin === 'https://gemini.google.com' &&
        !!document.querySelector('.ql-editor.textarea') && !!document.querySelector('a[href*="SignOutOptions"]')`);
      if (ready) break;
      if (Date.now() > deadline - timeoutMs + 60000) throw new Error('Open Edge with --headful and check Gemini sign-in.');
      await sleep(250);
    }
    log('ready');
    await sleep(500);
    signal.throwIfAborted();
    const result = await page.evaluate(`(${chatTurn})(${JSON.stringify(prompt)},${maxOutputChars},${deadline},${rawCode},${JSON.stringify(selection)})`);
    if (!result?.text) throw new Error(result?.error || 'No Gemini response.');
    if (METRICS_ENABLED) console.error('turn_ms', JSON.stringify(result.timing));
    return truncate(result.text, maxOutputChars);
  } finally {
    signal.removeEventListener('abort', abort);
    page?.close();
    await edge.stop();
  }
}

function reply(id, result) {
  if (process.argv.includes('--once')) {
    if (result.isError) return fail(id, -32000, result.content[0].text);
    process.stdout.write(result.content[0].text + '\n');
    return;
  }
  const payload = JSON.stringify({ jsonrpc: '2.0', id, result });
  recordMetrics('response', payload);
  process.stdout.write(`${payload}\n`);
}

function fail(id, code, message) {
  if (process.argv.includes('--once')) {
    process.exitCode = 1;
    process.stderr.write(message + '\n');
    return;
  }
  const payload = JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
  recordMetrics('response', payload);
  process.stdout.write(`${payload}\n`);
}

// A task-specific server environment overrides the optional staging directory.
const staging = !process.env.GEMINI_WORKSPACE_ROOT && process.argv[2] === '--staging-root'
  ? workspaceRoot(process.argv[3]) : undefined;
const root = process.env.GEMINI_WORKSPACE_ROOT || staging;
const scopedTool = staging ? structuredClone(workspaceTool) : workspaceTool;
if (staging) {
  scopedTool.inputSchema.properties.folder = {
    type: 'string', minLength: 1, not: { const: '.' },
    description: 'Fresh task subfolder under ' + staging + '. Stage approved copies here and review before copying back.',
  };
}
const tools = root ? [scopedTool, TOOL] : [TOOL];
let active = false;
async function handle(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return;
  if (message.method === 'notifications/cancelled' && active && active.id === message.params?.requestId) {
    active.controller.abort(new Error('Cancelled.'));
  }
  if (message.id == null) return;
  if (message.method === 'ping') return reply(message.id, {});
  if (message.method === 'initialize') {
    return reply(message.id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      ...(root && { instructions: 'Answer short questions and make small edits locally unless delegation is explicit. Prefer gemini_workspace for substantial bounded coding tasks. Default to Neon High Chat. Keep unsupported edits local.' +
        (staging ? ' Stage approved copies in a fresh subfolder of ' + staging + '. Review before copying edits back.' : '') }),
      serverInfo: { name: 'gemini-edge-mcp', version: '0.1.0' },
    });
  }
  if (message.method === 'tools/list') return reply(message.id, { tools });
  if (message.method !== 'tools/call') return fail(message.id, -32601, `Unsupported method: ${message.method}`);
  if (active) return fail(message.id, -32000, 'A Gemini turn is already running. Wait for it to finish before submitting another bounded task.');

  const name = message.params?.name;
  if (!tools.some(tool => tool.name === name)) return fail(message.id, -32602, 'Tool unavailable.');
  const args = message.params?.arguments || {};
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  if (!prompt || prompt.length > 20000) return fail(message.id, -32602, 'Expected a prompt of 1 to 20000 characters.');
  const timeoutMs = clampNumber(args.timeout_ms, DEFAULT_TIMEOUT_MS, 1_000, MAX_TIMEOUT_MS);
  const controller = new AbortController();
  active = { id: message.id, controller };
  const timer = setTimeout(() => controller.abort(new Error('Gemini deadline exceeded.')), timeoutMs);
  try {
    const selection = route(args);
    const generate = (input, maxOutputChars, rawCode = false) => runGemini({
      prompt: input,
      timeoutMs,
      maxOutputChars, rawCode, selection,
      signal: controller.signal,
    });
    if (staging && name === workspaceTool.name && args.folder === '.') {
      throw new Error('Select a dedicated task subfolder under the staging root.');
    }
    const text = name === workspaceTool.name
      ? await workspace(root, args, request => generate(request, 20001, true), controller.signal)
      : await generate(prompt, clampNumber(args.max_output_chars, DEFAULT_MAX_OUTPUT_CHARS, 100, MAX_OUTPUT_CHARS));
    controller.signal.throwIfAborted();
    reply(message.id, { content: [{ type: 'text', text }] });
  } catch (error) {
    const text = controller.signal.reason?.message ?? (error instanceof Error ? error.message : String(error));
    reply(message.id, { isError: true, content: [{ type: 'text', text }] });
  } finally {
    clearTimeout(timer);
    active = false;
  }
}

if (process.argv.includes('--help')) {
  console.error('Default: MCP stdio. --staging-root <absolute-folder>: fallback workspace. --once: read one UTF-8 prompt from stdin. --config [absolute-task-folder]: print MCP client JSON.');
} else if (process.argv.includes('--config')) {
  const gemini_edge = { command: process.execPath, args: [fileURLToPath(import.meta.url)] };
  const folder = process.argv[process.argv.indexOf('--config') + 1];
  if (folder) gemini_edge.env = { GEMINI_WORKSPACE_ROOT: workspaceRoot(folder) };
  console.log(JSON.stringify({ mcpServers: { gemini_edge } }, null, 2));
} else if (process.argv.includes('--once')) {
  let prompt = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    prompt += chunk;
    if (prompt.length > 20002) break;
  }
  if (prompt.length > 20002) fail(1, -32602, 'Prompt exceeds 20000 characters.');
  else await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: TOOL.name, arguments: { prompt } } });
} else {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', line => {
    if (!line.trim()) return;
    recordMetrics('request', line);
    let message;
    try { message = JSON.parse(line); } catch { return fail(null, -32700, 'Parse error'); }
    void handle(message);
  });
  process.on('exit', printMetrics);
}
