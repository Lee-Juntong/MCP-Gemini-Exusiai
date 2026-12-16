// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

// Run: pnpm dlx tsx --test pages/content/src/core/metaTools.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildUnknownToolError,
  compactInputSchema,
  executeMetaTool,
  GET_TOOL_SCHEMA,
  isNativeHostSearchToolName,
  resolveMetaToolName,
  TOOL_LOOKUP,
} from './metaTools';

const sampleTools = [
  {
    name: 'webcodex.run_shell',
    description: 'Run shell grammar or a short related command chain. ' + 'x'.repeat(240),
    input_schema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Configured project id.' },
        command: { type: 'string', description: 'Shell command. ' + 'y'.repeat(200) },
        _wc: {
          type: 'object',
          properties: { ack: { type: 'array' }, reply: { type: 'object' } },
        },
      },
      required: ['project', 'command', '_wc'],
    },
  },
  {
    name: 'webcodex.find_definition',
    description: 'Locate symbol definitions in a project.',
    input_schema: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] },
  },
];

test('compactInputSchema strips internal _wc keys and clamps long descriptions', () => {
  const compacted = compactInputSchema(sampleTools[0].input_schema) as any;
  assert.equal('_wc' in compacted.properties, false);
  assert.deepEqual(compacted.required, ['project', 'command']);
  assert.ok(compacted.properties.command.description.length <= 140);
});

test('executeMetaTool get_tool_schema returns single-line JSON without _wc', () => {
  const res = executeMetaTool(GET_TOOL_SCHEMA, { names: ['webcodex.run_shell'] }, sampleTools);
  const text = res.content[0].text;
  assert.ok(!text.includes('\n  '));
  assert.ok(!text.includes('"_wc"'));
  const parsed = JSON.parse(text);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'webcodex.run_shell');
  assert.ok(parsed[0].description.length <= 180);
});

test('executeMetaTool tool_lookup supports empty query and multi-token search', () => {
  const all = executeMetaTool(TOOL_LOOKUP, { query: '' }, sampleTools).content[0].text;
  assert.ok(all.includes('webcodex.run_shell'));
  assert.ok(all.includes('webcodex.find_definition'));

  const hit = executeMetaTool(TOOL_LOOKUP, { query: 'symbol definitions' }, sampleTools).content[0].text;
  assert.ok(hit.includes('webcodex.find_definition'));
  assert.ok(!hit.includes('webcodex.run_shell'));
});

test('executeMetaTool handles wildcard lookup and unknown schema names', () => {
  const star = executeMetaTool(TOOL_LOOKUP, { query: '*' }, sampleTools).content[0].text;
  assert.ok(star.includes('webcodex.run_shell'));
  assert.ok(star.includes('webcodex.find_definition'));

  const missing = executeMetaTool(GET_TOOL_SCHEMA, { names: ['webcodex.does_not_exist'] }, sampleTools).content[0].text;
  assert.ok(missing.toLowerCase().includes('no matching') || missing.toLowerCase().includes('unknown'));
});

test('buildUnknownToolError intercepts hallucinated WebCodex edit tools with self-healing guidance', () => {
  const wcTools = [
    { name: 'webcodex.list_projects', description: 'List projects.' },
    { name: 'webcodex.search_project_texts', description: 'Search text.' },
    { name: 'webcodex.read_files', description: 'Read files.' },
    { name: 'webcodex.run_shell', description: 'Run shell.' },
    { name: 'webcodex.edit_project_files', description: 'Edit files.' },
    { name: 'other.ping', description: 'Ping another server.' },
  ];
  const enabled = new Set(wcTools.filter(t => t.name !== 'webcodex.edit_project_files').map(t => t.name));

  const err = buildUnknownToolError('webcodex.edit_file', wcTools, enabled, false);
  assert.ok(err, 'expected local unknown-tool error');
  assert.ok(err.includes('Unknown tool "webcodex.edit_file"'));
  assert.ok(err.includes('Do NOT stop or ask the user to refresh tools/list'));
  assert.ok(err.includes('For file edits, use "webcodex.run_shell"'));
  assert.ok(!err.includes('webcodex.edit_project_files'), 'disabled tools should not be suggested');
  assert.ok(!err.includes('other.ping'), 'same-namespace tools should be prioritized');
  assert.ok(err.includes('webcodex.list_projects'));
});

test('buildUnknownToolError ignores known, disabled-but-known, browser_*, meta-tools, and empty catalogs', () => {
  const tools = [
    { name: 'webcodex.run_shell', description: 'Run shell.' },
    { name: 'webcodex.edit_project_files', description: 'Edit files.' },
  ];
  const enabled = new Set(['webcodex.run_shell']);

  assert.equal(buildUnknownToolError('webcodex.run_shell', tools, enabled, false), null);
  assert.equal(buildUnknownToolError('webcodex.edit_project_files', tools, enabled, false), null);
  assert.equal(buildUnknownToolError('browser_click', tools, enabled, false), null);
  assert.equal(buildUnknownToolError(GET_TOOL_SCHEMA, tools, enabled, false), null);
  assert.equal(buildUnknownToolError(TOOL_LOOKUP, tools, enabled, false), null);
  assert.equal(buildUnknownToolError('webcodex.edit_file', [], enabled, false), null);
});

