import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {completionTracker} from './claude-gemini.mjs';

const result={type:'result'};
const event=(task_id,subtype='task_started',status='completed')=>({type:'system',task_id,subtype,status});

test('Claude waits for all notifications and a final result',()=>{
  const track=completionTracker();
  track(event('a'));
  track(event('b'));
  assert.equal(track(result),undefined);
  track(event('b','task_notification'));
  track(event('b','task_notification'));
  track(event('unknown','task_notification'));
  assert.equal(track(result),undefined);
  assert.equal(track(event('a','task_notification')),undefined);
  assert.deepEqual(track(result),{error:false});
});

test('Claude surfaces task failures and terminal errors',()=>{
  const track=completionTracker();
  track(event('a'));
  track(event('a','task_notification','failed'));
  assert.deepEqual(track(result),{error:true});
  track(event('b'));
  assert.deepEqual(track({...result,is_error:true}),{error:true});
  assert.deepEqual(completionTracker()(result),{error:false});
});

test('host-specific delivery guidance and fallback are scoped to the registration',()=>{
  const server=fileURLToPath(new URL('./gemini-edge-mcp.mjs',import.meta.url));
  for (const [host,pattern] of [['codex',/yield_control/],['claude',/backgrounds/],['antigravity',/gemini_wait once/]]) {
    const config=spawnSync(process.execPath,[server,'--'+host+'-config',process.cwd()],{encoding:'utf8'});
    assert.equal(config.status,0);
    const env=host==='codex'
      ? Object.fromEntries([...config.stdout.matchAll(/^(GEMINI_\w+) = "(.*)"$/gm)].map(([,key,v])=>[key,v]))
      : JSON.parse(config.stdout).mcpServers.gemini_edge.env;
    const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{}})+'\n';
    const init=spawnSync(process.execPath,[server,'--staging-root',process.cwd()],{
      env:{...process.env,GEMINI_DELIVERY:'',GEMINI_DESKTOP:'',...env},encoding:'utf8',input});
    const {instructions}=JSON.parse(init.stdout).result;
    assert.match(instructions,pattern);
    if (host!=='codex') assert.doesNotMatch(instructions,/yield_control/);
  }
});
