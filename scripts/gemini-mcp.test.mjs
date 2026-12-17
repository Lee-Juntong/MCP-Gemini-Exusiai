import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { edgeEnvironment, acquireProfile } from './start-gemini-edge.mjs';
import { browserPool } from './gemini-pool.mjs';
import { removeOwned } from './gemini-regular.mjs';

test('regular cleanup refuses mismatched URLs, markers, extra turns and changes during confirmation', async t => {
  let users = [{textContent:'owned'}], clicked = 0;
  const menu = {ariaLabel:'Open menu for conversation actions.', closest:()=>null, getClientRects:()=>[1], click(){clicked++}};
  const doc = {
    querySelectorAll: q => q==='user-query' ? users : [menu],
    querySelector: q => q==='user-query' ? users[0] : null,
  };
  for (const [key,value] of Object.entries({document:doc,location:{origin:'https://gemini.google.com',pathname:'/app/abc'}})) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  assert.equal(await removeOwned('/app/abc','other'),'guard');
  assert.equal(await removeOwned('/app/def','owned'),'guard');
  users.push({});
  assert.equal(await removeOwned('/app/abc','owned'),'guard');
  assert.equal(clicked,0);
  users.pop();
  menu.innerText='Delete';
  t.mock.method(globalThis,'setTimeout',fn=>{ users.push({}); fn(); });
  assert.equal(await removeOwned('/app/abc','owned'),'action');
  assert.equal(clicked,1);
});
import { randomUUID } from 'node:crypto';
import { taskStore } from './gemini-tasks.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

test('15 turns can share one tab slot, cancelling a queued turn preserves order', async () => {
  const pool = browserPool(async () => () => {}, async () => ({ stop() {} }), 1);
  const gate = Promise.withResolvers();
  const start = Promise.withResolvers();
  const order = [];
  const controllers = Array.from({length:15}, () => new AbortController());
  const turns = controllers.map((c,i) => pool('profile',c.signal,async () => {
    order.push(i);
    start.resolve();
    await gate.promise;
    return i;
  }));
  await start.promise;
  assert.deepEqual(order,[0]);
  controllers[2].abort();
  await assert.rejects(turns[2], /abort/i);
  gate.resolve();
  const expected = controllers.map((_,i) => i).filter(i => i !== 2);
  assert.deepEqual(await Promise.all(turns.filter((_,i) => i !== 2)), expected);
  assert.deepEqual(order,expected);
});

test('overlapping tabs share launch, cancel independently and release after the last tab', async () => {
  const a = new AbortController(), b = new AbortController();
  let launches = 0, releases = 0, stops = 0;
  const ready = Promise.withResolvers();
  const pool = browserPool(async () => () => releases++, async () => {
    launches++;
    await ready.promise;
    return { stop: () => stops++ };
  });
  const first = pool('one', a.signal, () => assert.fail());
  const second = pool('one', b.signal, () => 'ok');
  a.abort();
  await assert.rejects(first, /abort/i);
  assert.equal(stops, 0);
  ready.resolve();
  assert.equal(await second, 'ok');
  assert.deepEqual([launches, stops, releases], [1, 1, 1]);
  await Promise.all(['one','two'].map(p => pool(p, b.signal, () => 'ok')));
  assert.deepEqual([launches, stops, releases], [3, 3, 3]);
});

test('a second process cannot open a locked profile, then can acquire after release', async () => {
  const release = await acquireProfile('.', AbortSignal.timeout(3000));
  const code = "import { acquireProfile } from './scripts/start-gemini-edge.mjs'; (await acquireProfile('.', AbortSignal.timeout(2000), 0))()";
  const attempt = () => spawnSync(process.execPath, ['--input-type=module','-e',code], { encoding:'utf8', timeout: 4000 });
  try { assert.match(attempt().stderr, /profile busy/); } finally { release(); }
  assert.equal(attempt().status, 0);
});

