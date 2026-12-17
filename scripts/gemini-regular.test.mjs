import assert from 'node:assert/strict';
import test from 'node:test';
import { signInRequired, composerEditor, composerReady, regularSession, serialQueue, signedInEvidence, verificationGate } from './gemini-regular.mjs';

const request = (i, signal = new AbortController().signal) =>
  ({ prompt: String(i), signal, observed: {}, timeoutMs: 900000, selection: {} });

test('current Gemini account markup is accepted without the legacy temporary-chat toggle', t => {
  const editor = { getClientRects: () => [1] };
  const account = { getClientRects: () => [1] };
  const document = {
    readyState: 'complete',
    querySelector(selector) {
      if (selector.includes('Google Account')) return account;
      if (selector.includes('ql-editor') || selector.includes('contenteditable')) return editor;
      return null;
    },
  };
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const oldLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://gemini.google.com', pathname: '/app' } });
  t.after(() => {
    oldDocument ? Object.defineProperty(globalThis, 'document', oldDocument) : delete globalThis.document;
    oldLocation ? Object.defineProperty(globalThis, 'location', oldLocation) : delete globalThis.location;
  });
  assert.equal(signedInEvidence(), true);
  assert.equal(composerEditor(), editor);
  assert.equal(composerReady(), true);
});

test('serialized composer readiness has no external helper dependencies', () => {
  const source = composerReady.toString();
  assert.doesNotMatch(source, /signedInEvidence|composerEditor/);
  assert.match(source, /Google Account/);
});

function fakeBrowser({ stale = false, response, delayedComposer = false } = {}) {
  const urls = [], chats = new Map(), polls = new Map();
  let submitting = false;
  async function open() {
    let current, epoch = 0;
    return {
      async command(name, { url }) {
        assert.equal(name, 'Page.navigate');
        current = new URL(url).pathname;
        urls.push(current);
        if (!stale) epoch++;
        if (!chats.has(current)) current = '/app';
        return {};
      },
      async evaluate(source) {
        if (source.includes('performance.timeOrigin')) return epoch;
        if (source.startsWith('(function composerReady')) return current === '/app';
        const args = JSON.parse(source.slice(source.lastIndexOf(')(...') + 5, -1));
        if (source.startsWith('(async function chatTurn')) {
          assert.equal(current, '/app');
          assert.equal(submitting, false);
          submitting = true;
          await new Promise(resolve => setImmediate(resolve));
          submitting = false;
          const value = args[0].split('\n')[1];
          current = '/app/' + value;
          chats.set(current, { marker: args[4].marker, value });
          return { path: current };
        }
        assert.equal(current, args[0]);
        assert.equal(chats.get(current).marker, args[1]);
        if (source.startsWith('(function readOwned')) {
          polls.set(current, (polls.get(current) || 0) + 1);
          if (polls.get(current) > 80) return { text: response ?? chats.get(current).value };
          return;
        }
        assert.ok(source.startsWith('(async function removeOwned'));
        chats.delete(current);
        current = delayedComposer ? '/transition' : '/app';
        return 'submitted';
      },
    };
  }
  return { open, urls, chats };
}

test('delete-request policy returns the answer during a delayed composer transition', async () => {
  const { open, urls } = fakeBrowser({ delayedComposer: true });
  const run = regularSession(open, { pause: async () => {}, verifyDeletion: false });
  for (const i of [1, 2]) {
    const job = request(i);
    assert.equal(await run(job), String(i));
    assert.equal(job.observed.cleanup, 'delete-requested');
    assert.equal(job.observed.pendingPath, undefined);
  }
  assert.deepEqual(urls, ['/app', '/app']);
});

for (const multi of [false, true]) {
  for (const n of [1, 5, 10, 15]) {
    test((multi ? 'multi' : 'shared') + ' simulated jobs ' + n + ' collect in place and verify once', async () => {
      const { open, urls, chats } = fakeBrowser();
      const options = { admit: serialQueue(), pause: async () => {}, verifyDeletion: true };
      const single = regularSession(open, options);
      const jobs = Array.from({ length: n }, (_, i) => request(i));
      const replies = await Promise.all(jobs.map(job => (multi ? regularSession(open, options) : single)(job)));
      assert.deepEqual(replies, jobs.map(job => job.prompt));
      assert.equal(chats.size, 0);
      assert.ok(jobs.every(job => !job.observed.pendingPath));
      assert.ok(urls.length <= n * 3);
      if (multi || n === 1) assert.equal(urls.length, n * 2);
    });
  }
}

