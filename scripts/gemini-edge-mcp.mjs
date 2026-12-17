#!/usr/bin/env node

// Only access managed tabs. Never enumerate browser targets.
import { stageAttachments, uploadAttachments } from './gemini-upload.mjs';
import { controls, route } from './gemini-route.mjs';
import { chatTurn } from './gemini-turn.mjs';
import { hideGeminiSidebar } from './gemini-private-page.mjs';
import { browserPool } from './gemini-pool.mjs';
import { signInRequired, removeOwned, regularSession, serialQueue, verificationGate, audit } from './gemini-regular.mjs';
import { workspace, workspaceRoot, workspaceTool } from './gemini-workspace.mjs';
import { taskMonitor } from './gemini-monitor.mjs';
import { collectTask, fingerprint, taskAction, taskStore } from './gemini-tasks.mjs';
import { directoryFor, startEdge, profileFor, acquireProfile } from './start-gemini-edge.mjs';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { truncate } from './gemini-output.mjs';
export { truncate };

const MAX_TIMEOUT_MS = 2_147_483_647;
const timeoutOption = { type: 'integer', minimum: 1000, maximum: MAX_TIMEOUT_MS,
  description: 'Optional hard limit including queue time. Omit for unlimited Task or Chat with five minutes to first visible progress.' };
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
  description: 'Keep short questions and small edits local. Delegate substantial reviews or analysis to Gemini Chat. Prefer gemini_workspace for larger bounded edits. For full manuscripts or documents exceeding the inline limit, stage approved files and call gemini_run with folder and attachments, keeping the review instruction short. Do not paste or truncate large documents to fit. ZIP/PDF uploads support read-only analysis and explicit Task routing; Gemini may reject formats. Never paste rejected files or secrets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...controls,
      prompt: { type: 'string', minLength: 1, maxLength: 20000 },
      folder: { type:'string', description:'Task subfolder under the configured workspace or staging root. Required with attachments.' },
      attachments: { type:'array', minItems:1, maxItems:10, uniqueItems:true, items:{type:'string'}, description:'Approved relative file paths to upload to Gemini. Supports ZIP/PDF and research text. Sends entire files to Google. No local edits. Requires folder and configured root.' },
      timeout_ms: timeoutOption,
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
    // Let Edge flush its persistent profile before falling back to termination.
    const grace = AbortSignal.timeout(10000);
    await Promise.race([exit, new Promise(resolve => grace.addEventListener('abort', resolve, {once:true}))]);
    if (child.exitCode === null && child.pid) child.kill();
  };
  try {
    // Only use the ephemeral endpoint announced by this child.
    const url = await new Promise((resolve, reject) => {
      let tail = '';
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Edge exited before connecting. Check the dedicated sign-in window or another session using this profile. Nothing sent.')));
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
    return { endpoint: new URL('http://' + url.host), stop,
      closeTab: targetId => browser.command('Target.closeTarget', { targetId }) };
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
    this.stopOnVerification = () => this.close();
    verification.signal.addEventListener('abort', this.stopOnVerification, { once: true });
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
    if (message.method === 'Page.frameNavigated' && !message.params.frame.parentId) {
      this.mainFrame = message.params.frame.id;
      audit({ documentNavigation: true });
      verification.check(message.params.frame.url);
    }
    if (message.method === 'Page.navigatedWithinDocument' && message.params.frameId === this.mainFrame) {
      audit({ sameDocumentNavigation: true });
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
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error('Edge connection closed.');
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
    verification.signal.removeEventListener('abort', this.stopOnVerification);
    try { this.socket.close(); } catch { /* already closed */ }
  }
}

const maxTurns = Math.floor(clampNumber(process.env.GEMINI_MAX_TURNS, 15, 1, Number.MAX_SAFE_INTEGER));
const maxTabs = Math.floor(clampNumber(process.env.GEMINI_MAX_TABS, 2, 1, maxTurns));
const regular = process.env.GEMINI_CHAT_POLICY === 'delete';
const multi = regular && process.env.GEMINI_REGULAR_LAYOUT === 'multi';
const withBrowser = browserPool(acquireProfile, (signal, profile) =>
  launch(AbortSignal.any([signal, AbortSignal.timeout(60000)]), profile), regular && !multi ? maxTurns : maxTabs);
const verification = verificationGate();
async function runGemini(request) {
  const signal = AbortSignal.any([request.signal, verification.signal]);
  signal.throwIfAborted();
  try {
    return await withBrowser(profileFor(request.selection.account), signal, async edge => {
      if (!regular || request.selection.mode === "task") return runTab(edge, { ...request, signal });
      const admit = edge.admit ??= serialQueue();
      let target, page;
      const session = () => regularSession(async token => {
        target = await openChat(edge.endpoint, token);
        audit({ tab: 'open' });
        page = new CdpPage(target.webSocketDebuggerUrl);
        await page.command('Page.setWebLifecycleState', { state: 'active' });
        await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
        await page.command('Page.enable');
        await page.command('Page.addScriptToEvaluateOnNewDocument', { source: `(${hideGeminiSidebar})()` });
        return page;
      }, { admit, stop: verification.signal, upload: uploadAttachments });
      const run = multi ? session() : (edge.regular ??= session());
      try {
        return truncate(await run({ ...request, signal }), request.maxOutputChars);
      } finally {
        if (multi && target) {
          page?.close();
          const closed = await Promise.race([edge.closeTab(target.id).catch(() => null), sleep(1000)]);
          if (closed?.success) audit({ tab: 'close' });
        }
      }
    });
  } catch (error) {
    verification.signal.throwIfAborted();
    throw error;
  }
}

async function runTab(edge, { prompt, deadline, persistTask, maxOutputChars, signal, rawCode, selection, observed, attachments }) {
  const started = Date.now();
  const log = msg => { if (METRICS_ENABLED) console.error(Date.now() - started, msg); };
  let page, target;
  const abort = () => page?.close();
  try {
    signal.throwIfAborted();
    log('browser ready');
    target = await openChat(edge.endpoint, signal);
    signal.throwIfAborted();
    page = new CdpPage(target.webSocketDebuggerUrl);
    signal.addEventListener('abort', abort, { once: true });
    await page.command('Page.enable');
    await page.command('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${hideGeminiSidebar})()`,
    });
    log('before navigate');
    const navigation = await page.command('Page.navigate', { url: 'https://gemini.google.com/app' });
    if (navigation.errorText) throw new Error('Gemini navigation failed. Nothing sent.');
    for (;;) {
      signal.throwIfAborted();
      const ready = await page.evaluate(`(() => {
        const signed = !!document.querySelector('a[href*="SignOutOptions"], [aria-label*="Google Account" i], [aria-label*="account" i][role="button"], [data-email]');
        const editor = !!document.querySelector('.ql-editor.textarea, rich-textarea .ql-editor, [contenteditable="true"][role="textbox"], textarea[aria-label*="prompt" i]');
        return document.readyState !== 'loading' && location.origin === 'https://gemini.google.com' &&
          location.pathname === '/app' && signed && editor && !!document.querySelector('bard-mode-switcher button');
      })()`);
      if (ready) break;
      if (Date.now() > started + 60000) {
        if (await page.evaluate(`(${signInRequired})()`))
          throw new Error('Google sign-in required in the dedicated profile. Nothing sent.');
        throw new Error('Composer unavailable. No sign-in prompt confirmed. Check network or Gemini UI. Nothing sent.');
      }
      await sleep(250);
    }
    if (selection.mode === 'task') {
      selection = {...selection, persistTask:!!persistTask, savedTask:true, finalLine:'Task complete.'};
      prompt = 'Only after all requested work and any subagents have finished, end your final answer with a separate line saying “Task complete.” Never put that line in a progress update.\n\n' + prompt;
      if (/\b(?:parallel reviews?|independent approaches|multiple angles)\b/i.test(prompt) && !/\bsubagents?\b/i.test(prompt)) {
        prompt = 'Use independent subagents for the requested angles and synthesize one answer.\n\n' + prompt;
      }
    }
    log('ready');
    await sleep(selection.savedTask ? 3500 : 500);
    signal.throwIfAborted();
    if (attachments) {
      const prepared = await page.evaluate(`(${chatTurn})('',100,${deadline},false,${JSON.stringify({...selection,prepareOnly:true})})`);
      if (!prepared?.ready) throw new Error(prepared?.error || 'Upload composer unavailable.');
      log('route prepared');
      await uploadAttachments(page, attachments, signal);
      log('upload confirmed');
    }
    const result = await page.evaluate(`(${chatTurn})(${JSON.stringify(prompt)},${maxOutputChars},${deadline},${rawCode},${JSON.stringify(selection)})`);
    if (selection.savedTask && result?.path) observed.pendingPath = result.path;
    if (persistTask && result?.path && result.timing?.mode === 'task') {
      persistTask({path:result.path,hash:fingerprint(prompt),model:result.timing.model,limit:maxOutputChars});
      return;
    }
    if (selection.savedTask && result?.path && result.text) {
      const status = await page.evaluate(`(${removeOwned})(${JSON.stringify(result.path)},${JSON.stringify(prompt)},true)`).catch(() => 'unconfirmed');
      observed.cleanup = status === 'submitted' ? 'delete-requested' : 'cleanup-unconfirmed';
      if (status === 'submitted') delete observed.pendingPath;
    }
    if (selection.savedTask && !result?.path && result?.text) observed.cleanup = 'cleanup-unconfirmed';
    if (!result?.text) throw new Error(result?.error || 'No Gemini response.');
    Object.assign(observed, result.timing);
    if (METRICS_ENABLED) console.error('turn_ms', JSON.stringify(result.timing));
    return truncate(result.text, maxOutputChars);
  } finally {
    signal.removeEventListener('abort', abort);
    page?.close();
    if (target) await Promise.race([edge.closeTab(target.id).catch(() => {}), sleep(1000)]);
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
scopedTool.inputSchema.properties.timeout_ms = timeoutOption;
const tools = root ? [scopedTool, TOOL] : [TOOL];
if (regular) {
  for (const tool of tools) {
    tool.inputSchema.properties.mode = { ...controls.mode, description:
      'Regular chat saved in history until cleanup. Task requires a visible Task control. Cleanup can fail.' };
  }
}
const background = process.env.GEMINI_ASYNC === '1' && !process.argv.includes('--once');
if (background) {
  TOOL.inputSchema.properties.background = { type: 'boolean', description: 'Task returns a durable ID after submission. Chat returns a connection-local ID after 90s or immediately if true. False keeps synchronous mode.' };
  tools.push({ name: 'gemini_job', description: 'Use wait once for saved Tasks. Returns the final answer when ready, subject to client timeout. Chat IDs require this connection and result. Cancel stops local collection.',
    inputSchema: { type: 'object', required: ['id', 'action'], additionalProperties: false, properties: {
      id: { type: 'string' }, action: { type: 'string', enum: ['status', 'result', 'wait', 'cancel'] },
    } } });
}
let inputClosed = false;
const jobs = new Map();
const saved = taskStore(root || 'prompt-only');
const profileKey = account => fingerprint(directoryFor(profileFor(account)));
const prefixURI = 'gemini-task://jobs/';
function taskCall(id,action,signal) {
  return taskAction(saved,id,action,profileKey,
    (record,save)=>withTaskPage(record.account,signal,(page,token)=>collectTask(page,token,record,save)),signal);
}
const monitor = taskMonitor(saved,(id,signal)=>taskCall(id,'status',AbortSignal.any([signal,verification.signal])),
  id=> {
    if (inputClosed) return;
    const payload = JSON.stringify({jsonrpc:'2.0',method:'notifications/resources/updated',params:{uri:prefixURI+id}});
    recordMetrics('response',payload);
    process.stdout.write(payload+'\n');
  });
function resourceRequest(message) {
  const {method,id}=message;
  if (method==='resources/list') return reply(id,{resources:[]});
  if (method==='resources/templates/list') return reply(id,{resourceTemplates:[
    {uriTemplate:prefixURI+'{id}',name:'Saved Gemini Task status',mimeType:'text/plain'}]});
  const uri=message.params?.uri;
  const job=typeof uri==='string' && uri.startsWith(prefixURI) && uri.slice(prefixURI.length);
  try {
    if (!job || !saved.load(job)) return fail(id,-32002,'Unknown Task resource.');
    if (method==='resources/read') return reply(id,{contents:[{uri,mimeType:'text/plain',text:monitor.status(job)}]});
    if (method==='resources/unsubscribe') { monitor.unsubscribe(job); return reply(id,{}); }
    if (method==='resources/subscribe') {
      reply(id,{});
      monitor.watch(job,true);
      return;
    }
    fail(id,-32601,'Unknown resource method.');
  } catch (error) { fail(id,-32002,'Task resource unavailable.'); }
}
async function recover(message,args) {
  const controller = new AbortController();
  if (active.has(message.id)) return fail(message.id,-32600,'Duplicate request.');
  active.set(message.id,controller);
  try {
    const signal = AbortSignal.any([controller.signal,verification.signal]);
    if (args.action==='wait') await monitor.wait(args.id,signal);
    // Legacy result calls share the monitor, avoiding a second collector at the due time.
    if (monitor.watching(args.id)) {
      if (args.action==='status') return reply(message.id,note('running'));
      if (args.action==='result') {
        const timeout=AbortSignal.timeout(85000);
        try { await monitor.wait(args.id,AbortSignal.any([signal,timeout])); }
        catch (error) {
          if (timeout.aborted && !signal.aborted) return reply(message.id,note('running'));
          throw error;
        }
      }
    }
    const result = await taskCall(args.id,args.action==='wait'?'result':args.action,signal);
    if (result) monitor.refresh(args.id);
    if (!result) return fail(message.id,-32602,'Unknown or expired job.');
    reply(message.id,{...note(result.text),...(result.isError && {isError:true})});
  } catch (error) {
    reply(message.id,{isError:true,...note(verification.signal.reason?.message || error.message)});
  } finally { active.delete(message.id); }
}
const active = new Map();
const note = text => ({ content: [{ type: 'text', text }] });
async function handle(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return;
  if (message.method === 'notifications/cancelled') {
    active.get(message.params?.requestId)?.abort(new Error('Cancelled.'));
  }
  if (message.id == null) return;
  if (message.method === 'ping') return reply(message.id, {});
  if (message.method === 'initialize') {
    return reply(message.id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {}, ...(background && {resources:{subscribe:true}}) },
      ...(root && { instructions: 'Answer short questions and make small edits locally unless delegation is explicit. Prefer gemini_workspace for substantial bounded coding tasks. For long-document review, use gemini_run folder and attachments with approved staged ZIP/PDF/text files. Keep prompts short, never paste oversized files or route uploads through the editing tool. Use auto routing unless a strategy is clear. Request Task only with permission. For saved Tasks use gemini_job wait once, or subscribe to gemini-task://jobs/{id} and fetch result after notification. Keep unsupported edits local.' +
        (staging ? ' Stage approved copies in a fresh subfolder of ' + staging + '. Review before copying edits back.' : '') }),
      serverInfo: { name: 'gemini-edge-mcp', version: '0.1.0' },
    });
  }
  if (background && message.method.startsWith('resources/')) return resourceRequest(message);
  if (message.method === 'tools/list') return reply(message.id, { tools });
  if (message.method !== 'tools/call') return fail(message.id, -32601, `Unsupported method: ${message.method}`);
  const name = message.params?.name;
  if (!tools.some(tool => tool.name === name)) return fail(message.id, -32602, 'Tool unavailable.');
  const args = message.params?.arguments || {};
  if (name === 'gemini_job') {
    const job = jobs.get(args.id);
    if (!['status','result','wait','cancel'].includes(args.action)) return fail(message.id,-32602,'Invalid action.');
    if (!job) return recover(message,args);
    if (args.action === 'wait') return fail(message.id,-32602,'Use result for Chat jobs.');
    if (args.action === 'result') {
      if (job.waiters.size >= 4) return fail(message.id, -32000, 'Too many pending result requests.');
      if (!job.result) await new Promise(resolve => {
        const done = () => { clearTimeout(timer); job.waiters.delete(done); resolve(); };
        const timer = setTimeout(done, 90000);
        job.waiters.add(done);
      });
      return reply(message.id, job.result || note('running'));
    }
    if (args.action === 'cancel' && !job.result) job.controller.abort(new Error('Local wait cancelled.'));
    if (!['status','result','cancel'].includes(args.action)) return fail(message.id, -32602, 'Invalid action.');
    return reply(message.id, note(job.result ? (job.result.isError ? 'failed' : 'complete') :
      job.controller.signal.aborted ? 'cancelling' : 'running'));
  }
  if (active.has(message.id) || active.size >= maxTurns) return fail(message.id, -32000, 'Gemini concurrency limit reached. Nothing sent.');
  if (args.background !== undefined && (!background || name !== TOOL.name || typeof args.background !== 'boolean')) {
    return fail(message.id, -32602, 'Background requires gemini_run and GEMINI_ASYNC=1.');
  }
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  if (!prompt || prompt.length > 20000) return fail(message.id, -32602, 'Expected a prompt of 1 to 20000 characters. For long documents, stage approved files and use gemini_run folder and attachments.');
  const timeoutMs = args.timeout_ms;
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS))
    return fail(message.id, -32602, 'Invalid timeout_ms. Omit it for automatic timing.');
  const controller = new AbortController();
  let key = message.id;
  active.set(key, controller);
  let pending, handoff;
  const detach = () => {
    pending.detached = true;
    active.delete(key);
    key = Symbol();
    active.set(key, controller);
    reply(message.id, note(pending.id));
  };
  const finish = result => {
    if (!pending?.detached) {
      clearTimeout(handoff);
      if (pending) jobs.delete(pending.id);
      return reply(message.id, result);
    }
    pending.result = result;
    for (const done of pending.waiters) done();
    const id = pending.id;
    setTimeout(() => jobs.delete(id), 600000).unref();
  };
  const deadline = timeoutMs === undefined ? Number.MAX_SAFE_INTEGER : Date.now() + timeoutMs;
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => controller.abort(new Error('Gemini deadline exceeded.')), timeoutMs);
  const observed = {};
  let taskId;
  let attachments;
  try {
    const selection = route(args);
    if (args.attachments !== undefined) {
      if (name !== TOOL.name) throw new Error('Attachments are available on gemini_run only.');
      attachments = stageAttachments(root, args.folder, args.attachments, !!staging);
    }
    const durable = background && name === TOOL.name && args.background !== false && selection.mode === 'task';
    taskId = durable ? crypto.randomUUID() : undefined;
    if (!durable && background && name === TOOL.name && args.background !== false) {
      if (jobs.size >= 32) throw new Error('Job retention limit reached. Wait for results to expire.');
      pending = { id: crypto.randomUUID(), controller, waiters: new Set() };
      jobs.set(pending.id, pending);
      if (args.background) detach();
      else handoff = setTimeout(() => {
        if (!inputClosed && !controller.signal.aborted) detach();
      }, 90_000);
    }
    const generate = (input, maxOutputChars, rawCode = false) => runGemini({
      prompt: input,
      timeoutMs, deadline, attachments,
      persistTask: durable ? data => {
        const now = Date.now();
        saved.save(taskId,{...data,account:selection.account,profile:profileKey(selection.account),
          trace:args.trace===true,state:'running',updated:now,deadline,delay:60000,next:now+60000});
        observed.persisted = true;
        if (!inputClosed) monitor.watch(taskId);
      } : undefined,
      maxOutputChars, rawCode, selection, observed,
      signal: controller.signal,
    });
    if (staging && name === workspaceTool.name && args.folder === '.') {
      throw new Error('Select a dedicated task subfolder under the staging root.');
    }
    const text = name === workspaceTool.name
      ? await workspace(root, args, request => generate(request, 20001, true), controller.signal)
      : await generate(prompt, clampNumber(args.max_output_chars, DEFAULT_MAX_OUTPUT_CHARS, 100, MAX_OUTPUT_CHARS));
    if (observed.persisted) return finish(note(taskId));
    controller.signal.throwIfAborted();
    const prefix = args.trace === true ? `[ui ${observed.model} ${observed.effort ?? 'unset'} ${observed.mode} ${observed.cleanup ?? 'temporary'}]\n` : '';
    finish(note(prefix + text + (observed.pendingPath ? '\nCleanup unconfirmed for '+observed.pendingPath : observed.cleanup === 'cleanup-unconfirmed' ? '\nTask cleanup unconfirmed.' : '')));
  } catch (error) {
    if (observed.persisted) return finish(note(taskId));
    const text = controller.signal.reason?.message ?? (error instanceof Error ? error.message : String(error));
    const warning = observed.pendingPath && !text.includes(observed.pendingPath)
      ? ' Cleanup unconfirmed for ' + observed.pendingPath : '';
    finish({ isError: true, ...note(text + warning) });
  } finally {
    clearTimeout(timer);
    attachments?.cleanup();
    active.delete(key);
  }
}

