import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,webcrypto} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runInNewContext} from 'node:vm';
import {collectTask,taskStore,taskAction,inspectTask,fingerprint} from './gemini-tasks.mjs';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'task-store-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const id=randomUUID();
  const record={path:'/app/012345',hash:fingerprint('check file'),account:'primary',profile:'one',
    deadline:Number.MAX_SAFE_INTEGER,next:0,delay:60000,updated:Date.now(),state:'running'};
  const fresh=()=>taskStore('test',dir);
  fresh().save(id,record);
  const call=(action,visit=()=>assert.fail('Unexpected browser launch'),key='one')=>
    taskAction(fresh(),id,action,()=>key,visit,new AbortController().signal);
  return {id,record,dir,fresh,call};
}

test('restart recovers only matching profile, scope and ID, then replays cached result',async t=>{
  const {id,dir,call,fresh}=fixture(t);
  assert.equal(taskStore('other',dir).load(id),undefined);
  assert.equal(fresh().load('../wrong'),undefined);
  await assert.rejects(call('result',undefined,'other'),/profile/);
  const result=await call('result',(record,save)=>save({...record,state:'complete',answer:'secret answer',cleanup:'delete-requested'}));
  assert.equal(result.text,'secret answer');
  assert.deepEqual(await call('result'),result);
  const [name]=fs.readdirSync(dir);
  assert.ok(!name.includes(id));
  const data=fs.readFileSync(path.join(dir,name));
  assert.ok(!data.includes('secret answer')&&!data.includes('/app/'));
  data[30]^=1;
  fs.writeFileSync(path.join(dir,name),data);
  assert.throws(()=>fresh().load(id),/authenticate/);
});
test('cancel, deadline and early polls do not open Edge',async t=>{
  const {id,record,call,fresh}=fixture(t);
  fresh().save(id,{...record,next:Date.now()+60000});
  assert.equal((await call('status')).text,'running');
  assert.equal((await call('cancel')).text,'cancelled');
  assert.equal((await call('result')).isError,true);
  fresh().save(id,{...record,deadline:1});
  assert.equal((await call('status')).text,'failed');
});
test('only one collector can visit a pending Task',async t=>{
  const {call}=fixture(t);
  const hold=Promise.withResolvers(), started=Promise.withResolvers();
  const first=call('result',()=>{started.resolve();return hold.promise});
  await started.promise;
  try { await assert.rejects(call('result'),/busy/); }
  finally { hold.resolve();await first; }
});
test('serialized recovery checks ownership and completion before returning text',async()=>{
  const location={origin:'https://gemini.google.com',pathname:'/app/abc'};
  let body='Analyzing';
  const user={querySelectorAll:()=>[{textContent:'check  file'}]};
  const reply={querySelector:q=>q.includes('message-content')?{innerText:body}:{}};
  const document={querySelector:()=>null,querySelectorAll:q=>q==='user-query'?[user]:[reply]};
  const read=hash=>runInNewContext('('+inspectTask+')("/app/abc",hash,500)',{location,document,crypto:webcrypto,TextEncoder,hash});
  const hash=fingerprint('check file');
  assert.ok((await read(hash)).running);
  assert.ok((await read('wrong')).changed);
  body='Done\nTask complete.';
  assert.equal((await read(hash)).text,'Done');
  location.pathname='/app/other';
  assert.equal(await read(hash),undefined);
});

test('collector navigates only to the checkpoint and commits before requesting deletion',async t=>{
  const {call,fresh,id}=fixture(t);
  const visits=[];
  const page={
    command:async(name,{url})=>{
      assert.equal(name,'Page.navigate');
      visits.push(url);
      return {};
    },
    evaluate:async source=>{
      if(source.startsWith('(async function inspectTask')) return {text:'final',prompt:'check file'};
      assert.ok(source.startsWith('(async function removeOwned'));
      assert.equal(fresh().load(id).answer,'final');
      return 'submitted';
    }
  };
  const answer=await call('result',(record,save)=>collectTask(page,new AbortController().signal,{...record,limit:500},save));
  assert.deepEqual(visits,['https://gemini.google.com/app/012345']);
  assert.equal(answer.text,'final');
  assert.equal(fresh().load(id).cleanup,'delete-requested');
});
