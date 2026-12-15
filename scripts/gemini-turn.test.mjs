import test from 'node:test';
import assert from 'node:assert/strict';
import { route } from './gemini-route.mjs';
import { chatTurn } from './gemini-turn.mjs';

// This fixture deliberately has no API for reading history, titles or links.
for (const scenario of ['missing task', 'no toggle', 'visible sidebar', 'old chat', 'draft', 'mode lost', 'mode unavailable']) {
  test('does not send with ' + scenario, async t => {
    let temporary = ['missing task', 'draft', 'mode lost'].includes(scenario);
    const input = {
      innerText: scenario === 'draft' ? 'keep' : '',
      focus() {},
      dispatchEvent() { temporary = false; },
      set textContent(text) { this.innerText = text; },
    };
    const document = {
      querySelectorAll: () => [{}],
      querySelector(selector) {
        if (selector.includes('SignOutOptions')) return {};
        if (selector.includes('Turn off temporary')) return temporary ? {} : null;
        if (selector.includes('Turn on temporary')) return scenario === 'mode unavailable' ? { click() {} } : null;
        if (selector.includes('user-query')) return scenario === 'old chat' ? {} : null;
        if (selector.includes('ql-editor')) return input;
        if (selector.includes('Stop')) return null;
        assert.fail('Unexpected selector ' + selector);
      },
    };
    const fixtures = {
      document, location: { origin: 'https://gemini.google.com', pathname: '/app' },
      InputEvent: class {}, getComputedStyle: () => ({ display: scenario === 'visible sidebar' ? 'block' : 'none' }),
    };
    for (const [key, value] of Object.entries(fixtures)) {
      const original = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, value });
      t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
    }
    t.mock.method(globalThis, 'setTimeout', fn => fn());
    const result = await chatTurn('test', 100, Date.now() + 10000, false, scenario === 'missing task' ? {mode:'task'} : undefined);
    assert.match(result.error, /Task unavailable|Private chat|Temporary chat|empty signed-in|draft changed/);
    if (scenario === 'draft') assert.equal(input.innerText, 'keep');
  });
}

test('routing respects explicit choices and keeps workspace edits in chat by default', () => {
  const prompt = 'multi-step research';
  assert.equal(route({prompt}).mode, 'chat');
  assert.equal(route({prompt, files:['a.js']}).mode, 'chat');
  assert.equal(route({prompt, mode:'chat'}).mode, 'chat');
  assert.equal(route({prompt, mode:'task'}).mode, 'task');
  assert.equal(route({prompt, effort:'auto', files:['a','b']}).effort, 'high');
  assert.equal(route({prompt, effort:'auto', files:['a','b','c']}).effort, 'high');
  assert.throws(() => route({prompt, effort:'high', mode:'task'}));
  assert.throws(() => route({prompt, mode:'bogus'}));
});

test('Neon for ordinary Chat, Carbon for complex edits and explicit Task', () => {
  const prompt = 'edit';
  assert.equal(route({ prompt }).effort, 'high');
  assert.equal(route({ prompt, mode:'task' }).effort, undefined);
  assert.equal(route({ prompt, effort:'low' }).effort, 'low');
  assert.equal(route({ prompt }).model, 'neon');
  assert.equal(route({ prompt, files: ['a','b','c'] }).model, 'carbon');
  assert.equal(route({ prompt, mode: 'task' }).model, 'carbon');
  assert.equal(route({ prompt, mode: 'task' }).account, 'primary');
  assert.equal(route({ prompt, account: 'secondary' }).account, 'secondary');
  assert.throws(() => route({ prompt, mode: 'task', model: 'neon' }));
  assert.throws(() => route({ prompt, account: '../other' }));
});

for (const clippedAgain of [false, true]) {
  test('incomplete edits continue only once, repeated clipping=' + clippedAgain, async t => {
    const users = [], replies = [];
    let time = 0;
    const input = { innerText: '', focus() {}, dispatchEvent() {}, set textContent(s) { this.innerText = s; } };
    const send = {
      getClientRects: () => [1],
      click() {
        users.push({});
        const text = users.length === 1 || clippedAgain ? '<<<EDIT 0 1 1>>>\nx' : '<<<EDIT 0 1 1>>>\ny\n<<<END>>>';
        const body = { querySelectorAll: () => [], querySelector: () => ({textContent:text}) };
        replies.push({querySelector: q => q.includes('message-content') ? body : q.includes('Good response') ? {} : null});
        input.innerText = '';
      },
    };
    const document = {
      execCommand(cmd, ui, value) { input.innerText = value; return true; },
      querySelectorAll(q) { return q === 'user-query' ? users : q === 'model-response' ? replies : []; },
      querySelector(q) {
        if (q.includes('SignOutOptions') || q.includes('Turn off temporary')) return {};
        if (q.includes('ql-editor')) return input;
        if (q.includes('Send message')) return send;
        return null;
      },
    };
    for (const [key,value] of Object.entries({document, location:{origin:'https://gemini.google.com',pathname:'/app'}})) {
      const old = Object.getOwnPropertyDescriptor(globalThis,key);
      Object.defineProperty(globalThis,key,{configurable:true,value});
      t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
    }
    t.mock.method(Date, 'now', () => time);
    t.mock.method(globalThis, 'setTimeout', (fn, ms) => { time += ms; fn(); });
    const result = await chatTurn('edit', 200, 20000, true);
    assert.equal(users.length, 2);
    if (clippedAgain) assert.match(result.error, /Incomplete/);
    else {
      assert.equal(result.text, '<<<EDIT 0 1 1>>>\ny\n<<<END>>>');
      assert.equal(result.timing.continuations, 1);
    }
  });
}
