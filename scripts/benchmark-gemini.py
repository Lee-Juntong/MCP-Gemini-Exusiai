"""Live Windows benchmark. Only the two fixed, public source files are shared."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import psutil

SCRIPTS = Path(__file__).resolve().parent
FILES = ['gemini-output.mjs', 'gemini-output.test.mjs']
TASK = ('Extend truncate(text,maxChars,marker) with optional string marker defaulting to the existing ellipsis. '
        'Leave fitting text unchanged. For overflow use the longest prefix plus marker; if marker is too long '
        'use only its longest fitting prefix. Never split surrogate pairs. Empty marker allowed. '
        'Keep existing tests and add tests for empty, custom and oversized emoji markers in the test file.')


def sample(root, stop, peaks):
    while not stop.is_set():
        usage = dict(host=0, bridge=0, edge=0)
        try:
            for p in [root, *root.children(recursive=True)]:
                try:
                    name = p.name().lower()
                    key = 'host'
                    if name == 'msedge.exe':
                        key = 'edge'
                    elif name == 'node.exe' and any('gemini-edge-mcp.mjs' in a for a in p.cmdline()):
                        key = 'bridge'
                    usage[key] += p.memory_info().rss
                except psutil.Error:
                    pass
        except psutil.Error:
            break
        usage['combined'] = sum(usage.values())
        for key, n in usage.items():
            peaks[key] = max(peaks.get(key, 0), round(n / 1048576, 2))
        stop.wait(.2)


PROOF = ('Prove for positive integers a,b that if ab+1 divides a^2+b^2, '
         'the quotient is a perfect square. Give a complete descent proof including signs and boundary cases in under 1500 characters. Use plain ASCII.')


SHORT_PROOF = ('Prove that any n+1 distinct integers from 1 through 2n include a pair where one divides the other. '
               'Give a sharpness example for n integers. Use plain ASCII, under 700 characters.')


def run(host, mode):
    folder = Path(tempfile.mkdtemp(prefix='gemini-pair-'))
    print(folder, flush=True)
    for name in FILES:
        shutil.copyfile(SCRIPTS / name, folder / name)
    tool = 'gemini_run' if mode.endswith('proof') else 'gemini_' + mode
    instruction = ('Use the gemini_edge MCP server. Call ' + tool + ' exactly once. '
                   'Edit only gemini-output.mjs and gemini-output.test.mjs in this current directory. '
                   'Do not run tests or execute generated code. If MCP fails do not edit. '
                   'On failure return only a short error. ')
    if mode == 'workspace':
        instruction += ('Use folder "." and files ["gemini-output.mjs","gemini-output.test.mjs"], '
                        'apply true, trace true. Omit routing overrides. Send the exact task as prompt. Do not independently read or edit. Return tool output verbatim. ')
    else:
        instruction += ('Both files are provided below. Include their full text and the task in the prompt, '
                        'request a concise solution, set timeout_ms to 300000 and max_output_chars to 8000. '
                        'Do not use local file tools. Apply the suggestions in your final response as ONLY a JSON '
                        'array of two strings containing complete updated source then test text. The benchmark saves them. ')
    prompt = instruction + 'Task: ' + TASK
    if mode in ('proof', 'short-proof'):
        prompt = ('Call gemini_edge gemini_run exactly once with only trace true and the following exact prompt. '
                  'Return the tool output verbatim including the UI line. Do nothing else. Prompt: ' +
                  (PROOF if mode == 'proof' else SHORT_PROOF))
    if mode == 'run':
        prompt += ''.join('\n' + n + '\n' + (folder/n).read_text(encoding='utf8') for n in FILES)
    if host == 'codex':
        cmd = [shutil.which('codex.exe'), 'exec', '--json', '--ephemeral', '--skip-git-repo-check',
               '--sandbox', 'workspace-write', '--ignore-user-config', '--disable', 'plugins', '--disable', 'apps',
               '-c', 'model_reasoning_effort="low"', '-c', 'web_search="disabled"',
               '-c', 'mcp_servers.gemini_edge.command="node"',
               '-c', 'mcp_servers.gemini_edge.args=' + json.dumps([str(SCRIPTS / 'gemini-edge-mcp.mjs')]),
               '-c', 'mcp_servers.gemini_edge.cwd=' + json.dumps(str(folder)),
               '-c', 'mcp_servers.gemini_edge.env.GEMINI_WORKSPACE_ROOT=' + json.dumps(str(folder)),
               '-c', 'mcp_servers.gemini_edge.tool_timeout_sec=315',
               '-c', f'mcp_servers.gemini_edge.tools.{tool}.approval_mode="approve"', prompt]
    else:
        cmd = [shutil.which('agy.exe'), '--settings', json.dumps({'permissions': {'allow': [f'mcp(gemini_edge/{tool})']}}),
               '--mode', 'accept-edits', '--output-format', 'stream-json', '--print', prompt]
    start = time.monotonic()
    stop = threading.Event()
    peaks = {}
    with subprocess.Popen(cmd, cwd=folder, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, env=dict(os.environ, GEMINI_WORKSPACE_ROOT=str(folder))) as proc:
        monitor = threading.Thread(target=sample, args=(psutil.Process(proc.pid), stop, peaks))
        monitor.start()
        try:
            out, err = proc.communicate(timeout=420)
        except subprocess.TimeoutExpired:
            proc.kill()
            out, err = proc.communicate()
        finally:
            stop.set()
            monitor.join()
    data = dict(host=host, mode=mode, seconds=round(time.monotonic()-start, 2),
                peak_MiB=peaks, exit=proc.returncode, calls=0, changed=[
                    n for n in FILES if (folder/n).read_bytes() != (SCRIPTS/n).read_bytes()])
    final = ''
    for line in out.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        i = event.get('item', {})
        if event.get('type') == 'turn.completed':
            data['usage'] = event['usage']
        if event.get('type') == 'item.completed':
            if i.get('type') == 'command_execution' and i.get('exit_code'):
                data['command_error'] = i.get('aggregated_output','')[:240]
            if i.get('type') == 'mcp_tool_call' and i.get('tool') == tool:
                data['calls'] += 1
                data['mcp'] = str(i.get('result') or i.get('error'))[:2400 if mode.endswith('proof') else 240]
                data['auto'] = not set(i.get('arguments') or {}) & {'account','mode','effort','strategy','model'}
            if i.get('type') == 'agent_message':
                final = i['text']
        s = event.get('step_update', {})
        if s.get('tool_name') == 'call_mcp_tool' and s.get('state') == 'DONE' and tool in str(s):
            data['calls'] += 1
            data['mcp'] = str(s['tool_info'].get('output'))[:2400 if mode.endswith('proof') else 240]
        if event.get('event') == 'result':
            data['usage'] = event['result'].get('usage')
            final = event['result'].get('response','')
    if mode == 'run' and not proc.returncode:
        try:
            sources = json.loads(final.strip().removeprefix('```json').removesuffix('```'))
            if (isinstance(sources, list) and len(sources) == 2
                    and all(isinstance(x, str) and 0 < len(x) <= 16000 for x in sources)):
                for name, source in zip(FILES, sources):
                    with (folder/name).open('r+b') as target:
                        if target.read() != (SCRIPTS/name).read_bytes():
                            raise RuntimeError('Fixture changed')
                        target.seek(0)
                        target.write(source.encode('utf8'))
                        target.truncate()
                data['changed'] = [n for n in FILES if (folder/n).read_bytes() != (SCRIPTS/n).read_bytes()]
                final = 'Saved host output'
        except ValueError:
            pass
    data['message'] = final[:2000 if mode.endswith('proof') and not data['calls'] else 190]
    data['seconds'] = round(time.monotonic()-start, 2)
    if err and (not data['calls'] or proc.returncode):
        data['diagnostic'] = err.decode(errors='replace')[-320:]
    print(json.dumps(data), flush=True)


if __name__ == '__main__':
    host, mode = sys.argv[1:]
    if host not in ('codex', 'agy') or mode not in ('run', 'workspace', 'proof', 'short-proof'):
        raise SystemExit('Expected codex|agy run|workspace|proof|short-proof')
    run(host, mode)
