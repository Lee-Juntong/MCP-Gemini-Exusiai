import { setTimeout as sleep } from 'node:timers/promises';
import { chatTurn } from './gemini-turn.mjs';

export async function removeOwned(path,marker,exact=false) {
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const owned = () => {
   if (location.origin !== 'https://gemini.google.com' || location.pathname !== path ||
       document.querySelector('button.stop-button,button[aria-label^="Stop" i]')) return false;
   const users = [...document.querySelectorAll('user-query')];
   if (!exact) return users.length === 1 && document.querySelector('user-query').textContent.includes(marker);
   // A Task can add an empty user-query placeholder before each agent update.
   if (!users.length || users.slice(1).some(u => u.textContent.trim() ||
       u.querySelector('.query-text-line,img,video,audio,[aria-label],button'))) return false;
   const normalize = value => value.trim().replace(/\s+/g,' ');
   const lines = [...users[0].querySelectorAll('.query-text-line')];
   return lines.length > 0 && normalize(lines.map(line=>line.textContent).join(' ')) === normalize(marker);
 };
 const one=(sel,test)=>{const a=[...document.querySelectorAll(sel)].filter(b=>!b.closest('bard-sidenav,user-query,model-response')&&b.getClientRects().length&&test(b));return a.length===1?a[0]:null};
 if(!/^\/app\/[a-z0-9]+$/i.test(path)||!marker||!owned())return 'guard';
 const menu=one('button',b=>b.ariaLabel==='Open menu for conversation actions.');
 if(!menu)return 'menu';
 menu.click();await wait(750);
 const del=one('[role=menuitem],gem-menu-item',b=>/^Delete( chat)?$/i.test(b.innerText.trim()));
 if(!owned()||!del)return 'action';
 del.click();await wait(800);
 const confirm=one('[role=dialog] button,mat-dialog-container button',b=>b.innerText.trim()==='Delete');
 if(!owned()||!confirm||! /delete (this )?(chat|conversation)/i.test(confirm.closest('[role=dialog],mat-dialog-container').innerText))return 'dialog';
 confirm.click();
 for(let i=0;i<25;i++){
   await wait(200);
   if(!document.querySelector('user-query'))break;
 }
 return 'submitted';
}

function readOwned(path, marker, raw, limit) {
  if (location.origin !== 'https://gemini.google.com' || location.pathname !== path) return;
  const users = document.querySelectorAll('user-query');
  if (!users.length) return;
  if (users.length !== 1 || !users[0].textContent.includes(marker)) return {error:'Conversation changed'};
  const responses = document.querySelectorAll('model-response');
  if (responses.length !== 1) return;
  const reply = responses[0];
  const body = reply.querySelector('message-content,.model-response-text');
  if (document.querySelector('button.stop-button,button[aria-label^="Stop" i]') ||
      !reply.querySelector('button[aria-label="Good response"],button[aria-label="Redo"],button[aria-label="Bad response"]')) {
    const status = reply.querySelector('spark-thinking-indicator,model-thoughts,[class*="thinking"],[role="status"]')?.innerText?.trim();
    if (body?.innerText?.trim() || (status && !/^(thinking|loading|working|generating)[. …]*$/i.test(status)) ||
        reply.innerText?.split('\n').some(line=>/^(considering|analyzing|analysing|examining|checking|exploring|reviewing|reasoning about)\s+\S/i.test(line.trim())))
      return {progressed:true};
    return;
  }
  if (raw && body?.querySelectorAll('pre').length > 1) return {error:'Expected one code block.'};
  const text = (raw && body?.querySelector('pre')?.textContent || body?.innerText)?.trim();
  if (text) return {text:text.slice(0,limit+1)};
}

export function audit(event) {
  if (process.env.GEMINI_BENCH_AUDIT === '1') console.error(JSON.stringify(event));
}

// A challenge stops this connection, including other profiles. Never replay a prompt.
export function verificationGate() {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    check(url) {
      if (controller.signal.aborted || !URL.canParse(url)) return;
      const { hostname, pathname } = new URL(url);
      if (hostname === 'www.google.com' && /^\/sorry(?:\/|$)/.test(pathname)) {
        audit({ verification: true });
        controller.abort(new Error('Google verification required. Verify manually and reconnect MCP.'));
      }
    },
  };
}

