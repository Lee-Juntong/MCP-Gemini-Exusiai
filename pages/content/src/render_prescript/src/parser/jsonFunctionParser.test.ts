// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

// Run: pnpm dlx tsx --test pages/content/src/render_prescript/src/parser/jsonFunctionParser.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

(globalThis as any).window ??= { location: { href: 'https://gemini.google.com/app' } };
(globalThis as any).chrome ??= undefined;

const loadParser = () => import('./jsonFunctionParser');

test('unescapePartialJsonString decodes standard JSON escapes while preserving non-JSON regex escapes', async () => {
  const { unescapePartialJsonString } = await loadParser();
  const raw = 'const lines = text.split(/\\\\r?\\\\n/);\\nconst re = /\\s+\\d+\\./;\\tconst q = "a\\"b\\\\c\\u003c";';
  const out = unescapePartialJsonString(raw);
  assert.equal(out, 'const lines = text.split(/\\r?\\n/);\nconst re = /\\s+\\d+\\./;\tconst q = "a"b\\c<";');
  assert.ok(out.includes('/\\r?\\n/'), 'literal \\r?\\n must not turn into backslash + newline');
  assert.ok(out.includes('/\\s+\\d+\\./'), 'regex escapes \\s, \\d, \\. must keep their backslashes');
});

test('extractJSONParameters preserves regex escapes when valid JSONL parses normally', async () => {
  const { extractJSONParameters } = await loadParser();
  const content = [
    '{"type": "function_call_start", "name": "webcodex.run_shell", "call_id": 1}',
    '{"type": "parameter", "key": "command", "value": "node -e \\"text.split(/\\\\r?\\\\n/)\\""}',
    '{"type": "function_call_end", "call_id": 1}',
  ].join('\n');
  const params = extractJSONParameters(content);
  assert.equal(params.command, 'node -e "text.split(/\\r?\\n/)"');
});

test('extractJSONParameters fallback preserves \\r?\\n and \\s+ when unescaped regex causes JSON.parse to fail', async () => {
  const { extractJSONParameters } = await loadParser();
  const content = [
    '{"type": "function_call_start", "name": "webcodex.run_shell", "call_id": 2}',
    '{"type": "parameter", "key": "command", "value": "const lines = s.split(/\\\\r?\\\\n/);\\nconst m = s.match(/\\s+\\d+/);"}',
    '{"type": "function_call_end", "call_id": 2}',
  ].join('\n');
  const params = extractJSONParameters(content);
  assert.ok(params.command.includes('/\\r?\\n/'), `expected literal /\\r?\\n/, got: ${params.command}`);
  assert.ok(params.command.includes('\nconst m = s.match(/\\s+\\d+/);'));
});

test('extractJSONParameters handles partial/streaming parameter values without closing quote', async () => {
  const { extractJSONParameters } = await loadParser();
  const content = [
    '{"type": "function_call_start", "name": "webcodex.run_shell", "call_id": 3}',
    '{"type": "parameter", "key": "command", "value": "node <<\'EOF\'\\nconst re = /\\\\r?\\\\n/;',
  ].join('\n');
  const params = extractJSONParameters(content);
  assert.equal(params.command, "node <<'EOF'\nconst re = /\\r?\\n/;");
});

const fakeBlock = (
  text: string,
  opts: {
    id?: string;
    attrs?: Record<string, string>;
    inFunctionBlock?: boolean;
    codeText?: string | null;
  } = {},
): HTMLElement => {
  const attrs = opts.attrs ?? {};
  return {
    id: opts.id ?? '',
    textContent: text,
    tagName: 'PRE',
    className: '',
    parentElement: null,
    closest: (selector: string) => (opts.inFunctionBlock && selector === '.function-block' ? ({} as Element) : null),
    hasAttribute: (name: string) => Object.prototype.hasOwnProperty.call(attrs, name),
    getAttribute: (name: string) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    querySelector: (selector: string) =>
      opts.codeText != null && selector.startsWith('code') ? ({ textContent: opts.codeText } as Element) : null,
  } as unknown as HTMLElement;
};

