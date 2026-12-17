import test from 'node:test';
import assert from 'node:assert/strict';
import { route } from './gemini-route.mjs';
import { chatTurn } from './gemini-turn.mjs';
import { hideGeminiSidebar } from './gemini-private-page.mjs';

test('attachment preparation selects an empty private composer without submitting', async t => {
  let sends = 0;
  const box = { innerText: '', closest: () => ({ querySelectorAll: () => [] }) };
  const document = {
    querySelectorAll: q => q.includes('bard-sidenav') ? [{}] : [],
    querySelector: q => q.includes('SignOutOptions') || q.includes('Turn off temporary') ? {} :
      q.includes('ql-editor') ? box : null,
    execCommand: () => { sends++; },
  };
  for (const [key,value] of Object.entries({document, getComputedStyle: () => ({display:'none'}),
    location:{origin:'https://gemini.google.com',pathname:'/app'}})) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  assert.deepEqual(await chatTurn('',100,Date.now()+10000,false,{mode:'chat',prepareOnly:true}),{ready:true});
  assert.equal(sends,0);
  assert.equal(box.innerText,'');
});

test('privacy style is restored after document hydration without reading chat data', t => {
  let callback, appends = 0;
  const style = { isConnected: false };
  const fixtures = {
    location: { origin: 'https://gemini.google.com' },
    document: {
      createElement(tag) { assert.equal(tag, 'style'); return style; },
      querySelectorAll: () => [],
      documentElement: { append(node) { assert.equal(node, style); node.isConnected = true; appends++; } },
    },
    MutationObserver: class {
      constructor(fn) { callback = fn; }
      observe(target, options) {
        assert.equal(target, fixtures.document);
        assert.deepEqual(options, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
      }
    },
  };
  for (const [key, value] of Object.entries(fixtures)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  hideGeminiSidebar();
  assert.match(style.textContent, /bard-sidenav/);
  assert.equal(appends, 1);
  callback();
  assert.equal(appends, 1);
  style.isConnected = false;
  callback();
  assert.equal(appends, 2);
});

test('privacy style is installed in the new document before Gemini navigation', t => {
  let appended = 0;
  const style = { isConnected: false };
  const document = {
    createElement: tag => { assert.equal(tag, 'style'); return style; },
    querySelectorAll: () => [],
    documentElement: { append: node => { node.isConnected = true; appended++; } },
  };
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const oldObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: class {
    constructor() {}
    observe() {}
  } });
  t.after(() => {
    oldDocument ? Object.defineProperty(globalThis, 'document', oldDocument) : delete globalThis.document;
    oldObserver ? Object.defineProperty(globalThis, 'MutationObserver', oldObserver) : delete globalThis.MutationObserver;
  });
  hideGeminiSidebar();
  assert.equal(appended, 1);
  assert.match(style.textContent, /bard-sidenav/);
});

test('sidebar styles are forced hidden and re-hidden after Gemini changes them', t => {
  let callback;
  const values = new Map();
  const priorities = new Map();
  const sidebar = { style: {
    getPropertyValue: key => values.get(key) || '',
    getPropertyPriority: key => priorities.get(key) || '',
    setProperty(key, value, priority) { values.set(key, value); priorities.set(key, priority); },
  } };
  const style = { isConnected: false };
  const document = {
    createElement: () => style,
    querySelectorAll: selector => selector.includes('bard-sidenav') ? [sidebar] : [],
    documentElement: { append: node => { node.isConnected = true; } },
  };
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const oldObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: class {
    constructor(fn) { callback = fn; }
    observe() {}
  } });
  t.after(() => {
    oldDocument ? Object.defineProperty(globalThis, 'document', oldDocument) : delete globalThis.document;
    oldObserver ? Object.defineProperty(globalThis, 'MutationObserver', oldObserver) : delete globalThis.MutationObserver;
  });
  hideGeminiSidebar();
  assert.equal(values.get('display'), 'none');
  assert.equal(priorities.get('display'), 'important');
  assert.equal(values.get('visibility'), 'hidden');
  values.set('display', 'flex');
  priorities.set('display', '');
  callback();
  assert.equal(values.get('display'), 'none');
  assert.equal(priorities.get('display'), 'important');
});

