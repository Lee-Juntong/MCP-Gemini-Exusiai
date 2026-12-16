import { setTimeout as sleep } from 'node:timers/promises';
import { chatTurn } from './gemini-turn.mjs';

export async function removeOwned(path,marker) {
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const owned=()=>location.origin==='https://gemini.google.com'&&location.pathname===path&&document.querySelectorAll('user-query').length===1&&document.querySelector('user-query').textContent.includes(marker)&&!document.querySelector('button.stop-button');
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
  if (responses.length !== 1 || document.querySelector('button.stop-button,button[aria-label^="Stop" i]')) return;
  const reply = responses[0];
  if (!reply.querySelector('button[aria-label="Good response"],button[aria-label="Redo"],button[aria-label="Bad response"]')) return;
  const body = reply.querySelector('message-content,.model-response-text');
  if (raw && body?.querySelectorAll('pre').length > 1) return {error:'Expected one code block.'};
  const text = (raw && body?.querySelector('pre')?.textContent || body?.innerText)?.trim();
  if (text) return {text:text.slice(0,limit+1)};
}

// Serialize only interactions with the shared tab, leaving generation on Gemini.
export function regularSession(open) {
  let page, current, tail = Promise.resolve();
  function visit(path, signal, work) {
    const task = tail.then(async () => {
      signal.throwIfAborted();
      page ??= await open(signal);
      if (current !== path || path === '/app') {
        current = undefined;
        const result = await page.command('Page.navigate',{url:'https://gemini.google.com'+path});
        if (result.errorText) throw new Error('Navigation failed');
        current = path;
      }
      return work(async (fn,...args) => page.evaluate('('+fn+')(...'+JSON.stringify(args)+')'));
    });
    tail = task.catch(() => {});
    return task;
  }
  return async ({signal, selection, prompt, maxOutputChars, rawCode, observed, timeoutMs}) => {
    const marker = 'MCP-' + crypto.randomUUID();
    const deadline = Date.now()+timeoutMs;
    const submitted = await visit('/app',signal,async evaluate => {
      for (let i=0; i<120; i++) {
        await sleep(500,undefined,{signal});
        const state = await evaluate(() => location.hostname==='www.google.com' && location.pathname.startsWith('/sorry')
          ? 'verification' : location.origin==='https://gemini.google.com' && location.pathname==='/app' && document.readyState==='complete' &&
          !!document.querySelector('.ql-editor.textarea') && !!document.querySelector('button[aria-label="Turn on temporary chat" i]'));
        if (state === 'verification') throw new Error('Google verification required. Open the dedicated profile manually. Nothing sent.');
        if (state) {
          signal.throwIfAborted();
          const result = await evaluate(chatTurn, '['+marker+']\n'+prompt,maxOutputChars,Math.min(deadline,Date.now()+90000),rawCode,{...selection,marker});
          current = result?.path;
          return result;
        }
      }
      throw new Error('Regular composer unavailable. Nothing sent.');
    });
    if (!submitted?.path || !/^\/app\/[a-z0-9]+$/i.test(submitted.path)) throw new Error(submitted?.error || 'Cleanup unconfirmed.');
    const {path,timing} = submitted;
    if (process.env.GEMINI_BENCH_AUDIT === '1') console.error(JSON.stringify({path,marker}));
    observed.pendingPath = path;
    Object.assign(observed,timing);
    let attempted = false;
    try {
      for (;;) {
        await sleep(2000,undefined,{signal});
        const answer = await visit(path,signal,async evaluate => {
          for (let i=0;i<80;i++) {
            await sleep(500,undefined,{signal});
            const result = await evaluate(readOwned,path,marker,rawCode,maxOutputChars);
            if (result) {
              if (result.error === 'Conversation changed') throw new Error(result.error);
              attempted = true;
              let deleted = await evaluate(removeOwned,path,marker);
              if (deleted === 'menu' || deleted === 'action' || deleted === 'dialog') {
                await page.command('Page.navigate',{url:'https://gemini.google.com'+path});
                for(let i=0;i<60;i++){
                  await sleep(500);
                  deleted = await evaluate(removeOwned,path,marker);
                  if (deleted !== 'guard' && deleted !== 'menu') break;
                }
              }
              current = undefined;
              if (deleted !== 'submitted') throw new Error('Delete '+deleted);
              const check = await page.command('Page.navigate',{url:'https://gemini.google.com'+path});
              if (check.errorText) throw new Error('Cannot verify deletion.');
              let gone = false;
              for(let n=0;n<120;n++){
                if (n===40 || n===80) await page.command('Page.navigate',{url:'https://gemini.google.com'+path});
                await sleep(500);
                gone = await evaluate(() => location.origin==='https://gemini.google.com' &&
                  location.pathname==='/app' && !!document.querySelector('a[href*="SignOutOptions"]') &&
                  !!document.querySelector('.ql-editor.textarea') && !document.querySelector('user-query'));
                if(gone) break;
              }
              if (!gone) throw new Error('Chat still accessible.');
              delete observed.pendingPath;
              if (process.env.GEMINI_BENCH_AUDIT === '1') console.error(JSON.stringify({gone:path}));
              return result;
            }
          }
        });
        if (answer) {
          if (answer.error) return Promise.reject(new Error(answer.error));
          return answer.text;
        }
      }
    } catch (error) {
      if (!attempted && observed.pendingPath) {
        const cleanup = AbortSignal.timeout(30000);
        await visit(path,cleanup,async evaluate => {
          for (let n=0;n<40;n++) {
            await sleep(500,undefined,{signal:cleanup});
            const state = await evaluate(removeOwned,path,marker);
            if (state === 'guard' || state === 'menu') continue;
            current = undefined;
            break;
          }
        }).catch(() => {});
      }
      throw new Error(error.message+' Cleanup unconfirmed for '+path);
    }
  };
}
