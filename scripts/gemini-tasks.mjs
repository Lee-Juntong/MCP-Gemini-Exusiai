import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { removeOwned, signInRequired } from './gemini-regular.mjs';
import { truncate } from './gemini-output.mjs';

const digest = s => createHash('sha256').update(s).digest();
export const fingerprint = s => digest(s.trim().replace(/\s+/g,' ')).toString('hex');
const valid = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const terminal = state => ['complete','failed','cancelled'].includes(state);

// The ID is a capability. Only a hash appears in filenames. Never log the ID.
export function taskStore(scope, directory = path.join(process.env.LOCALAPPDATA || os.homedir(), 'GeminiEdgeMCP','tasks-v1')) {
  const key = id => digest('key:'+scope+':'+id);
  const name = id => digest('file:'+scope+':'+id).toString('hex');
  const file = id => path.join(directory,name(id)+'.task');
  function save(id, record) {
    if (!valid(id) || !/^\/app\/[a-z0-9]+$/i.test(record.path)) throw new Error('Invalid saved Task.');
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key(id),iv);
    const body=Buffer.concat([cipher.update(JSON.stringify(record),'utf8'),cipher.final()]);
    const tmp=file(id)+'.'+randomUUID();
    try {
      fs.writeFileSync(tmp,Buffer.concat([iv,cipher.getAuthTag(),body]),{flag:'wx',mode:0o600,flush:true});
      fs.renameSync(tmp,file(id));
    } finally { fs.rmSync(tmp,{force:true}); }
  }
  function load(id) {
    if (!valid(id)) return;
    let data;
    try { data=fs.readFileSync(file(id)); }
    catch(e) { if(e.code==='ENOENT')return; throw e; }
    try {
      const cipher=createDecipheriv('aes-256-gcm',key(id),data.subarray(0,12));
      cipher.setAuthTag(data.subarray(12,28));
      const record=JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]));
      if (!/^\/app\/[a-z0-9]+$/i.test(record.path)) throw new Error();
      if (terminal(record.state) && Date.now()-record.updated>86400000) {
        fs.unlinkSync(file(id));
        return;
      }
      return record;
    } catch { throw new Error('Cannot authenticate saved Task. Nothing opened.'); }
  }
  async function locked(id,work) {
    if (!valid(id)) return;
    const lock=net.createServer(socket=>socket.destroy());
    const address=(process.platform==='win32'?'\\\\.\\pipe\\':'\0')+'gemini-job-'+name(id);
    try {
      await new Promise((resolve,reject)=>{
        lock.once('error',reject);
        lock.listen(address,resolve);
      });
    } catch(e) {
      if (['EADDRINUSE','EACCES'].includes(e.code)) throw new Error('Task collection busy. Retry with the same ID.');
      throw e;
    }
    try { return await work(load(id)); } finally { lock.close(); }
  }
  return {save,load,locked};
}

// Serialized into the isolated tab. Check ownership before reading any answer.
export async function inspectTask(path,hash,limit) {
  if (location.origin!=='https://gemini.google.com'||location.pathname!==path) return;
  const users=[...document.querySelectorAll('user-query')];
  if (!users.length) return;
  const prompt=[...users[0].querySelectorAll('.query-text-line')].map(e=>e.textContent).join(' ').trim().replace(/\s+/g,' ');
  if (!prompt) return;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(prompt));
  if ([...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('')!==hash ||
      users.slice(1).some(u=>u.textContent.trim()||u.querySelector('.query-text-line,img,video,audio,[aria-label],button')))
    return {changed:true};
  if (location.pathname!==path || document.querySelector('button.stop-button,button[aria-label^="Stop" i]')) return {running:true};
  const reply=[...document.querySelectorAll('model-response')].at(-1);
  const text=reply?.querySelector('message-content,.model-response-text')?.innerText?.trim();
  if (!text || !reply.querySelector('button[aria-label="Good response"],button[aria-label="Redo"],button[aria-label="Bad response"]')) return {running:true};
  if (/^(I seem to be encountering an error|I encountered an error|I'm having a hard time fulfilling)/i.test(text)) return {failed:true};
  if (text.split('\n').at(-1).trim()!=='Task complete.') return {running:true};
  const answer=text.slice(0,-'Task complete.'.length).trim();
  return answer ? {text:answer.slice(0,limit+1),prompt} : {running:true};
}

export async function collectTask(page,signal,record,save) {
  const evaluate=(fn,...args)=>page.evaluate('('+fn+')(...'+JSON.stringify(args)+')');
  const nav=await page.command('Page.navigate',{url:'https://gemini.google.com'+record.path});
  if (nav.errorText) throw new Error('Saved Task navigation failed. Retry the same ID.');
  let last, running=0;
  for (let i=0;i<60;i++) {
    await sleep(500,undefined,{signal});
    const state=await evaluate(inspectTask,record.path,record.hash,record.limit);
    if (!state) continue;
    if (state.changed) throw new Error('Saved Task ownership changed. No result collected or deleted.');
    if (state.failed) {
      save({...record,state:'failed',error:'Gemini service error. Task retained.'});
      return;
    }
    if (state.running) {
      last=undefined;
      if (++running>=6) {
        const delay=Math.min(300000,record.delay*2);
        save({...record,delay,next:Date.now()+delay});
        return;
      }
    } else if (last===state.text) {
      const done={...record,state:'complete',answer:truncate(state.text,record.limit),cleanup:'cleanup-unconfirmed'};
      save(done); // Commit the result before requesting any destructive UI operation.
      const status=await evaluate(removeOwned,record.path,state.prompt,true).catch(()=>null);
      if (status==='submitted') save({...done,cleanup:'delete-requested'});
      return;
    } else last=state.text;
  }
  if (await evaluate(signInRequired)) throw new Error('Sign in to the original Task profile. Retry the same ID.');
  throw new Error('Saved Task unavailable. Check the original profile. No replay or deletion.');
}

export async function taskAction(store,id,action,profileKey,visit,signal) {
  if (!['result','status','cancel'].includes(action)) throw new Error('Invalid Task action.');
  const initial=store.load(id);
  if (!initial) return;
  if (action==='result' && !terminal(initial.state)) {
    const wait=Math.min(85000,initial.next-Date.now(),initial.deadline-Date.now());
    if (wait>0) await sleep(wait,undefined,{signal});
  }
  signal.throwIfAborted();
  return store.locked(id,async record=>{
    if (!record) return;
    const save=value=>{
      store.save(id,{...value,updated:Date.now()});
      record=value;
    };
    if (!terminal(record.state)) {
      if (action==='cancel') save({...record,state:'cancelled',error:'Local collection cancelled. Remote Task may continue.'});
      else if (Date.now()>=record.deadline) save({...record,state:'failed',error:'Task deadline exceeded. Saved Task retained.'});
      else if (Date.now()>=record.next) {
        if (profileKey(record.account)!==record.profile) throw new Error('Original Task profile required.');
        await visit(record,save);
      }
    }
    if (action!=='result'||record.state==='running') return {text:record.state};
    if (record.error) return {text:record.error,isError:true};
    const trace=record.trace?'[ui '+record.model+' unset task '+record.cleanup+']\n':'';
    return {text:trace+record.answer+(record.cleanup==='delete-requested'?'':'\nTask cleanup unconfirmed.')};
  });
}
