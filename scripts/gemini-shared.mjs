import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID,createHash} from 'node:crypto';
import {acquireProfile,directoryFor} from './start-gemini-edge.mjs';

const fingerprint = url => createHash('sha256').update(url).digest('hex');
const alive = pid => {
  if (!Number.isSafeInteger(pid) || pid<=0) throw Error('Invalid Edge lease.');
  try { process.kill(pid,0); return true; }
  catch (e) { return e.code !== 'ESRCH'; }
};

// Only the lifecycle transition is serialized. No prompts, URLs or job IDs
// are stored here. Edge's own endpoint file must match the launch receipt.
export async function sharedBrowser(profile,signal,{launch,attach}) {
  const dir=directoryFor(profile);
  const file=path.join(dir,'gemini-mcp-leases.json');
  const lock=token=>acquireProfile(dir,token,75000,'gemini-lifecycle-');
  const read=()=>{
    try { return JSON.parse(fs.readFileSync(file,'utf8')); }
    catch(e) { if(e.code==='ENOENT') return; throw e; }
  };
  const save=data=>{
    const temp=file+'.'+randomUUID();
    try {
      fs.writeFileSync(temp,JSON.stringify(data),{flag:'wx',mode:0o600});
      fs.renameSync(temp,file);
    } finally { fs.rmSync(temp,{force:true}); }
  };
  const prune=data=>data.users=data.users.filter(entry=>alive(entry.pid));
  const id=randomUUID();
  const unlock=await lock(signal);
  let edge, state;
  try {
    signal.throwIfAborted();
    state=read();
    if(state && alive(state.pid)) {
      prune(state);
      const url=activeEndpoint(dir);
      if(state.identity!==fingerprint(url)) throw Error('Dedicated Edge identity changed. Nothing sent.');
      edge=await attach(url,signal);
    } else {
      const release=await acquireProfile(dir,signal,0);
      try {
        edge=await launch(signal,dir);
        state={pid:edge.pid,identity:fingerprint(edge.url),users:[]};
      } finally { release(); }
    }
    state.users.push({id,pid:process.pid});
    save(state);
  } catch(e) {
    if(edge?.pid) await edge.stop();
    else edge?.disconnect();
    throw e;
  } finally { unlock(); }
  return {endpoint:edge.endpoint,closeTab:edge.closeTab,async stop(){
    let release;
    try {
      release=await lock(AbortSignal.timeout(80000));
      const data=read();
      if(data?.identity!==state.identity || !data.users.some(user=>user.id===id)) return;
      prune(data);
      data.users=data.users.filter(user=>user.id!==id);
      if(data.users.length) return save(data);
      // A pre-upgrade process may still own the browser during a rolling upgrade.
      if(data.borrowed) return save(data);
      await edge.stop();
      // The CDP socket can close seconds before Windows releases the profile.
      for(let i=0;i<100 && alive(data.pid);i++) await delay(100);
      if(alive(data.pid)) return save(data);
      fs.rmSync(file,{force:true});
    } finally { edge.disconnect(); release?.(); }
  }};
}

export function activeEndpoint(dir) {
  const data=fs.readFileSync(path.join(dir,'DevToolsActivePort'),'utf8').trim();
  const match=/^(\d{1,5})\r?\n(\/devtools\/browser\/[a-f0-9-]{36})$/i.exec(data);
  if(!match || +match[1]<1024 || +match[1]>65535) throw Error('Invalid dedicated Edge endpoint.');
  return 'ws://127.0.0.1:'+match[1]+match[2];
}
