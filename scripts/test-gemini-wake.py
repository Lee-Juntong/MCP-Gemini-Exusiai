import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace
import uuid

wake = runpy.run_path(str(Path(__file__).with_name('gemini-wake.py')))


class WakeTests(unittest.TestCase):
    def test_invalid_session_never_launches(self):
        with patch('shutil.which', return_value='cli'), patch('subprocess.run') as run:
            with self.assertRaises(ValueError):
                wake['harness']('agy', '.', 'fetch', '--last')
            run.assert_not_called()

    def test_exact_session_and_one_fetch(self):
        for host in ('codex', 'agy'):
            sid = str(uuid.uuid4())
            if host == 'codex':
                events = [dict(type='thread.started', thread_id=sid),
                          dict(type='item.completed', item=dict(type='mcp_tool_call', tool='gemini_job')),
                          dict(type='item.completed', item=dict(type='agent_message', text='answer'))]
            else:
                events = [dict(event='init', conversation_id=sid),
                          dict(step_update=dict(tool_name='call_mcp_tool', state='DONE', name='gemini_job')),
                          dict(event='result', result=dict(conversation_id=sid, response='answer'))]
            output = SimpleNamespace(returncode=0, stdout='\n'.join(map(json.dumps, events)), stderr='')
            with patch('shutil.which', return_value='cli'), patch('subprocess.run', return_value=output) as run:
                self.assertEqual(wake['harness'](host, '.', 'fetch', sid), (sid, 'answer'))
                command = run.call_args.args[0]
                self.assertIn(sid, command)
                self.assertNotIn('--last', command)
                self.assertNotIn('--continue', command)
                with self.assertRaisesRegex(RuntimeError, 'session ID'):
                    wake['harness'](host, '.', 'fetch', str(uuid.uuid4()))
                output.stdout = '\n'.join(map(json.dumps, [events[0],events[-1]]))
                with self.assertRaisesRegex(RuntimeError, 'one gemini_job'):
                    wake['harness'](host, '.', 'fetch', sid)


if __name__ == '__main__':
    unittest.main()