test('containsJSONFunctionCalls confirms standard MCP streaming JSONL and complete 3-line block', async () => {
  const { containsJSONFunctionCalls } = await loadParser();

  const partial = containsJSONFunctionCalls(
    fakeBlock('{"type": "function_call_start", "name": "webcodex.run_shell"'),
  );
  assert.equal(partial.detectionStatus, 'confirmed_mcp');
  assert.equal(partial.hasFunctionCalls, true);
  assert.equal(partial.isComplete, false);

  const complete = containsJSONFunctionCalls(
    fakeBlock(
      [
        '{"type": "function_call_start", "name": "webcodex.run_shell", "call_id": 1}',
        '{"type": "parameter", "key": "command", "value": "echo hi"}',
        '{"type": "function_call_end", "call_id": 1}',
      ].join('\n'),
    ),
  );
  assert.equal(complete.detectionStatus, 'confirmed_mcp');
  assert.equal(complete.hasFunctionCalls, true);
  assert.equal(complete.isComplete, true);
});

test('containsJSONFunctionCalls distinguishes pending prefixes, empty text, ordinary JSON, and tool_call drift', async () => {
  const { containsJSONFunctionCalls } = await loadParser();

  for (const empty of ['', '   \n\t  ']) {
    const info = containsJSONFunctionCalls(fakeBlock(empty));
    assert.equal(info.detectionStatus, 'pending', `expected pending for ${JSON.stringify(empty)}`);
    assert.equal(info.hasFunctionCalls, false);
  }

  for (const prefix of [
    '{',
    '{"',
    '{"type"',
    '{"type":',
    '{"type": "',
    '{"type": "function_ca',
    '{"type": "function_call_st',
  ]) {
    const info = containsJSONFunctionCalls(fakeBlock(prefix));
    assert.equal(info.detectionStatus, 'pending', `expected pending for ${JSON.stringify(prefix)}`);
    assert.equal(info.hasFunctionCalls, false);
  }

  for (const nonMcp of [
    '{"type": "event", "msg": "hi"',
    '{"type": "event"}',
    '{"type": "status", "ok":',
    '{"type": "tool_call", "id": "1", "tool": "webcodex.run_shell"',
    [
      '{"type": "tool_call", "id": "1", "tool": "webcodex.run_shell", "args": {"project": "~p1", "command": "echo 1"}}',
      '{"type": "tool_call", "id": "2", "tool": "webcodex.run_shell", "args": {"project": "~p1", "command": "echo 2"}}',
    ].join('\n'),
    'const x = 1;',
  ]) {
    const info = containsJSONFunctionCalls(fakeBlock(nonMcp));
    assert.equal(info.detectionStatus, 'not_mcp', `expected not_mcp for ${JSON.stringify(nonMcp)}`);
    assert.equal(info.hasFunctionCalls, false);
  }
});

test('containsFunctionCalls preserves 3-state detection across JSON and XML paths', async () => {
  const { containsFunctionCalls } = await import('./functionParser');

  assert.equal(containsFunctionCalls(fakeBlock('')).detectionStatus, 'pending');
  assert.equal(containsFunctionCalls(fakeBlock('{"type": "function_ca')).detectionStatus, 'pending');
  assert.equal(containsFunctionCalls(fakeBlock('<function_ca')).detectionStatus, 'pending');
  assert.equal(containsFunctionCalls(fakeBlock('<function_calls><invoke name="foo">')).detectionStatus, 'confirmed_mcp');
  assert.equal(containsFunctionCalls(fakeBlock('{"type": "tool_call", "tool": "a", "args": {}}')).detectionStatus, 'not_mcp');
  assert.equal(containsFunctionCalls(fakeBlock('plain text')).detectionStatus, 'not_mcp');
});