test('Edge drops inherited Windows compatibility settings without changing host environment', () => {
  const env = { __COMPAT_LAYER: 'DetectorsAppHealth', __compat_layer: 'RunAsInvoker', PATH: '/bin', GEMINI_DEFAULT_ACCOUNT: 'primary' };
  assert.deepEqual(edgeEnvironment(env, 'win32'), { PATH: '/bin', GEMINI_DEFAULT_ACCOUNT: 'primary' });
  assert.equal(env.__COMPAT_LAYER, 'DetectorsAppHealth');
  assert.deepEqual(edgeEnvironment(env, 'linux'), env);
});

const server = fileURLToPath(new URL('./gemini-edge-mcp.mjs', import.meta.url));
const run = (args, input = '', root = '') => spawnSync(process.execPath, [server, ...args], { input, env: { ...process.env, GEMINI_WORKSPACE_ROOT: root }, encoding: 'utf8', timeout: 5000 });

test('Claude Code stdio entry launches and scopes edits to task folders', () => {
  for (const root of [[], [process.cwd()]]) {
    const entry = JSON.parse(run(['--claude-config', ...root]).stdout).mcpServers.gemini_edge;
    assert.equal(entry.type, 'stdio');
    assert.equal(entry.command, process.execPath);
    assert.equal(entry.args[0], server);
    const request = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n';
    assert.equal(entry.env.GEMINI_MAX_TABS, '1');
    const response = spawnSync(entry.command, entry.args, {input:request,env:{...process.env,...entry.env},encoding:'utf8',timeout:5000});
    const tools = JSON.parse(response.stdout).result.tools;
    assert.equal(tools.length, root.length + 2);
    assert.equal(tools.pop().name,'gemini_job');
    if (root.length) assert.equal(tools[0].inputSchema.properties.folder.not.const, '.');
    for (const tool of tools) assert.equal(tool.inputSchema.properties.trace.type, 'boolean');
  }
});

test('config generates a portable stdio entry', () => {
  const { command, args } = JSON.parse(run(['--config']).stdout).mcpServers.gemini_edge;
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [server]);
  const scoped = JSON.parse(run(['--config', process.cwd()]).stdout).mcpServers.gemini_edge;
  assert.equal(scoped.env.GEMINI_WORKSPACE_ROOT, process.cwd());
});

test('harness handshake, discovery and rejected prompt require no browser', () => {
  const messages = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: {name: 'gemini_run', arguments: {prompt:' '} } },
  ];
  const out = run([], messages.map(m => JSON.stringify({jsonrpc:'2.0', ...m})).join('\n') + '\n');
  assert.equal(out.status, 0);
  const [init, list, rejected] = out.stdout.trim().split('\n').map(JSON.parse);
  assert.ok(init.result.capabilities.tools);
  assert.equal(init.result.instructions, undefined);
  assert.deepEqual(list.result.tools.map(t => t.name), ['gemini_run']);
  assert.equal(rejected.error.code, -32602);
});

test('one-shot errors go to stderr only', () => {
  for (const input of [' ', 'x'.repeat(20001)]) {
    const result = run(['--once'], input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /prompt/i);
  }
});

test('workspace is opt-in for both discovery and calls', () => {
  const input = [
    { id: 1, method: 'tools/list' },
    { id: 2, method: 'tools/call', params: { name: 'gemini_workspace', arguments: { prompt: 'test' } } },
  ].map(m => JSON.stringify({jsonrpc:'2.0', ...m})).join('\n') + '\n';
  for (const root of ['', process.cwd()]) {
    const [list, call] = run([], input, root).stdout.trim().split('\n').map(JSON.parse);
    assert.deepEqual(list.result.tools.map(t => t.name), root ? ['gemini_workspace','gemini_run'] : ['gemini_run']);
    if (root) assert.equal(call.result.isError, true);
    else assert.equal(call.error.code, -32602);
  }
});

