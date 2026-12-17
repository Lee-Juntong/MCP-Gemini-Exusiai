// Run one Claude Code conversation. Keep stdin open through native task notifications.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';

export function completionTracker() {
  const pending = new Set();
  let error = false;
  return event => {
    if (event.type === 'system' && event.task_id) {
      if (event.subtype === 'task_started') pending.add(event.task_id);
      if (event.subtype === 'task_notification' && pending.delete(event.task_id)) {
        if (['failed','stopped','cancelled'].includes(event.status)) error = true;
      }
    }
    if (event.type !== 'result') return;
    error ||= Boolean(event.is_error);
    if (!pending.size || event.is_error) return {error};
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const index = args.indexOf('--prompt');
  if (index < 0 || index !== args.length - 2 || !args[index+1].trim() ||
      args.slice(0,index).some(arg=>/^(?:-p|--print|--(?:input|output)-format)(?:=|$)/.test(arg))) {
    throw Error('Usage: node scripts/claude-gemini.mjs [Claude options] --prompt "request"');
  }
  const child = spawn(process.platform === 'win32' ? 'claude.exe' : 'claude',
    [...args.slice(0,index),'--input-format','stream-json','--output-format','stream-json','--verbose','-p'],
    {stdio:['pipe','pipe','inherit'],windowsHide:true,env:{
      ...process.env, CLAUDE_AUTO_BACKGROUND_TASKS:'1',
      CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS:process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS || '25000',
    }});
  const track = completionTracker();
  let done = false;
  child.on('error',err=>{ console.error(err.message); process.exitCode=1; });
  child.stdin.on('error',()=>{ process.exitCode=1; });
  child.on('close',code=>{ if (!done || code) process.exitCode=code || 1; });
  // Stream stays open until Claude reports the final turn.
  child.stdin.write(JSON.stringify({type:'user',message:{role:'user',content:args[index+1]}})+'\n');
  const start = Date.now();
  for await (const line of createInterface({input:child.stdout})) {
    let event;
    try { event=JSON.parse(line); }
    catch { child.stdin.end(); throw Error('Unexpected Claude stream. Check session before retrying.'); }
    if (done) continue;
    if (event.type==='system' && ['task_started','task_notification'].includes(event.subtype))
      console.error(Math.round((Date.now()-start)/1000)+'s',event.subtype);
    if (event.type==='result' && event.result) console.log(event.result);
    const final=track(event);
    if (final) {
      done=true;
      if (final.error) process.exitCode=1;
      child.stdin.end();
    }
  }
}