// Cancel waiting callers immediately without releasing an occupied slot.
export function serialQueue() {
  const waiting = new Set();
  let busy = false, blocked;
  function next() {
    if (!busy) waiting.values().next().value?.();
  }
  const queue = (signal, work) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => { waiting.delete(start); reject(signal.reason); };
    const start = async () => {
      waiting.delete(start);
      signal.removeEventListener('abort', cancel);
      busy = true;
      try {
        if (blocked) throw blocked;
        resolve(await work());
      }
      catch (error) { reject(error); }
      finally { busy = false; next(); }
    };
    signal.addEventListener('abort', cancel, { once: true });
    waiting.add(start);
    next();
  });
  queue.block = () => { blocked = new Error('Previous chat URL unconfirmed. Reconnect after checking cleanup. Nothing sent.'); };
  return queue;
}

// Evaluated only on a failed preflight. Never inspect credentials or account names.
export function signInRequired() {
  if (location.origin === 'https://accounts.google.com')
    return /^\/(?:v\d+\/)?(?:signin|ServiceLogin)(?:\/|$)/i.test(location.pathname);
  if (location.origin !== 'https://gemini.google.com' || document.readyState !== 'complete' ||
      document.querySelector('a[href*="SignOutOptions"],[aria-label*="Google Account" i]')) return false;
  return [...document.querySelectorAll('a[href^="https://accounts.google.com/"]')].some(link =>
    link.getClientRects().length && /^sign in$/i.test(link.innerText.trim()));
}

export function composerReady() {
  // This function is serialized and executed in the page context. Keep all
  // selectors local so it never depends on module-scoped helpers.
  const signed = !!document.querySelector(
    'a[href*="SignOutOptions"], [aria-label*="Google Account" i], ' +
    '[aria-label*="account" i][role="button"], [data-email]');
  const editor = document.querySelector(
    '.ql-editor.textarea, rich-textarea .ql-editor, ' +
    '[contenteditable="true"][role="textbox"], textarea[aria-label*="prompt" i]');
  return location.origin === 'https://gemini.google.com' && location.pathname === '/app' &&
    document.readyState === 'complete' && signed && !!editor &&
    !document.querySelector('user-query,model-response') &&
    !document.querySelector('button[aria-label="Turn off temporary chat" i]');
}

export function composerEditor() {
  return document.querySelector(
    '.ql-editor.textarea, rich-textarea .ql-editor, ' +
    '[contenteditable="true"][role="textbox"], textarea[aria-label*="prompt" i]');
}

// Gemini changed the account-menu markup. Keep this check bounded to visible
// account indicators instead of depending on one legacy SignOutOptions anchor.
export function signedInEvidence() {
  return !!document.querySelector(
    'a[href*="SignOutOptions"], [aria-label*="Google Account" i], ' +
    '[aria-label*="account" i][role="button"], [data-email]');
}

