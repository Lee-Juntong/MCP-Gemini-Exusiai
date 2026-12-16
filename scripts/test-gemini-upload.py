"""Optional live attachment smoke test. Uploads only generated harmless fixtures."""
import json, os, subprocess, tempfile, zipfile, sys
from pathlib import Path
temporary=tempfile.TemporaryDirectory(prefix='gemini-upload-smoke-')
root=Path(temporary.name)
(root/'task').mkdir()
(root/'task'/'note.txt').write_text('Upload smoke test. The secret test value is 314159.\n',encoding='utf8')
with zipfile.ZipFile(root/'task'/'note.zip','w') as z:
    z.write(root/'task'/'note.txt','note.txt')
name='note.zip' if '--zip' in sys.argv else 'note.txt'
args=dict(prompt='Read the attached file. Reply with its secret test value only.',folder='task',
          attachments=[name],model='neon',account='primary',mode='chat',effort='low',trace=True,timeout_ms=300000)
env=dict(os.environ,GEMINI_ASYNC='1',GEMINI_CHAT_POLICY='' if '--temporary' in sys.argv else 'delete',GEMINI_VERIFY_DELETION='0')
server=Path(__file__).with_name('gemini-edge-mcp.mjs')
request=dict(jsonrpc='2.0',id=1,method='tools/call',params=dict(name='gemini_run',arguments=args))
try:
    run=subprocess.run(['node',str(server),'--staging-root',str(root)],input=json.dumps(request)+'\n',
                       text=True,capture_output=True,env=env,timeout=340,encoding='utf8')
    print(run.stdout)
    print(run.stderr[:400])
    response=json.loads(run.stdout)['result']
    assert not response.get('isError'), 'Upload tool failed'
    assert '314159' in response['content'][0]['text'], 'Attachment contents not confirmed'
finally:
    temporary.cleanup()