test('thinking level is selected from a separate desktop submenu', async t => {
  let now = 0, sends = 0, menu = false, submenu = false, effort = 'low';
  const box = { innerText: '', focus() {}, closest: () => ({ querySelectorAll: () => [] }) };
  const picker = { ariaLabel: 'Current Neon', click() { menu = !menu; if (!menu) submenu = false; } };
  const level = { click() { submenu = true; } };
  const options = ['low', 'medium', 'high'].map(name => ({
    innerText: name + '\nDescription', getClientRects: () => [1],
    getAttribute(key) { return key === 'aria-checked' ? String(effort === name) : null; },
    click() { effort = name; menu = false; submenu = false; },
  }));
  const reply = { querySelector: q => q.includes('Continue') ? null : { innerText: '4' } };
  const document = {
    execCommand(cmd, ui, text) { box.innerText = text; return true; },
    querySelectorAll(q) {
      if (q.includes('bard-sidenav')) return [{}];
      if (q.includes('gem-menu-item')) return submenu ? options : [];
      return sends && ['user-query', 'model-response'].includes(q) ? [reply] : [];
    },
    querySelector(q) {
      if (q.includes('SignOutOptions') || q.includes('Turn off temporary')) return {};
      if (q.includes('ql-editor')) return box;
      if (q.includes('bard-mode-switcher')) return picker;
      if (q.includes('thinking_level')) return menu ? level : null;
      if (q.includes('Send message')) return { getClientRects: () => [1], click() { sends++; box.innerText = ''; } };
      return null;
    },
  };
  for (const [key, value] of Object.entries({ document, getComputedStyle: () => ({ display: 'none' }), location: { origin: 'https://gemini.google.com', pathname: '/app' } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { now += ms; fn(); });
  const result = await chatTurn('2+2', 100, 15000, false, { model: 'neon', mode: 'chat', effort: 'high' });
  assert.equal(result.text, '4');
  assert.equal(result.timing.effort, 'high');
  assert.equal(result.timing.mode, 'chat-inferred');
  assert.equal(effort, 'high');
  assert.equal(sends, 1);
});

// This fixture deliberately has no API for reading history, titles or links.
for (const scenario of ['missing task', 'no toggle', 'visible sidebar', 'missing sidebar', 'old chat', 'draft', 'mode lost', 'mode unavailable']) {
  test('does not send with ' + scenario, async t => {
    let temporary = ['missing task', 'draft', 'mode lost'].includes(scenario);
    const input = {
      innerText: scenario === 'draft' ? 'keep' : '',
      focus() {},
      dispatchEvent() { temporary = false; },
      set textContent(text) { this.innerText = text; },
    };
    const document = {
      querySelectorAll: () => scenario === 'missing sidebar' ? [] : [{}],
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

test('Neon for coding regardless of file count, Carbon for explicit Task', () => {
  const prompt = 'edit';
  assert.equal(route({ prompt }).effort, 'high');
  assert.equal(route({ prompt, mode:'task' }).effort, undefined);
  assert.equal(route({ prompt, effort:'low' }).effort, 'low');
  assert.equal(route({ prompt }).model, 'neon');
  assert.equal(route({ prompt, files: ['a','b','c'] }).model, 'neon');
  assert.equal(route({ prompt, mode: 'task' }).model, 'carbon');
  assert.equal(route({ prompt, mode: 'task' }, {}).account, 'primary');
  assert.equal(route({ prompt, account: 'secondary' }).account, 'secondary');
  assert.equal(route({ prompt, mode: 'task', model: 'neon' }).model, 'neon');
  assert.throws(() => route({ prompt, account: '../other' }));
});

test('strategy presets and inferred workload routes agree', () => {
  for (const [strategy, prompt, model, effort] of [
    ['implement', 'Refactor the parser' + ' '.repeat(4100), 'neon', 'high'],
    ['precise', 'Fix the failing unit test', 'carbon', 'medium'],
    ['reason', 'Prove uniqueness', 'carbon', 'high'],
    ['verify', 'Check the proof', 'carbon', 'high'],
    ['economy', 'Bulk rename', 'neon', 'medium'],
    ['explore', 'Explore independent approaches to proof discovery', 'carbon'],
    ['execute', 'Test in a remote browser', 'carbon'],
  ]) {
    const expected = { account: 'primary', model, effort, mode: effort ? 'chat' : 'task' };
    assert.deepEqual(route({ prompt: 'edit', strategy }, {}), expected);
    assert.deepEqual(route({ prompt }, { GEMINI_AUTO_TASK: '1' }), expected);
    if (!effort) assert.equal(route({ prompt }, {}).mode, 'chat');
  }
});

test('explicit controls and account priority survive workload inference', () => {
  const env = { GEMINI_AUTO_TASK: '1', GEMINI_TASK_ACCOUNT: 'secondary' };
  const prompt = 'Use a remote browser';
  assert.equal(route({ prompt }, env).account, 'secondary');
  assert.equal(route({ prompt, account: 'primary' }, env).account, 'primary');
  assert.equal(route({ prompt, mode: 'chat' }, env).mode, 'chat');
  assert.equal(route({ prompt, model: 'carbon' }, {}).effort, 'medium');
  assert.deepEqual(route({ prompt, strategy: 'explore', effort: 'low', model: 'neon' }, env),
    { account: 'primary', mode: 'chat', model: 'neon', effort: 'low' });
  assert.throws(() => route({ prompt, strategy: 'invalid' }), /strategy/);
});

test('secondary registration alone never routes requests to it', () => {
  const env = { GEMINI_SECONDARY_PROFILE: '/second' };
  const request = { prompt: 'edit' };
  assert.equal(route(request, env).account, 'primary');
  env.GEMINI_DEFAULT_ACCOUNT = 'secondary';
  env.GEMINI_CARBON_ACCOUNT = 'primary';
  env.GEMINI_TASK_ACCOUNT = 'secondary';
  assert.equal(route(request, env).account, 'secondary');
  assert.equal(route({ ...request, model: 'carbon' }, env).account, 'primary');
  assert.equal(route({ ...request, mode: 'task' }, env).account, 'secondary');
  assert.equal(route({ ...request, mode: 'task', account: 'primary' }, env).account, 'primary');
  assert.throws(() => route(request, { GEMINI_NEON_ACCOUNT: 'other' }));
});

test('Hydrogen is explicit, Chat-only and has no thinking level or automatic account change', () => {
  const env = { GEMINI_SECONDARY_PROFILE: '/second' };
  assert.deepEqual(route({ prompt: 'edit', model: 'hydrogen' }, env), { model: 'hydrogen', account: 'primary', mode: 'chat', effort: undefined });
  assert.equal(route({ prompt: 'edit', model: 'hydrogen', effort: 'auto' }, env).effort, undefined);
  assert.equal(route({ prompt: 'edit', model: 'hydrogen' }, { ...env, GEMINI_HYDROGEN_ACCOUNT: 'secondary' }).account, 'secondary');
  assert.equal(route({ prompt: 'edit' }, env).model, 'neon');
  assert.throws(() => route({ prompt: 'edit', model: 'hydrogen', effort: 'high' }, env));
  assert.throws(() => route({ prompt: 'edit', model: 'hydrogen', mode: 'task' }, env));
});

for (const mode of ['chat', 'task']) {
  test(mode + ' falls back to Neon before sending when Carbon is unavailable', async t => {
    let active = 'Auto', sends = 0, now = 0;
    const visible = { getClientRects: () => [1] };
    const item = name => ({ ...visible, innerText: '4 ' + name,
      getAttribute: () => name === 'Carbon' ? 'true' : 'false', click() { active = name; } });
    const task = { ...visible, innerText: 'Task', getAttribute: () => 'true' };
    const box = { innerText: '', focus() {}, closest: () => ({ querySelectorAll: () => mode === 'task' ? [task] : [] }) };
    const reply = { querySelector: q => q.includes('Continue') ? null : { innerText: 'OK' } };
    const document = {
      execCommand(cmd, ui, value) { box.innerText = value; return true; },
      querySelectorAll(q) {
        if (q.includes('bard-sidenav')) return [{}];
        if (q.includes('gem-menu-item')) return mode === 'task' ? [item('Neon')] : [item('Carbon'), item('Neon')];
        return sends && ['user-query','model-response'].includes(q) ? [reply] : [];
      },
      querySelector(q) {
        if (q.includes('SignOutOptions') || q.includes('Turn off temporary') || q.includes('gem-menu-item')) return {};
        if (q.includes('ql-editor')) return box;
        if (q.includes('bard-mode-switcher')) return { ariaLabel: 'Current ' + active, click() {} };
        if (q.includes('Send message')) return { ...visible, click() { sends++; } };
        return null;
      },
    };
    for (const [key,value] of Object.entries({document, getComputedStyle: () => ({ display: 'none' }), location:{origin:'https://gemini.google.com',pathname:'/app'}})) {
      const old = Object.getOwnPropertyDescriptor(globalThis,key);
      Object.defineProperty(globalThis,key,{configurable:true,value});
      t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
    }
    t.mock.method(Date, 'now', () => now);
    t.mock.method(globalThis, 'setTimeout', (fn, ms) => { now += ms; fn(); });
    const result = await chatTurn('edit', 100, 15000, false, { mode, model: 'carbon' });
    assert.equal(result.timing.model, 'neon');
    assert.equal(result.timing.mode, mode === 'task' ? 'task' : 'chat-inferred');
    assert.equal(sends, 1);
  });
}

for (const scenario of [false, true, 'service-error', 'quoted-error']) {
  test('response handling ' + scenario, async t => {
    const clippedAgain = scenario === true;
    const service = 'I seem to be encountering an error. Can I try something else for you?';
    const users = [], replies = [];
    let time = 0;
    const input = { innerText: '', focus() {}, dispatchEvent() {}, set textContent(s) { this.innerText = s; } };
    const send = {
      getClientRects: () => [1],
      click() {
        users.push({});
        const text = scenario === 'service-error' || scenario === 'quoted-error' ? service : users.length === 1 || clippedAgain ? '<<<EDIT 0 1 1>>>\nx' : '<<<EDIT 0 1 1>>>\ny\n<<<END>>>';
        const body = { innerText: text, querySelectorAll: () => [], querySelector: () => scenario === 'service-error' ? null : ({textContent:text}) };
        replies.push({querySelector: q => q.includes('message-content') ? body : q.includes('Good response') ? {} : null});
        input.innerText = '';
      },
    };
    const document = {
      execCommand(cmd, ui, value) { input.innerText = value; return true; },
      querySelectorAll(q) { return q.includes('bard-sidenav') ? [{}] : q === 'user-query' ? users : q === 'model-response' ? replies : []; },
      querySelector(q) {
        if (q.includes('SignOutOptions') || q.includes('Turn off temporary')) return {};
        if (q.includes('ql-editor')) return input;
        if (q.includes('Send message')) return send;
        return null;
      },
    };
    for (const [key,value] of Object.entries({document, getComputedStyle: () => ({ display: 'none' }), location:{origin:'https://gemini.google.com',pathname:'/app'}})) {
      const old = Object.getOwnPropertyDescriptor(globalThis,key);
      Object.defineProperty(globalThis,key,{configurable:true,value});
      t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
    }
    t.mock.method(Date, 'now', () => time);
    t.mock.method(globalThis, 'setTimeout', (fn, ms) => { time += ms; fn(); });
    const result = await chatTurn('edit', 200, 20000, true);
    if (scenario === 'service-error' || scenario === 'quoted-error') {
      assert.equal(users.length, 1);
      assert.equal(result.code, 'GEMINI_SERVICE_ERROR');
      assert.match(result.error, /No automatic retry or account switch/);
      assert.equal(result.text, undefined);
      return;
    }
    assert.equal(users.length, 2);
    if (clippedAgain) assert.match(result.error, /Incomplete/);
    else {
      assert.equal(result.text, '<<<EDIT 0 1 1>>>\ny\n<<<END>>>');
      assert.equal(result.timing.continuations, 1);
    }
  });
}

test('serialized saved Task waits through stable progress and returns only the final answer', async () => {
  const { runInNewContext } = await import('node:vm');
  let now = 0, sent = false, active = false;
  const location = { origin:'https://gemini.google.com', pathname:'/app' };
  const box = {innerText:'', focus() {}};
  const task = {innerText:'Task', getClientRects:()=>[1], click(){active=true;},
    getAttribute:key=>key==='aria-pressed' ? String(active) : null};
  const reply = innerText => ({querySelector:q=>q.includes('message-content') ? {innerText} : q.includes('Good response') ? {} : null});
  const document = {
    execCommand(cmd,ui,value){box.innerText=value;return true;},
    querySelector(q){
      if(q.includes('SignOutOptions'))return {};
      if(q.includes('ql-editor'))return box;
      if(q.includes('Send message'))return {getClientRects:()=>[1],click(){sent=true;location.pathname='/app/abc';}};
      return null;
    },
    querySelectorAll(q){
      if(q.includes('bard-sidenav'))return [{}];
      if(q.includes('gem-segmented-button'))return [task];
      if(sent && q==='user-query')return [{textContent:'read'}, {textContent:''}];
      if(sent && q==='model-response')return [reply('Working'),...(now>7200000?[reply('Done\nTask complete.')]:[])];
      return [];
    },
  };
  const result = await runInNewContext('('+chatTurn+')("read",100,Number.MAX_SAFE_INTEGER,false,{savedTask:true,mode:"task",finalLine:"Task complete."})',
    {document,location,getComputedStyle:()=>({display:'none'}),Date:{now:()=>now},setTimeout(fn,ms){now+=ms;fn();}});
  assert.equal(result.text,'Done');
  assert.equal(result.path,'/app/abc');
  assert.equal(result.timing.mode,'task');
});

for (const scenario of ['silent', 'thinking', 'streaming', 'hard limit']) {
  test('serialized Chat handles ' + scenario, async () => {
    const { runInNewContext } = await import('node:vm');
    let now = 0, sent = false;
    const box = {innerText:'', focus() {}};
    const reply = {
      querySelector(q) {
        if (q.includes('spark-thinking')) return {innerText:scenario === 'silent' ? 'Thinking…' :
          scenario !== 'streaming' && now < 10000 ? 'Considering the graph structure' : ''};
        if (q.includes('message-content')) return {innerText:now > 3600000 ? 'answer' :
          scenario === 'streaming' && now < 10000 ? 'partial' : ''};
        if (q.includes('Good response') && now > 3600000) return {};
        return null;
      }
    };
    const document = {
      execCommand(cmd,ui,value){box.innerText=value;return true;},
      querySelector(q) {
        if(q.includes('SignOutOptions') || q.includes('Turn off temporary'))return {};
        if(q.includes('ql-editor'))return box;
        if(q.includes('Send message'))return {getClientRects:()=>[1],click(){sent=true;}};
        if(q.includes('Stop') && sent && now <= 3600000)return {};
        return null;
      },
      querySelectorAll(q){
        if(q.includes('bard-sidenav'))return [{}];
        if(sent && q==='user-query')return [{}];
        if(sent && q==='model-response')return [reply];
        return [];
      },
    };
    const deadline = scenario === 'hard limit' ? 60000 : Number.MAX_SAFE_INTEGER;
    const result = await runInNewContext('('+chatTurn+')("read",100,deadline)',{
      document,deadline,location:{origin:'https://gemini.google.com',pathname:'/app'},
      getComputedStyle:()=>({display:'none'}),Date:{now:()=>now},setTimeout(fn,ms){now+=ms;fn();}
    });
    if (scenario === 'silent') {
      assert.match(result.error,/five minutes/);
      assert.equal(now,300100);
    } else if (scenario === 'hard limit') assert.match(result.error,/timed out/);
    else assert.equal(result.text,'answer');
  });
}
