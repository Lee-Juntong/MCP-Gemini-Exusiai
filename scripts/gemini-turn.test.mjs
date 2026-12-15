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
  assert.equal(route({prompt}).mode, 'prefer-task');
  assert.equal(route({prompt, files:['a.js']}).mode, 'chat');
  assert.equal(route({prompt, mode:'chat'}).mode, 'chat');
  assert.equal(route({prompt, mode:'task'}).mode, 'task');
  assert.equal(route({prompt, effort:'auto', files:['a','b']}).effort, 'medium');
  assert.equal(route({prompt, effort:'auto', files:['a','b','c']}).effort, 'high');
  assert.throws(() => route({prompt, effort:'high', mode:'task'}));
  assert.throws(() => route({prompt, mode:'bogus'}));
});