test('scoped clients get workspace-first routing and preview defaults', () => {
  const input = ['initialize', 'tools/list'].map((method, id) =>
    JSON.stringify({jsonrpc: '2.0', id, method})).join('\n') + '\n';
  for (const [args, root] of [[[], process.cwd()], [['--staging-root', process.cwd()], '']]) {
    const [init, list] = run(args, input, root).stdout.trim().split('\n').map(JSON.parse);
    assert.match(init.result.instructions, /Prefer gemini_workspace/);
    const [workspace, inline] = list.result.tools;
    for (const tool of [workspace, inline]) {
      assert.equal(tool.inputSchema.properties.strategy,undefined);
      assert.equal(tool.inputSchema.properties.effort,undefined);
      assert.deepEqual(tool.inputSchema.properties.mode.enum,['task']);
    }
    for (const tool of [inline, workspace]) {
      assert.equal(tool.inputSchema.properties.timeout_ms.default, undefined);
      assert.ok(tool.inputSchema.properties.timeout_ms.maximum >= 7200000);
    }
    assert.equal(workspace.name, 'gemini_workspace');
    assert.equal(workspace.inputSchema.properties.apply.default, false);
    assert.equal(workspace.inputSchema.properties.folder.not?.const, root ? undefined : '.');
    assert.match(inline.description, /Prefer gemini_workspace/);
    assert.match(init.result.instructions, /folder and attachments/);
    assert.match(inline.description, /Do not paste or truncate large documents/);
    assert.equal(inline.inputSchema.properties.attachments.maxItems, 10);
  }
});

test('attachment calls reject missing scope and traversal before opening Edge', () => {
  const call = args => JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'gemini_run',arguments:{prompt:'Review approved manuscript',...args}}}) + '\n';
  let result = JSON.parse(run([],call({folder:'.',attachments:['README.md']})).stdout);
  assert.match(result.result.content[0].text,/Configure a workspace or staging root/);
  for (const args of [{attachments:['README.md']}, {folder:'..',attachments:['README.md']},
    {folder:'.',attachments:['../README.md']}, {folder:'.',attachments:[]}]) {
    result = JSON.parse(run([],call(args),process.cwd()).stdout);
    assert.equal(result.result.isError,true);
  }
});

test('staging rejects root-level tasks and yields to a task-specific environment', () => {
  const input = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: 'gemini_workspace', arguments: {prompt: 'edit', folder: '.', files: []}}}) + '\n';
  const args = ['--staging-root', process.cwd()];
  const error = root => JSON.parse(run(args, input, root).stdout).result.content[0].text;
  assert.match(error(''), /dedicated task subfolder/);
  assert.match(error(process.cwd()), /source files/);
});

test('desktop configs isolate background waiting and recover a saved Task after restart', {timeout:5000}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'desktop-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const codex = run(['--codex-config',dir]).stdout;
  assert.match(codex,/tool_timeout_sec = 86400/);
  assert.match(codex,/GEMINI_DESKTOP = "1"/);
  const entry = JSON.parse(run(['--antigravity-config',dir]).stdout).mcpServers.gemini_edge;
  assert.deepEqual(entry.tools,{gemini_wait:{background:'always'}});
  assert.equal(entry.timeoutSeconds,86400);
  const child = spawn(entry.command,entry.args,{env:{...process.env,...entry.env,LOCALAPPDATA:dir}});
  t.after(()=>child.kill());
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let seq=0;
  async function send(method,params) {
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
    return JSON.parse((await lines.next()).value);
  }
  const list=(await send('tools/list')).result.tools;
  assert.ok(list.some(tool=>tool.name==='gemini_wait'));
  const call=(name,args)=>send('tools/call',{name,arguments:args});
  const id=randomUUID();
  assert.ok((await call('gemini_wait',{id,action:'cancel'})).error);
  assert.ok((await call('gemini_wait',{id})).result.isError);
  assert.ok((await call('gemini_run',{prompt:'test',mode:'chat'})).result.isError);
  const store=taskStore(entry.args[2],path.join(dir,'GeminiEdgeMCP','tasks-v1'));
  const record={path:'/app/abcd',updated:Date.now(),state:'complete',answer:'saved answer',cleanup:'delete-requested'};
  store.save(id,record);
  assert.equal((await call('gemini_wait',{id})).result.content[0].text,'saved answer');
  store.save(id,{...record,state:'cancelled',error:'cancelled'});
  assert.ok((await call('gemini_wait',{id})).result.isError);
  child.stdin.end();
});
