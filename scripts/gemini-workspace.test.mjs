import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { workspace } from './gemini-workspace.mjs';

const block = (id, text) => '<<<EDIT ' + id + ' 1 1>>>\n' + text + '\n<<<END>>>';
const edits = block(0, '// first\\n') + '\n' + block(1, 'second');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'task');
  fs.mkdirSync(dir);
  const a = path.join(dir, 'a.js'), b = path.join(dir, 'b.js');
  fs.writeFileSync(a, 'old\r\n');
  fs.writeFileSync(b, 'other');
  fs.writeFileSync(path.join(dir, 'omit.js'), 'unlisted');
  const controller = new AbortController();
  const run = (args = {}, generate = () => edits) => workspace(root,
    { folder: 'task', files: ['a.js','b.js'], prompt: 'edit', ...args }, generate, controller.signal);
  const read = () => [a,b].map(file => fs.readFileSync(file, 'utf8'));
  return { root, a, b, run, read, controller };
}

test('only listed files sent, preview by default, apply preserves escapes and CRLF', async t => {
  const { run, read } = fixture(t);
  assert.match(await run({}, request => {
    assert.ok(request.includes('other') && !request.includes('unlisted'));
    return edits;
  }), /Preview only/);
  assert.deepEqual(read(), ['old\r\n', 'other']);
  assert.match(await run({apply:true}), /Applied: a.js, b.js/);
  assert.deepEqual(read(), ['// first\\n\r\n','second']);
});

test('reject invalid scopes before generation', async t => {
  const { root, run, a } = fixture(t);
  fs.symlinkSync(path.dirname(a), path.join(root, 'link'), 'junction');
  fs.linkSync(a, path.join(root, 'alias.js'));
  let calls = 0;
  for (const args of [{folder:'link',files:['b.js']}, {files:['a.js']}, {folder:'../task'},
    {folder:root}, {files:['../alias.js']}, {files:['b.js','b.js']}, {files:['.env']},
    {files:['C:\\b.js']}, {files:['b.js:stream']}, {apply:'true'}, {files:[]}]) {
    await assert.rejects(run(args, () => { calls++; return 'NONE'; }));
  }
  assert.equal(calls, 0);
});

test('reject malformed, extra, duplicate or unknown blocks before writing', async t => {
  const { run, read } = fixture(t);
  for (const answer of ['', '{}', 'oops', block(2,'x'), block('../a.js','bad'), edits + '\ntrailing',
    block(0,'x') + '\n' + block(0,'y'), block(1,'x'.repeat(16001))]) {
    await assert.rejects(run({apply:true}, () => answer));
    assert.deepEqual(read(), ['old\r\n','other']);
  }
});

test('concurrent changes and cancellation prevent writes', async t => {
  const { run, b, read, controller } = fixture(t);
  await assert.rejects(run({apply:true}, () => {
    fs.writeFileSync(b, 'changed');
    return edits;
  }), /Concurrent/);
  await assert.rejects(run({apply:true}, () => { controller.abort(); return edits; }), /abort/i);
  assert.deepEqual(read(), ['old\r\n','changed']);
});

test('restore both originals on second write failure', async t => {
  const { run, read } = fixture(t);
  const truncate = fs.ftruncateSync;
  let calls = 0;
  t.mock.method(fs, 'ftruncateSync', (...args) => {
    if (++calls === 2) throw new Error('disk failure');
    return truncate(...args);
  });
  await assert.rejects(run({apply:true}), /disk failure/);
  assert.deepEqual(read(), ['old\r\n','other']);
});

test('compact previews omit source and explicit diffs include it', async t => {
  const { run } = fixture(t);
  const summary = await run();
  assert.match(summary, /Syntax 2\/2/);
  assert.doesNotMatch(summary, /first|second/);
  assert.match(await run({ diff: true }), /\+second/);
});

test('invalid JavaScript cannot be applied', async t => {
  const { run, read } = fixture(t);
  await assert.rejects(run({ apply: true }, () => block(0, 'function (')), /Syntax check failed/);
  assert.deepEqual(read(), ['old\r\n', 'other']);
});

test('opt-in local tests check proposed files before writes', async t => {
  const { run, read, a } = fixture(t);
  const old = process.env.GEMINI_VERIFY_TESTS;
  t.after(() => {
    if (old === undefined) delete process.env.GEMINI_VERIFY_TESTS;
    else process.env.GEMINI_VERIFY_TESTS = old;
  });
  process.env.GEMINI_VERIFY_TESTS = '1';
  fs.writeFileSync(path.join(path.dirname(a), 'a.test.cjs'),
    "require('node:test')('value', () => require('node:assert').equal(require('./a.js'), 42));");
  const args = { apply: true, files: ['a.js', 'a.test.cjs'] };
  await assert.rejects(run(args, () => block(0, 'module.exports = 1')), /Tests failed/);
  assert.equal(read()[0], 'old\r\n');
  assert.match(await run(args, () => block(0, 'module.exports = 42')), /tests 1\/1/);
});

test('line edits use original line numbers and preserve untouched lines', async t => {
  const { run, read, b } = fixture(t);
  fs.writeFileSync(b, 'one\ntwo\nthree\nfour');
  const answer = '<<<EDIT 1 1 2>>>\nfirst\n<<<END>>>\n<<<EDIT 1 4 4>>>\nlast\n<<<END>>>\n<<<EDIT 1 APPEND>>>\nextra\n<<<END>>>';
  await run({apply:true}, () => answer);
  assert.equal(read()[1], 'first\nthree\nlast\nextra');
  for (const bad of ['1 2','3 5','APPEND']) {
    await assert.rejects(run({apply:true}, () => answer + '\n<<<EDIT 1 ' + bad + '>>>\nx\n<<<END>>>'));
    assert.equal(read()[1], 'first\nthree\nlast\nextra');
  }
});
