import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const server = fileURLToPath(new URL('./gemini-edge-mcp.mjs', import.meta.url));
const run = (args, input = '', root = '') => spawnSync(process.execPath, [server, ...args], { input, env: { ...process.env, GEMINI_WORKSPACE_ROOT: root }, encoding: 'utf8', timeout: 5000 });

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
    assert.deepEqual(list.result.tools.map(t => t.name), root ? ['gemini_run','gemini_workspace'] : ['gemini_run']);
    if (root) assert.equal(call.result.isError, true);
    else assert.equal(call.error.code, -32602);
  }
});
