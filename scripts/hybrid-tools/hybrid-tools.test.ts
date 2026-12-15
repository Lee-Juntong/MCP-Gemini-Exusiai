// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Hybrid MCP integration (local, repeatable).
 *
 * A real loopback SSE MCP server (real SDK protocol, separate process-independent HTTP server)
 * exposes 16 filesystem tools, commands.run_process and 17 WebCodex tools. The advertised
 * tools/list is consumed by the production instruction pipeline and the production
 * tool_lookup/get_tool_schema meta-tools with real tool enablement. A model reply is parsed by
 * the production JSON parser, then a core and a deferred tool are executed over the real
 * protocol. Server-side counters prove one execution per call, correct arguments, randomized
 * result markers and zero executions for disabled tools.
 *
 * Not covered here: MV3 service-worker wiring and live chat-page renderer/auto-send. The existing
 * linux-extension suite keeps that real-extension entry point; DOM suites cover the renderer and
 * automation paths with a mocked MCP backend.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { startTestMcpServer, HYBRID_TOOL_NAMES } from '../linux-extension-test/mcp-sse-server.mjs';
import { generateInstructionsForPreferences } from '../../pages/content/src/components/sidebar/Instructions/instructionPipeline';
import {
  GET_TOOL_SCHEMA,
  TOOL_LOOKUP,
  runMetaTool,
} from '../../pages/content/src/core/metaTools';
import { useToolStore } from '../../pages/content/src/stores/tool.store';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../..');
const chromeRequire = createRequire(path.join(repoRoot, 'chrome-extension/package.json'));
const { Client } = chromeRequire('@modelcontextprotocol/sdk/client/index.js');
const { SSEClientTransport } = chromeRequire('@modelcontextprotocol/sdk/client/sse.js');

const DISABLED_TOOLS = ['webcodex.git_log', 'filesystem.set_permissions'];

const EXPECTED_CORE_WEBCODEX = [
  'webcodex.list_projects',
  'webcodex.work_on_project',
  'webcodex.search_project_texts',
  'webcodex.read_files',
  'webcodex.run_shell',
];

const EXPECTED_DEFERRED_WEBCODEX = [
  'webcodex.read_file',
  'webcodex.write_file',
  'webcodex.edit_file',
  'webcodex.apply_patch',
  'webcodex.delete_file',
  'webcodex.move_file',
  'webcodex.list_files',
  'webcodex.search_files',
  'webcodex.run_script',
  'webcodex.git_status',
  'webcodex.git_diff',
];

interface ParsedCall {
  name: string;
  callId: number;
  args: Record<string, unknown>;
}

function parseModelReply(
  reply: string,
  expectedNames: string[],
  parser: {
    extractJSONObjects: (content: string) => string[];
    extractJSONParameters: (content: string) => Record<string, unknown>;
  },
): ParsedCall[] {
  const objects = parser.extractJSONObjects(reply).map(raw => JSON.parse(raw));
  const calls: ParsedCall[] = [];

  for (let index = 0; index < objects.length; index++) {
    const start = objects[index];
    if (start?.type !== 'function_call_start') continue;
    let end = index + 1;
    while (end < objects.length && objects[end]?.type !== 'function_call_end') end++;
    assert.ok(end < objects.length, `missing function_call_end for ${start.name}`);
    assert.equal(objects[end].call_id, start.call_id, 'call_id stays aligned');

    const parameterLines = objects
      .slice(index + 1, end)
      .filter((entry: { type?: string }) => entry.type === 'parameter')
      .map((entry: unknown) => JSON.stringify(entry))
      .join('\n');
    const args = parser.extractJSONParameters(parameterLines);
    calls.push({ name: String(start.name), callId: Number(start.call_id), args });
    index = end;
  }

  assert.deepEqual(
    calls.map(call => call.name),
    expectedNames,
    'production parser yields the expected core and deferred calls',
  );
  return calls;
}

