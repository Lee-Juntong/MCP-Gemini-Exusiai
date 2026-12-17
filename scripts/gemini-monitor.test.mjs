import test from 'node:test';
import assert from 'node:assert/strict';
import {taskMonitor} from './gemini-monitor.mjs';

function fixture(t,check) {
  const record={state:'running',next:0,deadline:Number.MAX_SAFE_INTEGER};
  const events=[];
  let calls=0;
  const monitor=taskMonitor({load:()=>record},async()=>{
    await check(record,++calls);
  },(...args)=>events.push(args),{retryMs:1});
  t.after(()=>monitor.close());
  return {monitor,record,events,count:()=>calls};
}
const signal=()=>new AbortController().signal;

test('one automatic monitor, two waiters and one subscribed update',async t=>{
  const {monitor,events,count}=fixture(t,(record,n)=>{
    if(n===1)throw new Error('Dedicated Edge profile busy');
    if(n===3)record.state='complete';
  });
  monitor.watch('x');
  monitor.watch('x',true);
  await Promise.all([monitor.wait('x',signal()),monitor.wait('x',signal())]);
  monitor.refresh('x');
  assert.equal(count(),3);
  assert.deepEqual(events,[['x','complete']]);
});

test('unsubscribe suppresses events, cancellation wakes waiter without another visit',async t=>{
  const {monitor,record,events,count}=fixture(t,()=>assert.fail());
  monitor.watch('x',true);
  monitor.unsubscribe('x');
  const wait=monitor.wait('x',signal());
  record.state='cancelled';
  monitor.refresh('x');
  await wait;
  assert.equal(count(),0);
  assert.deepEqual(events,[]);
});

test('a failed ownership check pauses monitoring and leaves the job recoverable',async t=>{
  const {monitor,record,events}=fixture(t,()=>{throw new Error('ownership changed')});
  monitor.watch('x',true);
  await assert.rejects(monitor.wait('x',signal()),/ownership/);
  assert.equal(monitor.status('x'),'paused');
  assert.equal(record.state,'running');
  assert.deepEqual(events,[['x','paused']]);
});

test('disconnection releases timers, late subscribers learn about completion',async t=>{
  const {monitor,record,events}=fixture(t,()=>assert.fail());
  record.state='complete';
  monitor.watch('x',true);
  assert.deepEqual(events,[['x','complete']]);
  record.state='running';
  const waiting=monitor.wait('x',signal());
  monitor.close();
  await assert.rejects(waiting,/disconnected/);
});

test('stdio wait recovers a saved Task and returns its result without client polling', async t=>{
  const {spawn}=await import('node:child_process');
  const {createInterface}=await import('node:readline');
  const {once}=await import('node:events');
  const {randomUUID}=await import('node:crypto');
  const {taskStore}=await import('./gemini-tasks.mjs');
  const fs=await import('node:fs');
  const path=await import('node:path');
  const os=await import('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'monitor-'));
  const store=taskStore('prompt-only',path.join(dir,'GeminiEdgeMCP','tasks-v1'));
  const id=randomUUID();
  const record={path:'/app/abc',state:'running',deadline:Number.MAX_SAFE_INTEGER,next:Date.now()+750};
  store.save(id,record);
  const child=spawn(process.execPath,['scripts/gemini-edge-mcp.mjs'],{
    env:{...process.env,LOCALAPPDATA:dir,GEMINI_WORKSPACE_ROOT:'',GEMINI_ASYNC:'1'}
  });
  t.after(()=>{child.kill();fs.rmSync(dir,{recursive:true,force:true});});
  const lines=createInterface({input:child.stdout});
  const response=once(lines,'line',{signal:AbortSignal.timeout(4000)});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'gemini_job',arguments:{id,action:'wait'}}})+'\n');
  await new Promise(resolve=>setTimeout(resolve,300));
  store.save(id,{...record,state:'complete',updated:Date.now(),answer:'verified',cleanup:'delete-requested'});
  assert.equal(JSON.parse((await response)[0]).result.content[0].text,'verified');
  child.stdin.end();
});