test('containsJSONFunctionCalls guards .function-block, supports Priority 1/3 extraction, localized UI prefixes, and quote pairing', async () => {
  const { containsJSONFunctionCalls } = await loadParser();

  // Re-entrancy guard inside rendered .function-block
  const insideCard = containsJSONFunctionCalls(
    fakeBlock('{"type": "function_call_start", "name": "webcodex.run_shell"}', { inFunctionBlock: true }),
  );
  assert.equal(insideCard.detectionStatus, 'not_mcp');
  assert.equal(insideCard.hasFunctionCalls, false);

  // Priority 1: hidden CodeMirror pre (cm-hidden-pre-* / data-cm-source)
  const cmHidden = containsJSONFunctionCalls(
    fakeBlock('{"type": "function_call_start", "name": "webcodex.run_shell"}', {
      id: 'cm-hidden-pre-1',
      attrs: { 'data-cm-source': 'true' },
    }),
  );
  assert.equal(cmHidden.detectionStatus, 'confirmed_mcp');
  assert.equal(cmHidden.hasFunctionCalls, true);

  // Priority 3: <code> child content inside <pre>
  const codeChild = containsJSONFunctionCalls(
    fakeBlock('wrapper noise', { codeText: '{"type": "function_call_start", "name": "webcodex.run_shell"}' }),
  );
  assert.equal(codeChild.detectionStatus, 'confirmed_mcp');
  assert.equal(codeChild.hasFunctionCalls, true);

  // Localized UI prefix tolerance (e.g. "json复制代码{...}") during streaming
  assert.equal(
    containsJSONFunctionCalls(fakeBlock('json复制代码{"type": "function_call_start", "name": "webcodex.run_shell"')).detectionStatus,
    'confirmed_mcp',
  );
  assert.equal(
    containsJSONFunctionCalls(fakeBlock('json复制代码{"type": "function_ca')).detectionStatus,
    'pending',
  );
  assert.equal(
    containsJSONFunctionCalls(fakeBlock('json复制代码{"type": "event", "ok": true}')).detectionStatus,
    'not_mcp',
  );

  // Quote-paired regex rejects mismatched quotes
  assert.equal(
    containsJSONFunctionCalls(fakeBlock('{"type": \'function_call_start", "name": "webcodex.run_shell"}')).detectionStatus,
    'not_mcp',
  );
});

test('containsFunctionCalls prioritizes confirmed XML over partial JSON pending prefix (#5)', async () => {
  const { containsFunctionCalls } = await import('./functionParser');
  const xmlWithPartialJson = [
    '{"type": "function_ca',
    '<function_calls><invoke name="webcodex.run_shell"><parameter name="command">echo hi</parameter></invoke></function_calls>',
  ].join('\n');
  const info = containsFunctionCalls(fakeBlock(xmlWithPartialJson));
  assert.equal(info.detectionStatus, 'confirmed_mcp');
  assert.equal(info.hasFunctionCalls, true);
  assert.equal(info.isComplete, true);
});

test('containsJSONFunctionCalls only confirms top-level type=function_call_start and ignores nested objects, arrays, and strings', async () => {
  const { containsJSONFunctionCalls } = await loadParser();

  // Must NOT confirm when function_call_start appears only in nested objects, arrays, or strings
  for (const nonTopLevel of [
    '{"payload": {"type": "function_call_start", "name": "webcodex.run_shell"',
    '{"type": "event", "nested": {"type": "function_call_start"',
    '{"text": "{\\"type\\": \\"function_call_start\\"", "more":',
    '{"items": [{"type": "function_call_start"}], "more":',
    '{"payload": {"type": "function_call_start"}, "ok": true',
  ]) {
    const info = containsJSONFunctionCalls(fakeBlock(nonTopLevel));
    assert.equal(info.detectionStatus, 'not_mcp', `expected not_mcp for ${nonTopLevel}`);
    assert.equal(info.hasFunctionCalls, false);
  }

  // Top-level type appearing after another top-level key still confirms / pends properly
  const laterTopLevelConfirmed = containsJSONFunctionCalls(
    fakeBlock('{"call_id": 1, "type": "function_call_start", "name": "webcodex.run_shell"'),
  );
  assert.equal(laterTopLevelConfirmed.detectionStatus, 'confirmed_mcp');
  assert.equal(laterTopLevelConfirmed.hasFunctionCalls, true);

  const laterTopLevelPending = containsJSONFunctionCalls(
    fakeBlock('{"call_id": 1, "type": "function_ca'),
  );
  assert.equal(laterTopLevelPending.detectionStatus, 'pending');
  assert.equal(laterTopLevelPending.hasFunctionCalls, false);
});
