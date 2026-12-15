import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const js = /\.[cm]?js$/i;
const test = /\.(test|spec)\.[cm]?js$/i;

// No project scripts, caller-supplied arguments, inherited secrets or package discovery.
async function run(dir, args, signal) {
  signal.throwIfAborted();
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      '--permission', '--allow-fs-read=' + dir, '--max-old-space-size=96', ...args,
    ], {
      cwd: dir, env: {}, windowsHide: true, signal, timeout: 10000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '', overflow = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (out.length + chunk.length > 65536) {
        overflow = true;
        child.kill();
      } else out += chunk;
    });
    child.once('error', reject);
    child.once('close', code => resolve({ ok: code === 0 && !overflow, out }));
  });
  signal.throwIfAborted();
  return result;
}

// Input names come from the workspace allowlist. Copy only the bounded snapshot.
export async function verify(files, { tests = false, reference, signal = new AbortController().signal } = {}) {
  const sources = files.filter(f => js.test(f.name));
  const suites = sources.filter(f => test.test(f.name));
  if (!sources.length && !tests) return 'No JS checks';
  if (tests && !suites.length) throw new Error('Include a .test or .spec JavaScript file.');
  if (!process.allowedNodeEnvironmentFlags.has('--allow-net')) {
    throw new Error('Verification requires Node with network permissions support.');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-check-'));
  try {
    for (const { name, bytes } of files) {
      const full = path.resolve(dir, name);
      if (!full.startsWith(dir + path.sep) || name.includes(':') ||
          name.split(/[\\/]/).some(p => !p || p.startsWith('.'))) throw new Error('Invalid check path.');
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, bytes, { flag: 'wx' });
    }
    for (const { name } of sources) {
      if (!(await run(dir, ['--check', path.join(dir, name)], signal)).ok) {
        throw new Error('Syntax check failed for ' + name);
      }
    }
    const summary = ['Syntax ' + sources.length + '/' + files.length];
    if (tests) {
      const result = await run(dir, ['--test', '--test-isolation=none', '--test-reporter=tap',
        ...suites.map(f => './' + f.name.replaceAll('\\', '/'))], signal);
      const count = Number(result.out.match(/^# tests (\d+)\r?$/m)?.[1]);
      const passed = Number(result.out.match(/^# pass (\d+)\r?$/m)?.[1]);
      if (!result.ok || !count || passed !== count) {
        throw new Error('Tests failed, skipped or incomplete' + (count ? ' (' + passed + '/' + count + ')' : ''));
      }
      summary.push('tests ' + passed + '/' + count);
    }
    if (reference) {
      const result = await run(dir, ['--input-type=module', '--eval', reference], signal);
      if (!result.ok || result.out.trim() !== '630 reference checks passed') throw new Error('Reference checks failed');
      summary.push('reference 630/630');
    }
    return summary.join(', ');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