// Serialize submissions across tabs. A second queue protects just this tab.
export function regularSession(open, { admit = serialQueue(), stop, pause = sleep, verifyDeletion = process.env.GEMINI_VERIFY_DELETION === '1', upload } = {}) {
  const visit = serialQueue();
  let page, current;
  function evaluate(fn, ...args) {
    stop?.throwIfAborted();
    return page.evaluate('(' + fn + ')(...' + JSON.stringify(args) + ')');
  }
  async function navigate(path, purpose) {
    stop?.throwIfAborted();
    current = undefined;
    audit({ navigation: purpose });
    const result = await page.command('Page.navigate', { url: 'https://gemini.google.com' + path });
    if (result.errorText) throw new Error('Navigation failed.');
    current = path;
  }

  return async ({ signal, selection, prompt, maxOutputChars, rawCode, observed, timeoutMs, attachments, deadline = Date.now() + timeoutMs }) => {
    // This marker only guards ownership during cleanup. Keep it neutral in
    // the user-visible prompt instead of exposing MCP-specific wording.
    const marker = 'Request reference ' + crypto.randomUUID();
    let stage = 'queue';
    const wait = (ms, token) => pause(ms, undefined, { signal: token });
    async function cleanup(token) {
      stage = 'delete';
      if (current !== path) await navigate(path, 'recovery');
      for (let i = 0; i < 40; i++) {
        token.throwIfAborted();
        const state = await evaluate(removeOwned, path, marker);
        if (state === 'submitted') break;
        if (i === 39 || !['guard', 'menu'].includes(state)) throw new Error('Delete ' + state);
        await wait(500, token);
      }
      audit({ deleteRequested: path });
      observed.cleanup = 'delete-requested';
      current = '/app';
      if (!verifyDeletion) {
        // Reuse only an empty composer. Otherwise the next job opens /app afresh.
        // A submitted Delete confirmation is sufficient under this optional policy.
        current = await evaluate(composerReady) ? '/app' : undefined;
        delete observed.pendingPath;
        return;
      }
      stage = 'verify';
      // Require a new document. The previous composer can still be visible at navigation.
      let before = await evaluate(() => performance.timeOrigin);
      await navigate(path, 'verify');
      for (let i = 0; i < 120; i++) {
        await wait(500, token);
        if (await evaluate(() => performance.timeOrigin) === before) continue;
        if (await evaluate(composerReady)) {
          current = '/app';
          delete observed.pendingPath;
          observed.cleanup = 'deleted';
          audit({ gone: path });
          return;
        }
        // Allow one delayed recheck if Gemini loaded the conversation before deletion propagated.
        if (i === 59 && await evaluate(p => location.pathname === p, path)) {
          before = await evaluate(() => performance.timeOrigin);
          await navigate(path, 'recheck');
        }
      }
      throw new Error('Deletion could not be verified.');
    }
    let path, silentUntil;
    try {
      await admit(signal, () => visit(signal, async () => {
        stage = 'composer';
        page ??= await open(signal);
        signal.throwIfAborted();
        if (current !== '/app') await navigate('/app', 'composer');
        for (let i = 0; i < 120; i++) {
          await wait(500, signal);
          if (!await evaluate(composerReady)) continue;
          signal.throwIfAborted();
          if (attachments) {
            stage = 'upload';
            const prepared = await evaluate(chatTurn, '', 100, deadline, false, {...selection,marker,prepareOnly:true});
            if (!prepared?.ready) throw new Error(prepared?.error || 'Upload composer unavailable.');
            await upload(page, attachments, signal);
          }
          stage = 'submit';
          current = undefined;
          let result;
          try {
            result = await evaluate(chatTurn, marker + '\n' + prompt, maxOutputChars,
              deadline, rawCode, { ...selection, marker });
          } catch (error) {
            admit.block();
            throw error;
          }
          if (!/^\/app\/[a-z0-9]+$/i.test(result?.path)) {
            if (!result?.error?.includes('Nothing sent.')) admit.block();
            throw new Error(result?.error || 'Chat URL unavailable. Cleanup unconfirmed.');
          }
          current = path = observed.pendingPath = result.path;
          silentUntil = result.progressed ? Infinity : (result.submitted ?? Date.now()) + 300000;
          audit({ path, marker });
          Object.assign(observed, result.timing);
          return;
        }
        if (await evaluate(signInRequired)) throw new Error('Google sign-in required in the dedicated profile. Nothing sent.');
        throw new Error('Regular composer unavailable. No sign-in prompt confirmed. Nothing sent.');
      }));

      stage = 'collect';
      // Give the next submission a turn. Once back, poll the DOM in place.
      await wait(2000, signal);
      return await visit(signal, async () => {
        if (current !== path) await navigate(path, 'collect');
        for (;;) {
          await wait(500, signal);
          const result = await evaluate(readOwned, path, marker, rawCode, maxOutputChars);
          if (result?.progressed) silentUntil = Infinity;
          if (!result || result.progressed) {
            if (Date.now() >= silentUntil) throw new Error('Chat received no response or thinking update for five minutes. Already submitted.');
            continue;
          }
          if (result.error === 'Conversation changed') throw new Error(result.error);
          await cleanup(AbortSignal.any([AbortSignal.timeout(90000), ...(stop ? [stop] : [])]));
          stage = 'answer';
          if (result.error) throw new Error(result.error);
          const service = /^(I seem to be encountering an error|I encountered an error|I'm having a hard time fulfilling)/i.test(result.text);
          if (service) {
            audit({ serviceError: true });
            throw new Error('Gemini service error. No automatic retry or account switch.');
          }
          return result.text;
        }
      });
    } catch (error) {
      audit({ failure: stage });
      if (stage === 'collect' && observed.pendingPath && !stop?.aborted) {
        const token = AbortSignal.any([AbortSignal.timeout(30000), ...(stop ? [stop] : [])]);
        await visit(token, () => cleanup(token)).catch(() => audit({ failure: stage }));
      }
      throw error;
    }
  };
}
