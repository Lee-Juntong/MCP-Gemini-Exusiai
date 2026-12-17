import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {sharedBrowser,activeEndpoint} from './gemini-shared.mjs';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lease-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'gemini-mcp-leases.json');
  const port=path.join(dir,'DevToolsActivePort');
  const stats={launches:0,joins:0,stops:0};
  let child;
  const edge={
    disconnect(){},
    async stop(){
      stats.stops++;
      const exit=once(child,'exit');
      child.kill();
      await exit;
    },
  };
  const open=()=>sharedBrowser(dir,AbortSignal.timeout(5000),{
    async launch(){
      stats.launches++;
      child=spawn(process.execPath,['-e','process.stdin.resume()']);
      t.after(()=>child.kill());
      fs.writeFileSync(port,'9222\r\n/devtools/browser/'+randomUUID());
      return {...edge,pid:child.pid,url:activeEndpoint(dir)};
    },
    async attach(){stats.joins++;return edge},
  });
  return {open,stats,file,port};
}

test('overlapping clients share one browser and only the last release stops it',async t=>{
  const {open,stats,file}=fixture(t);
  const [a,b,c]=await Promise.all([open(),open(),open()]);
  assert.deepEqual(stats,{launches:1,joins:2,stops:0});
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/devtools|ws:/);
  await a.stop();
  await a.stop();
  await b.stop();
  assert.equal(stats.stops,0);
  await c.stop();
  assert.equal(stats.stops,1);
  assert.equal(fs.existsSync(file),false);
});

test('a changed or malformed debugger endpoint never receives a client',async t=>{
  const {open,stats,port}=fixture(t);
  const a=await open();
  fs.writeFileSync(port,'9223\n/devtools/browser/'+randomUUID());
  await assert.rejects(open(),/identity changed/);
  fs.writeFileSync(port,'9222\n/devtools/page/'+randomUUID());
  await assert.rejects(open(),/Invalid dedicated/);
  assert.equal(stats.joins,0);
  await a.stop();
});