test('resolveMetaToolName normalizes mistakenly prefixed meta-tools without hijacking advertised tools', () => {
  assert.equal(resolveMetaToolName(GET_TOOL_SCHEMA, sampleTools), GET_TOOL_SCHEMA);
  assert.equal(resolveMetaToolName(TOOL_LOOKUP, sampleTools), TOOL_LOOKUP);
  assert.equal(resolveMetaToolName('webcodex.get_tool_schema', sampleTools), GET_TOOL_SCHEMA);
  assert.equal(resolveMetaToolName('mcp__webcodex__get_tool_schema', sampleTools), GET_TOOL_SCHEMA);
  assert.equal(resolveMetaToolName('webcodex.tool_lookup', sampleTools), TOOL_LOOKUP);
  assert.equal(resolveMetaToolName('mcp__webcodex__tool_lookup', sampleTools), TOOL_LOOKUP);
  assert.equal(resolveMetaToolName('.get_tool_schema', sampleTools), null);
  assert.equal(resolveMetaToolName('webcodex.run_shell', sampleTools), null);

  // If a server genuinely advertises a tool with that exact name, do not hijack it.
  const withRealPrefixed = [...sampleTools, { name: 'srv.get_tool_schema', description: 'Server tool.' }];
  assert.equal(resolveMetaToolName('srv.get_tool_schema', withRealPrefixed), null);

  // Prefixed meta-tools must not fail buildUnknownToolError either.
  assert.equal(buildUnknownToolError('webcodex.get_tool_schema', sampleTools, new Set(['webcodex.run_shell']), false), null);
  assert.equal(buildUnknownToolError('webcodex.tool_lookup', sampleTools, new Set(['webcodex.run_shell']), false), null);
});

test('buildUnknownToolError truncates long tool lists cleanly with tool_lookup hint', () => {
  const manyTools = Array.from({ length: 15 }, (_, i) => ({ name: `srv.tool_${i + 1}`, description: 'Tool' }));
  const err = buildUnknownToolError('srv.missing', manyTools, new Set(manyTools.map(t => t.name)), false);
  assert.ok(err);
  assert.ok(err.includes('(+3 more via tool_lookup)'));
  assert.ok(err.includes('srv.tool_1'));
  assert.ok(!err.includes('srv.tool_15'));
});

test('buildUnknownToolError detects host-native search tools and never leaks disabled tools', () => {
  const tools = [
    { name: 'webcodex.run_shell', description: 'Run shell.' },
    { name: 'webcodex.edit_project_files', description: 'Edit files.' },
    { name: 'other.secret_disabled', description: 'Secret.' },
  ];
  const enabled = new Set(['webcodex.run_shell']);

  assert.equal(isNativeHostSearchToolName('google:search'), true);
  assert.equal(isNativeHostSearchToolName('web.web_search'), true);
  assert.equal(isNativeHostSearchToolName('webcodex.search_project_texts'), false);
  assert.equal(isNativeHostSearchToolName('webcodex.fake_gem_2'), false);

  const nativeErr = buildUnknownToolError('google:search', tools, enabled, false);
  assert.ok(nativeErr);
  assert.ok(nativeErr.includes('Unknown MCP tool "google:search"'), `expected native branch header: ${nativeErr}`);
  assert.ok(nativeErr.includes('not an MCP tool'), `expected not-an-MCP-tool wording: ${nativeErr}`);
  assert.ok(nativeErr.includes('Do NOT wrap or retry'), `expected no-retry wording: ${nativeErr}`);
  assert.ok(nativeErr.includes('webcodex.run_shell'));
  assert.ok(!nativeErr.includes('webcodex.edit_project_files'));
  assert.ok(!nativeErr.includes('other.secret_disabled'));

  const editFileErr = buildUnknownToolError('webcodex.editfile', tools, enabled, false);
  assert.ok(editFileErr && editFileErr.includes('For file edits, use "webcodex.run_shell"'), `expected editfile suffix hint: ${editFileErr}`);
  const applyPatchErr = buildUnknownToolError('webcodex.applypatch', tools, enabled, false);
  assert.ok(applyPatchErr && applyPatchErr.includes('For file edits, use "webcodex.run_shell"'), `expected applypatch suffix hint: ${applyPatchErr}`);

  const noEnabledErr = buildUnknownToolError('unknown.foo', tools, new Set(), false);
  assert.equal(noEnabledErr, null, 'all tools disabled should not leak disabled names');

  const crossNsErr = buildUnknownToolError('other.missing', tools, enabled, false);
  assert.ok(crossNsErr);
  assert.ok(crossNsErr.includes('webcodex.run_shell'));
  assert.ok(!crossNsErr.includes('other.secret_disabled'));
});
