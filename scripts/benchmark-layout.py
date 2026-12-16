"""Live Windows test. Run only with a dedicated, signed-in primary profile."""
import json, os, re, statistics, subprocess, tempfile, threading, time
from collections import Counter
from pathlib import Path
import psutil
import tiktoken

enc = tiktoken.get_encoding('o200k_base')
server = Path(__file__).with_name('gemini-edge-mcp.mjs')
directory = Path(tempfile.mkdtemp(prefix='gemini-layout-'))
print(directory, flush=True)


def batch(layout, n):
    env = dict(os.environ, GEMINI_CHAT_POLICY='delete', GEMINI_REGULAR_LAYOUT=layout,
               GEMINI_VERIFY_DELETION=os.environ.get('GEMINI_VERIFY_DELETION', '0'),
               GEMINI_MAX_TURNS='15', GEMINI_MAX_TABS=str(n), GEMINI_BENCH_AUDIT='1')
    audit = directory / f'{layout}-{n}.log'
    peak = [0, 0]
    done = threading.Event()
    requests = []
    expected = {}
    for i in range(1, n+1):
        prompt = f'Reply only with the decimal integer equal to {100+i} times 17.'
        args = dict(prompt=prompt, mode='chat', effort='low', model='neon', account='primary',
                    timeout_ms=900000, trace=True)
        expected[i] = str((100+i)*17)
        requests.append(json.dumps(dict(jsonrpc='2.0', id=i, method='tools/call',
                            params=dict(name='gemini_run', arguments=args)), separators=(',', ':')))
    with audit.open('w') as log, subprocess.Popen(['node', str(server)], env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True, encoding='utf8') as p:
        root = psutil.Process(p.pid)

        def sample():
            while not done.is_set():
                try:
                    total = 0
                    for c in root.children(recursive=True):
                        try:
                            if c.name().lower() == 'msedge.exe':
                                total += c.memory_info().rss
                        except psutil.Error:
                            pass
                    peak[0] = max(peak[0], total)
                    peak[1] = max(peak[1], root.memory_info().rss)
                except psutil.Error:
                    break
                done.wait(.2)

        monitor = threading.Thread(target=sample, daemon=True)
        monitor.start()
        start = time.monotonic()
        p.stdin.write('\n'.join(requests)+'\n')
        p.stdin.flush()
        latencies, replies, correct, numeric = [], [], 0, 0
        challenge = False
        completed = mentions = 0
        outcomes = Counter()
        for line in p.stdout:
            latencies.append(round(time.monotonic()-start, 2))
            replies.append(line.strip())
            with (directory / f'{layout}-{n}-replies.jsonl').open('a', encoding='utf8') as raw:
                print(line.strip(), file=raw)
            r = json.loads(line)
            answer = r.get('result',{}).get('content',[{'text':'error'}])[0]['text']
            challenge |= answer.startswith('Google verification required.')
            value = expected.pop(r['id'])
            valid = answer.startswith('[ui neon low chat') and (' deleted]\n' in answer or ' delete-requested]\n' in answer)
            completed += valid
            body = answer.split('\n',1)[1].strip() if valid else ''
            mentions += bool(re.search(r'(?<!\d)' + value + r'(?!\d)', body))
            numeric += body.split('\n')[0].strip() == value
            ok = body == value
            correct += ok
            outcomes['exact' if ok else 'service_error' if 'Gemini service error.' in answer else
                     'tool_error' if not valid else 'other_numeric_text' if re.search(r'\d', body)
                     else 'non_numeric_text'] += 1
            if not valid:
                print('mismatch', layout, n, r['id'], answer.split(' Cleanup')[0][:70], flush=True)
            if len(replies) == n:
                break
        p.stdin.close()
        p.wait(timeout=20)
        done.set()
        monitor.join()
    # Keep answers private for correctness review. Never publish raw chat URLs or markers.
    (directory / f'{layout}-{n}-replies.jsonl').write_text('\n'.join(replies), encoding='utf8')
    audit_rows = [json.loads(line) for line in audit.read_text().splitlines() if line.startswith('{')]
    paths = {r['path'] for r in audit_rows if 'path' in r}
    deleted = {r['gone'] for r in audit_rows if 'gone' in r}
    requested = {r['deleteRequested'] for r in audit_rows if 'deleteRequested' in r}
    challenge |= any(r.get('verification') for r in audit_rows)
    navigation = Counter(r['navigation'] for r in audit_rows if 'navigation' in r)
    failures = Counter(r['failure'] for r in audit_rows if 'failure' in r)
    tabs = peak_tabs = outstanding = peak_chats = 0
    for event in audit_rows:
        tabs += (event.get('tab') == 'open') - (event.get('tab') == 'close')
        peak_tabs = max(tabs, peak_tabs)
        outstanding += ('path' in event) - ('deleteRequested' in event)
        peak_chats = max(outstanding, peak_chats)
    row = dict(layout=layout, jobs=n, correct=correct, numeric=numeric, mentions=mentions, created=len(paths), deleted=len(paths & deleted),
               document_navigations=sum(bool(r.get('documentNavigation')) for r in audit_rows),
               same_document_navigations=sum(bool(r.get('sameDocumentNavigation')) for r in audit_rows),
               submission_failure=sum(r.get('failure') == 'submit' for r in audit_rows) > 0 and len(paths) < n,
               service_errors=sum(bool(r.get('serviceError')) for r in audit_rows),
               outcomes=outcomes, navigations=sum(navigation.values()), by_stage=navigation, failures=failures, verification=challenge,
               peak_tabs=peak_tabs, peak_open_chats=peak_chats, completed=completed, delete_requested=len(paths & requested),
               deletion_verification=os.environ.get('GEMINI_VERIFY_DELETION') == '1',
               edge_mib=round(peak[0]/2**20,1), node_mib=round(peak[1]/2**20,1),
               median_s=round(statistics.median(latencies),2) if len(latencies)==n else None,
               batch_s=max(latencies) if len(latencies)==n else None,
               tokens=sum(len(enc.encode_ordinary(x)) for x in requests+replies), seconds=latencies)
    print(json.dumps(row), flush=True)
    with (directory/'results.jsonl').open('a') as f:
        print(json.dumps(row),file=f)
    if challenge:
        raise SystemExit('Google verification required. Stop and verify manually before a new batch.')
    cleanup = deleted if os.environ.get('GEMINI_VERIFY_DELETION') == '1' else requested
    if paths != cleanup or len(paths) != n or completed != n or len(replies) != n:
        raise SystemExit('Check audit before continuing.')


if __name__ == '__main__':
    import sys
    for i, n in enumerate([1,5,10,15]):
        for layout in (['single','multi'] if i%2==0 else ['multi','single']):
            if len(sys.argv)==1 or f'{layout}-{n}' in sys.argv[1:]:
                batch(layout,n)