// The local benchmark recovery utility can inspect a fresh, isolated tab only.
export async function withAuditPage(work) {
  return withTaskPage('primary',verification.signal,work);
}
async function withTaskPage(account,parent,work) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(60000)]);
  return withBrowser(profileFor(account), signal, async edge => {
    const target = await openChat(edge.endpoint, signal);
    const page = new CdpPage(target.webSocketDebuggerUrl);
    const abort = () => page.close();
    signal.addEventListener('abort',abort,{once:true});
    try {
      await page.command('Page.enable');
      await page.command('Page.addScriptToEvaluateOnNewDocument', { source: `(${hideGeminiSidebar})()` });
      return await work(page, signal);
    } finally {
      signal.removeEventListener('abort',abort);
      page.close();
      await Promise.race([edge.closeTab(target.id).catch(()=>{}),sleep(1000)]);
    }
  });
}

if (!import.meta.main) {
  // Imported by the benchmark utility. Leave stdin untouched.
} else if (process.argv.includes('--help')) {
  console.error('Default: MCP stdio. --staging-root <absolute-folder>: fallback workspace. --once: read one UTF-8 prompt from stdin. --config [absolute-task-folder] or --claude-config [absolute-staging-root]: print MCP client JSON.');
} else if (process.argv[2] === '--claude-config') {
  const args = [fileURLToPath(import.meta.url)];
  if (process.argv[3]) args.push('--staging-root', workspaceRoot(process.argv[3]));
  const env = { GEMINI_ASYNC: '1', GEMINI_MAX_TABS: '1', GEMINI_WORKSPACE_ROOT: '' };
  console.log(JSON.stringify({ mcpServers: { gemini_edge: { type: 'stdio', command: process.execPath, args, env } } }, null, 2));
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
  input.on('close', () => {
    inputClosed = true;
    monitor.close();
    for (const job of jobs.values()) if (job.detached && !job.result) job.controller.abort(new Error('Disconnected.'));
  });
  input.on('line', line => {
    if (!line.trim()) return;
    recordMetrics('request', line);
    let message;
    try { message = JSON.parse(line); } catch { return fail(null, -32700, 'Parse error'); }
    void handle(message);
  });
  process.on('exit', printMetrics);
}