test('an old empty composer does not prove deletion', async () => {
  const { open } = fakeBrowser({ stale: true });
  const job = request(1);
  await assert.rejects(regularSession(open, { pause: async () => {}, verifyDeletion: true })(job), /could not be verified/);
  assert.equal(job.observed.pendingPath, '/app/1');
});

test('verification aborts queued tabs and prevents future admissions', async () => {
  const gate = verificationGate();
  gate.check('https://gemini.google.com/app');
  gate.check('https://www.google.com.example/sorry/');
  assert.equal(gate.signal.aborted, false);
  let opened = 0;
  const options = { admit: serialQueue(), stop: gate.signal };
  const open = async () => {
    opened++;
    return { command: async () => {
      gate.check('https://www.google.com/sorry/index?test');
      return {};
    }};
  };
  const run = i => regularSession(open, options)(request(i, gate.signal));
  const results = await Promise.allSettled(Array.from({length: 15}, (_, i) => run(i)));
  assert.ok(results.every(r => r.status === 'rejected'));
  await assert.rejects(run(16), /verification required/);
  assert.equal(opened, 1);
});

test('missing chat URL blocks remaining submissions in that profile', async () => {
  const admit = serialQueue();
  let sends = 0;
  const open = async () => ({
    command: async () => ({}),
    evaluate: async source => {
      if (source.startsWith('(function composerReady')) return true;
      assert.ok(source.startsWith('(async function chatTurn'));
      sends++;
      return { error: 'Cleanup unconfirmed.' };
    },
  });
  const run = regularSession(open, { admit, pause: async () => {} });
  const results = await Promise.allSettled([run(request(1)), run(request(2))]);
  assert.match(results[0].reason.message, /Cleanup unconfirmed/);
  assert.match(results[1].reason.message, /Nothing sent/);
  assert.equal(sends, 1);
});

test('cancelling a queued submission leaves the next one behind the busy slot', async () => {
  const admit = serialQueue();
  const ready = Promise.withResolvers();
  const first = admit(request(1).signal, () => ready.promise);
  const controller = new AbortController();
  const cancelled = admit(controller.signal, () => assert.fail());
  let started = false;
  const third = admit(request(3).signal, () => { started = true; });
  controller.abort();
  await assert.rejects(cancelled, /abort/i);
  assert.equal(started, false);
  ready.resolve();
  await Promise.all([first, third]);
  assert.equal(started, true);
});

test('Gemini service errors are returned after deletion verification', async () => {
  const { open, chats } = fakeBrowser({ response: 'I encountered an error doing what you asked. Could you try again?' });
  const job = request(1);
  await assert.rejects(regularSession(open, { pause: async () => {}, verifyDeletion: true })(job), /Gemini service error/);
  assert.equal(chats.size, 0);
  assert.equal(job.observed.pendingPath, undefined);
});
for (const multi of [false, true]) {
  test((multi ? 'multi' : 'shared') + ' skips deletion revisits by default and returns substantive text', async () => {
    const { open, urls, chats } = fakeBrowser({ response: 'A substantive answer without the requested numeric format.' });
    const options = { admit: serialQueue(), pause: async () => {}, verifyDeletion: false };
    const single = regularSession(open, options);
    const jobs = [request(1), request(2), request(3), request(4), request(5)];
    const replies = await Promise.all(jobs.map(job => (multi ? regularSession(open, options) : single)(job)));
    assert.ok(replies.every(text => text.startsWith('A substantive answer')));
    assert.ok(jobs.every(job => job.observed.cleanup === 'delete-requested'));
    assert.ok(jobs.every(job => !job.observed.pendingPath));
    assert.equal(chats.size, 0);
    assert.ok(urls.length <= jobs.length * 2);
    if (multi) assert.equal(urls.length, jobs.length);
  });
}

test('missing composer alone does not request another login', async () => {
  const {runInNewContext} = await import('node:vm');
  const check = (origin, pathname, visible=false) => runInNewContext('('+signInRequired+')()', {
    location:{origin,pathname}, document:{readyState:'complete',querySelector:()=>null,
      querySelectorAll:()=>[{innerText:'Sign in',getClientRects:()=>visible?[1]:[]}]}
  });
  assert.equal(check('https://gemini.google.com','/app'),false);
  assert.equal(check('https://gemini.google.com','/app',true),true);
  assert.equal(check('https://accounts.google.com','/v3/signin/identifier'),true);
  assert.equal(check('https://accounts.google.com.example','/signin'),false);
});