test('hybrid inventory drives production instructions, meta-tools and real MCP execution', async () => {
  (globalThis as { window?: unknown }).window = {
    location: { href: 'https://aistudio.google.com/prompts/new_chat' },
  };
  const parser = await import('../../pages/content/src/render_prescript/src/parser/jsonFunctionParser');
  const server = await startTestMcpServer({ hybrid: true, quiet: true });
  const client = new Client({ name: 'hybrid-integration-client', version: '1.0.0' });
  const transport = new SSEClientTransport(new URL(server.uri));

  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 34, '16 filesystem + commands.run_process + 17 WebCodex tools');
    assert.deepEqual(
      tools.map(tool => tool.name),
      HYBRID_TOOL_NAMES,
      'server exposes the fixed hybrid inventory',
    );

    const metaTools = tools.map(tool => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));
    const instructionTools = tools.map(tool => ({
      name: tool.name,
      description: tool.description || '',
      schema: JSON.stringify(tool.inputSchema),
    }));
    const enabledNames = new Set(
      instructionTools.map(tool => tool.name).filter(name => !DISABLED_TOOLS.includes(name)),
    );
    useToolStore.setState({
      availableTools: metaTools as never,
      enabledTools: enabledNames,
      isLoadingEnablement: false,
    });

    const enabledTools = instructionTools.filter(tool => enabledNames.has(tool.name));
    assert.equal(enabledTools.length, 32, 'two tools are disabled');

    // Production instruction path consumes the real tools/list output.
    const prompt = generateInstructionsForPreferences({ promptMode: 'compact' }, enabledTools);
    for (const name of EXPECTED_CORE_WEBCODEX) {
      assert.ok(prompt.includes(`- ${name}`), `${name} is listed as a core tool`);
    }
    const deferredSection = prompt.split(/\r?\n/).find(line => line.startsWith('- More webcodex.*'));
    assert.ok(deferredSection, 'deferred WebCodex group is rendered');
    for (const name of EXPECTED_DEFERRED_WEBCODEX) {
      assert.ok(deferredSection!.includes(name.slice('webcodex.'.length)), `${name} appears in the deferred index`);
    }
    for (const name of DISABLED_TOOLS) {
      assert.ok(!prompt.includes(name), `${name} is absent from the generated prompt`);
    }

    const indexSection = prompt.split('TOOL INDEX (core + on-demand)')[1].split('DISCOVERY')[0];
    const coreLines = indexSection
      .split(/\r?\n/)
      .filter(line => line.startsWith('- ') && !line.startsWith('- More '));
    assert.equal(coreLines.length, 21, '21 enabled core tools (5 WebCodex + 16 ordinary)');
    const deferredLine = indexSection.match(/More webcodex\.\* \((\d+)\)/);
    assert.ok(deferredLine, 'deferred WebCodex group is rendered');
    assert.equal(deferredLine![1], '11', '11 enabled deferred WebCodex tools');

    // Production meta-tools use the same enabled catalog.
    const lookup = runMetaTool(TOOL_LOOKUP, { query: 'git_diff' });
    assert.ok(String(lookup.content[0].text).includes('webcodex.git_diff'), 'lookup finds the deferred tool');
    const disabledLookup = runMetaTool(TOOL_LOOKUP, { query: 'git_log' });
    assert.match(String(disabledLookup.content[0].text), /No tools match/, 'disabled tool is not discoverable');
    const schemaResult = runMetaTool(GET_TOOL_SCHEMA, { names: ['webcodex.git_diff'] });
    const schemaText = String(schemaResult.content[0].text);
    const schema = JSON.parse(schemaText.slice(0, schemaText.lastIndexOf(']') + 1));
    assert.ok(Array.isArray(schema) && schema[0], `schema payload: ${schemaText}`);
    assert.equal(schema[0].name, 'webcodex.git_diff');
    assert.deepEqual(schema[0].input_schema.required, ['project_id']);

    // A model reply in the production jsonl format is parsed by the production parser.
    const reply = [
      '```jsonl',
      '{"type":"function_call_start","name":"filesystem.read_file","call_id":1}',
      '{"type":"parameter","key":"path","value":"/tmp/readme.txt"}',
      '{"type":"function_call_end","call_id":1}',
      '{"type":"function_call_start","name":"webcodex.git_diff","call_id":2}',
      '{"type":"parameter","key":"project_id","value":"proj-42"}',
      '{"type":"function_call_end","call_id":2}',
      '```',
    ].join('\n');
    const calls = parseModelReply(reply, ['filesystem.read_file', 'webcodex.git_diff'], parser);
    assert.deepEqual(calls[0].args, { path: '/tmp/readme.txt' });
    assert.deepEqual(calls[1].args, { project_id: 'proj-42' });

    // Execute exactly those parsed calls over the real protocol.
    const coreResult = await client.callTool({ name: calls[0].name, arguments: calls[0].args });
    const deferredResult = await client.callTool({ name: calls[1].name, arguments: calls[1].args });

    const corePayload = JSON.parse(String(coreResult.content[0].text));
    const deferredPayload = JSON.parse(String(deferredResult.content[0].text));
    assert.equal(corePayload.tool, 'filesystem.read_file');
    assert.deepEqual(corePayload.args, { path: '/tmp/readme.txt' });
    assert.equal(deferredPayload.tool, 'webcodex.git_diff');
    assert.deepEqual(deferredPayload.args, { project_id: 'proj-42' });
    assert.match(corePayload.marker, /^HYBRID_MARKER_[0-9a-f]{16}$/);
    assert.match(deferredPayload.marker, /^HYBRID_MARKER_[0-9a-f]{16}$/);
    assert.notEqual(corePayload.marker, deferredPayload.marker, 'each call gets a fresh randomized marker');
    assert.equal(coreResult.content.length, 1, 'one core result payload');
    assert.equal(deferredResult.content.length, 1, 'one deferred result payload');

    // A missing required parameter is rejected by the real server and never counted as a business call.
    await assert.rejects(
      () => client.callTool({ name: 'webcodex.git_diff', arguments: {} }),
      /Missing required argument: project_id/,
    );

    const stats = server.getStats();
    assert.equal(stats.handshakes, 1);
    assert.equal(stats.toolListRequests, 1);
    assert.equal(stats.toolCounts['filesystem.read_file'], 1, 'core tool executed once');
    assert.equal(stats.toolCounts['webcodex.git_diff'], 1, 'deferred tool executed once');
    for (const name of DISABLED_TOOLS) {
      assert.equal(stats.toolCounts[name], 0, `${name} never executed`);
    }
    assert.equal(stats.totalBusinessToolCalls, 2, 'exactly two business calls, no duplicate delivery');
    assert.equal(stats.toolCalls.filter(call => call.ok).length, 2, 'two successful calls only');
    assert.equal(stats.toolCalls.filter(call => !call.ok).length, 1, 'the missing-argument attempt is recorded as failed');
    assert.deepEqual(
      stats.toolCalls.filter(call => call.ok).map(call => call.tool).sort(),
      ['filesystem.read_file', 'webcodex.git_diff'],
    );

    const statsRes = await fetch(server.statsUrl);
    assert.equal(statsRes.status, 200);
    const statsJson = await statsRes.json();
    assert.equal(statsJson.toolCounts['webcodex.git_diff'], 1);
    assert.equal(statsJson.toolCounts['webcodex.git_log'], 0);
    assert.equal(statsJson.totalBusinessToolCalls, 2);
  } finally {
    await transport.close().catch(() => {});
    await client.close().catch(() => {});
    await server.close();
  }
});
