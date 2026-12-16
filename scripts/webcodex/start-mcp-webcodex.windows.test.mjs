// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Windows scheduled-task regression coverage for start-mcp-webcodex.mjs.
 *
 * The production CLI is spawned as a real Node child process. A preload shim replaces the
 * powershell.exe boundary so the generated scripts are captured, not executed; no real
 * scheduled task or WebCodex config is touched. Captured scripts are then executed by real
 * PowerShell against mock ScheduledTasks cmdlets to prove argument quoting and uninstall scope.
 *
 * All state lives in a temp directory with spaces, quotes, curly quotes, `$`, a backtick and
 * Chinese characters. macOS plist generation and the shared quoting helpers run on every OS.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildMacPlist,
  buildWinTaskArgument,
  psLiteral,
  WIN_HEADLESS_TASK,
  WIN_PROXY_TASK,
  WIN_TASK_PATH,
} from './start-mcp-webcodex.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(testDir, 'start-mcp-webcodex.mjs');
const shimPath = path.join(testDir, 'child-process-capture.mjs');
const isWin = process.platform === 'win32';

const SPECIAL_DIR_NAME = "Web Codex $HOME 'single' ’curly’ `tick` 中文";

function parseNdjson(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

function createSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-webcodex-win-'));
  const special = path.join(root, SPECIAL_DIR_NAME);
  const home = path.join(special, 'home');
  const local = path.join(special, 'local');
  const runtime = path.join(special, 'runtime');
  for (const dir of [home, local, runtime]) fs.mkdirSync(dir, { recursive: true });

  const tokenPath = path.join(special, 'webcodex-user-token');
  fs.writeFileSync(tokenPath, 'token-value-测试\n', 'utf8');
  const envFile = path.join(special, 'webcodex.env');
  fs.writeFileSync(envFile, 'WEBCODEX_BIND=127.0.0.1:60199\n', 'utf8');
  const runnerCfg = path.join(special, 'runner.toml');
  fs.writeFileSync(runnerCfg, 'runner = true\n', 'utf8');
  fs.writeFileSync(path.join(runtime, 'webcodex-server.exe'), 'stub', 'utf8');
  fs.writeFileSync(path.join(runtime, 'webcodex-runner.exe'), 'stub', 'utf8');

  return {
    root,
    special,
    home,
    local,
    runtime,
    tokenPath,
    envFile,
    runnerCfg,
    configPath: path.join(special, 'config.json'),
  };
}

function runCli(sandbox, args, { tasks = [], captureName = `capture-${Math.random().toString(16).slice(2)}.ndjson` } = {}) {
  const captureFile = path.join(sandbox.root, captureName);
  const env = {
    ...process.env,
    USERPROFILE: sandbox.home,
    HOME: sandbox.home,
    LOCALAPPDATA: sandbox.local,
    TOKEN_PATH: sandbox.tokenPath,
    CONFIG_PATH: sandbox.configPath,
    PROXY_PORT: '39099',
    WEBCODEX_PORT: '60199',
    WEBCODEX_RUNTIME_DIR: sandbox.runtime,
    WEBCODEX_ENV_FILE: sandbox.envFile,
    WEBCODEX_RUNNER_CONFIG: sandbox.runnerCfg,
    NODE_OPTIONS: `--import=${pathToFileURL(shimPath).href}`,
    MCP_WEBCODEX_CAPTURE_FILE: captureFile,
    MCP_WEBCODEX_TASKS: JSON.stringify(tasks),
  };
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: sandbox.root,
    env,
    encoding: 'utf8',
    timeout: 60000,
  });
  return { res, captures: parseNdjson(captureFile), captureFile };
}

function findQuery(captures) {
  return captures.find(c => c.kind === 'powershell' && c.script.includes('Get-ScheduledTask') && c.script.includes('ConvertTo-Json'));
}

function findRegistration(captures) {
  return captures.find(c => c.kind === 'powershell' && c.script.includes('Register-ScheduledTask'));
}

function extractTaskArgument(script) {
  const match = script.match(/-Argument '([^']+)'/);
  assert.ok(match, 'registration script carries a quoted -Argument');
  return match[1];
}

function decodeWinTaskArgument(argument) {
  assert.ok(argument.startsWith('-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '), 'argument prefix');
  const encoded = argument.slice(argument.indexOf('-EncodedCommand ') + '-EncodedCommand '.length);
  return Buffer.from(encoded, 'base64').toString('utf16le');
}

const psQuote = value => `'${String(value).replace(/['\u2018-\u201b]/g, ch => ch + ch)}'`;

function runGeneratedPowerShell(sandbox, script, taskStore = []) {
  const out = path.join(sandbox.root, `ps-capture-${Math.random().toString(16).slice(2)}.ndjson`);
  const taskLines = taskStore
    .map(
      task =>
        `[pscustomobject]@{ TaskPath = ${psQuote(task.TaskPath)}; TaskName = ${psQuote(task.TaskName)}; State = ${psQuote(task.State || 'Ready')} }`,
    )
    .join('\n');
  const harness = `$ErrorActionPreference = 'Stop'
$global:TaskStore = @(
${taskLines}
)
function Add-Capture {
  param([string]$Kind, [hashtable]$Data)
  $obj = [ordered]@{ kind = $Kind }
  foreach ($key in $Data.Keys) { $obj[$key] = $Data[$key] }
  ($obj | ConvertTo-Json -Compress -Depth 10) | Add-Content -LiteralPath ${psQuote(out)} -Encoding utf8
}
function Get-ScheduledTask {
  [CmdletBinding()] param([string]$TaskPath, [string]$TaskName)
  Add-Capture 'query' @{ TaskPath = $TaskPath; TaskName = $TaskName }
  foreach ($task in @($global:TaskStore)) {
    if ($task -and $task.TaskPath -eq $TaskPath -and $task.TaskName -eq $TaskName) { return [pscustomobject]$task }
  }
  return $null
}
function New-ScheduledTaskSettingsSet {
  [CmdletBinding()] param([switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, $ExecutionTimeLimit, [int]$RestartCount, $RestartInterval)
  return [pscustomobject]@{}
}
function New-ScheduledTaskTrigger {
  [CmdletBinding()] param([switch]$AtLogOn, [string]$User)
  return [pscustomobject]@{}
}
function New-ScheduledTaskAction {
  [CmdletBinding()] param([string]$Execute, [string]$Argument)
  Add-Capture 'action' @{ Execute = $Execute; Argument = $Argument }
  return [pscustomobject]@{ Execute = $Execute; Argument = $Argument }
}
function Register-ScheduledTask {
  [CmdletBinding()] param([string]$TaskPath, [string]$TaskName, $Action, $Trigger, $Settings, [switch]$Force)
  Add-Capture 'register' @{ TaskPath = $TaskPath; TaskName = $TaskName; Execute = $Action.Execute; Argument = $Action.Argument }
  return [pscustomobject]@{ TaskName = $TaskName }
}
function Start-ScheduledTask {
  [CmdletBinding()] param([string]$TaskPath, [string]$TaskName)
  Add-Capture 'start' @{ TaskPath = $TaskPath; TaskName = $TaskName }
}
function Stop-ScheduledTask {
  [CmdletBinding()] param([string]$TaskPath, [string]$TaskName)
  Add-Capture 'stop' @{ TaskPath = $TaskPath; TaskName = $TaskName }
}
function Unregister-ScheduledTask {
  [CmdletBinding(SupportsShouldProcess = $true)] param([string]$TaskPath, [string]$TaskName, [switch]$Force)
  Add-Capture 'unregister' @{ TaskPath = $TaskPath; TaskName = $TaskName }
}
`;
  const encoded = Buffer.from(`${harness}\n${script}`, 'utf16le').toString('base64');
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    timeout: 60000,
  });
  return { res, records: parseNdjson(out), out };
}

let powershellChecked = false;
let powershellOk = false;

function powershellAvailable() {
  if (!isWin) return false;
  if (powershellChecked) return powershellOk;
  powershellChecked = true;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], {
    encoding: 'utf8',
    timeout: 15000,
  });
  powershellOk = res.status === 0;
  return powershellOk;
}

function requirePowershell() {
  assert.equal(
    powershellAvailable(),
    true,
    'powershell.exe is required for Windows launcher acceptance; do not skip silently',
  );
}

test('psLiteral doubles straight and curly single quotes and preserves $, backticks and CJK', () => {
  assert.equal(psLiteral(`a'b`), `'a''b'`);
  assert.equal(psLiteral(`a’b‘c`), `'a’’b‘‘c'`);
  assert.equal(psLiteral(`$HOME \`tick\` 中文`), `'$HOME \`tick\` 中文'`);
});

test('buildWinTaskArgument round-trips an inner script with awkward paths', () => {
  const inner = `$env:WEBCODEX_RUNTIME_DIR = 'C:\\Web Codex $HOME ''q'' ’curly’ \`tick\` 中文'
& 'C:\\Program Files\\node.exe' 'D:\\repo\\start-mcp-webcodex.mjs' --headless`;
  const argument = buildWinTaskArgument(inner);
  assert.ok(argument.startsWith('-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '));
  assert.equal(decodeWinTaskArgument(argument), inner);
});

test('buildMacPlist keeps launchd structure and XML-escapes every value', () => {
  const xml = buildMacPlist({
    label: 'com.test.launcher',
    programArgs: ['/Applications/Node & Co/node', '/tmp/a b/$x.start'],
    envVars: { PATH: '/a&b:/c', WEBCODEX_RUNTIME_DIR: "/q'uote/中文" },
    outLog: '/tmp/out<1>.log',
    errLog: '/tmp/err>1<.log',
  });
  assert.match(xml, /<key>Label<\/key><string>com\.test\.launcher<\/string>/);
  assert.ok(xml.includes('<string>/Applications/Node &amp; Co/node</string>'));
  assert.ok(xml.includes('<string>/tmp/a b/$x.start</string>'));
  assert.ok(xml.includes('<key>PATH</key><string>/a&amp;b:/c</string>'));
  assert.ok(xml.includes('<string>/q&apos;uote/中文</string>'));
  assert.ok(xml.includes('<string>/tmp/out&lt;1&gt;.log</string>'));
  assert.ok(xml.includes('<string>/tmp/err&gt;1&lt;.log</string>'));
  assert.ok(xml.includes('<key>RunAtLoad</key><true/>'));
  assert.ok(xml.includes('<key>KeepAlive</key><true/>'));
});

test(
  'both install modes abort before config or task writes for Running and Queued root tasks',
  { skip: !isWin ? 'Windows-only scheduled task behavior' : false },
  () => {
    const modes = [
      { args: ['--install-headless'], task: WIN_HEADLESS_TASK },
      { args: ['--install-proxy'], task: WIN_PROXY_TASK },
    ];
    for (const mode of modes) {
      for (const state of ['Running', 'Queued']) {
        const sandbox = createSandbox();
        try {
          const { res, captures } = runCli(sandbox, mode.args, {
            tasks: [{ Name: mode.task, State: state }],
          });
          const label = `${mode.args[0]} ${state}`;
          assert.equal(res.status, 1, `${label}: exit 1 (stderr: ${res.stderr})`);
          assert.match(res.stderr, /Active Windows Scheduled Task\(s\) in \\/, `${label}: conflict message`);
          assert.match(res.stderr, new RegExp(state), `${label}: state shown`);
          assert.equal(fs.existsSync(sandbox.configPath), false, `${label}: config must not be written`);
          assert.equal(captures.length, 1, `${label}: only the pre-write query runs`);
          assert.ok(findQuery(captures), `${label}: query executed`);
          assert.equal(findRegistration(captures), undefined, `${label}: no register script`);
        } finally {
          fs.rmSync(sandbox.root, { recursive: true, force: true });
        }
      }
    }
  },
);

test(
  'generated root-task query returns only root tasks when non-root same-name tasks exist',
  { skip: !isWin ? 'Windows-only scheduled task behavior' : false },
  () => {
    const sandbox = createSandbox();
    try {
      const allTasks = [
        { TaskPath: WIN_TASK_PATH, TaskName: WIN_HEADLESS_TASK, State: 'Running' },
        { TaskPath: WIN_TASK_PATH, TaskName: WIN_PROXY_TASK, State: 'Queued' },
        { TaskPath: '\\Custom\\', TaskName: WIN_HEADLESS_TASK, State: 'Running' },
        { TaskPath: '\\Custom\\', TaskName: WIN_PROXY_TASK, State: 'Running' },
      ];
      const { captures } = runCli(sandbox, ['--install-headless', '--dry-run'], { tasks: allTasks });
      const query = findQuery(captures);
      assert.ok(query, 'query script captured');
      requirePowershell();
      const executed = runGeneratedPowerShell(sandbox, query.script, allTasks);
      assert.equal(executed.res.status, 0, executed.res.stderr);
      const parsed = JSON.parse(executed.res.stdout.replace(/^\uFEFF/, '').trim());
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      assert.deepEqual(
        rows.map(row => `${row.Name}:${row.State}`).sort(),
        [`${WIN_HEADLESS_TASK}:Running`, `${WIN_PROXY_TASK}:Queued`].sort(),
        'query returns the root task states and filters the non-root same-name tasks',
      );
      assert.ok(
        executed.records.filter(record => record.kind === 'query').every(record => record.TaskPath === WIN_TASK_PATH),
        'every Get-ScheduledTask probe used the root task path',
      );
      assert.ok(
        !executed.records.some(record => record.TaskPath === '\\Custom\\'),
        'non-root task path was never queried',
      );
      assert.equal(fs.existsSync(sandbox.configPath), false, 'dry-run must not write config');
    } finally {
      fs.rmSync(sandbox.root, { recursive: true, force: true });
    }
  },
);

test(
  'install-proxy dry-run with a Queued task warns and exits 0 without writes',
  { skip: !isWin ? 'Windows-only scheduled task behavior' : false },
  () => {
    const sandbox = createSandbox();
    try {
      const { res, captures } = runCli(sandbox, ['--install-proxy', '--dry-run'], {
        tasks: [{ Name: WIN_PROXY_TASK, State: 'Queued' }],
      });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /Warning: active Windows Scheduled Task\(s\) in \\/);
      assert.match(res.stdout, /showing preview only/);
      assert.match(res.stdout, /--- PowerShell Scheduled Task command \(dry-run\) ---/);
      assert.equal(fs.existsSync(sandbox.configPath), false, 'dry-run must not write config');
      assert.equal(captures.length, 1, 'dry-run performs only the query');
      assert.equal(findRegistration(captures), undefined, 'dry-run never registers');
    } finally {
      fs.rmSync(sandbox.root, { recursive: true, force: true });
    }
  },
);

test(
  'install-headless dry-run preserves awkward runtime, node and script paths',
  { skip: !isWin ? 'Windows-only scheduled task behavior' : false },
  () => {
    const sandbox = createSandbox();
    try {
      const { res } = runCli(sandbox, ['--install-headless', '--dry-run']);
      assert.equal(res.status, 0, res.stderr);
      const expectedRuntime = `$env:WEBCODEX_RUNTIME_DIR = ${psLiteral(sandbox.runtime)}`;
      const expectedRun = `& ${psLiteral(process.execPath)} ${psLiteral(scriptPath)} --headless`;
      assert.ok(res.stdout.includes(expectedRuntime), `preview runtime line missing: ${res.stdout}`);
      assert.ok(res.stdout.includes(expectedRun), 'preview run line missing');
      assert.equal(fs.existsSync(sandbox.configPath), false, 'dry-run must not write config');
    } finally {
      fs.rmSync(sandbox.root, { recursive: true, force: true });
    }
  },
);

test(
  'install-headless registers and starts the root task; generated PowerShell keeps paths literal',
  { skip: !isWin ? 'Windows-only scheduled task behavior' : false },
  () => {
    const sandbox = createSandbox();
    try {
      const { res, captures } = runCli(sandbox, ['--install-headless']);
      assert.equal(res.status, 0, `exit 0 (stderr: ${res.stderr})`);
      assert.ok(fs.existsSync(sandbox.configPath), 'config is written for a real install');
      const config = JSON.parse(fs.readFileSync(sandbox.configPath, 'utf8'));
      assert.equal(config.mcpServers.webcodex.type, 'streamable-http');
      assert.equal(config.mcpServers.webcodex.url, 'http://127.0.0.1:60199/mcp');
      assert.equal(config.mcpServers.webcodex.headers['X-WebCodex-MCP-Surface'], 'cli');
      assert.equal(config.mcpServers.webcodex.headers.Authorization, 'Bearer token-value-测试');

      const query = findQuery(captures);
      const registration = findRegistration(captures);
      assert.ok(query, 'query captured');
      assert.ok(registration, 'registration captured');
      assert.ok(captures.indexOf(query) < captures.indexOf(registration), 'query runs before registration');
      assert.ok(query.script.includes(`-TaskPath ${psLiteral(WIN_TASK_PATH)}`), 'query uses the root task path');
      assert.ok(query.script.includes(psQuote(WIN_HEADLESS_TASK)), 'query asks for the headless task');
      assert.ok(query.script.includes(psQuote(WIN_PROXY_TASK)), 'query asks for the proxy task');

      const argument = extractTaskArgument(registration.script);
      const inner = decodeWinTaskArgument(argument);
      const expectedInner = `$env:WEBCODEX_RUNTIME_DIR = ${psLiteral(sandbox.runtime)}
& ${psLiteral(process.execPath)} ${psLiteral(scriptPath)} --headless`;
      assert.equal(inner, expectedInner, 'encoded inner script preserved every path byte');

      requirePowershell();
      const executed = runGeneratedPowerShell(sandbox, registration.script);
      assert.equal(executed.res.status, 0, executed.res.stderr);
      const register = executed.records.find(r => r.kind === 'register');
      assert.ok(register, 'mock Register-ScheduledTask called');
      assert.equal(register.TaskPath, WIN_TASK_PATH);
      assert.equal(register.TaskName, WIN_HEADLESS_TASK);
      assert.equal(register.Execute, 'powershell.exe');
      assert.equal(register.Argument, argument);
      assert.equal(decodeWinTaskArgument(register.Argument), expectedInner);
      const start = executed.records.find(r => r.kind === 'start');
      assert.ok(start, 'mock Start-ScheduledTask called');
      assert.equal(start.TaskPath, WIN_TASK_PATH);
      assert.equal(start.TaskName, WIN_HEADLESS_TASK);
      assert.equal(executed.records.find(r => r.kind === 'query')?.TaskPath, WIN_TASK_PATH);
    } finally {
      fs.rmSync(sandbox.root, { recursive: true, force: true });
    }
  },
);

test(
  'install-proxy replaces only the root headless task and starts the proxy task',
  { skip: !isWin ? 'Windows-only scheduled task behavior' : false },
  () => {
    const sandbox = createSandbox();
    try {
      const { res, captures } = runCli(sandbox, ['--install-proxy'], {
        tasks: [{ Name: WIN_HEADLESS_TASK, State: 'Ready' }],
      });
      assert.equal(res.status, 0, res.stderr);
      const registration = findRegistration(captures);
      assert.ok(registration, 'proxy registration captured');
      const argument = extractTaskArgument(registration.script);
      const inner = decodeWinTaskArgument(argument);
      assert.equal(inner, `& ${psLiteral(process.execPath)} ${psLiteral(scriptPath)} --watch`);

      requirePowershell();
      const executed = runGeneratedPowerShell(sandbox, registration.script, [
        { TaskPath: WIN_TASK_PATH, TaskName: WIN_HEADLESS_TASK, State: 'Ready' },
      ]);
      assert.equal(executed.res.status, 0, executed.res.stderr);
      const unregister = executed.records.find(r => r.kind === 'unregister');
      assert.ok(unregister, 'existing headless task removed');
      assert.equal(unregister.TaskPath, WIN_TASK_PATH);
      assert.equal(unregister.TaskName, WIN_HEADLESS_TASK);
      const register = executed.records.find(r => r.kind === 'register');
      assert.ok(register, 'proxy registered');
      assert.equal(register.TaskPath, WIN_TASK_PATH);
      assert.equal(register.TaskName, WIN_PROXY_TASK);
      const start = executed.records.find(r => r.kind === 'start');
      assert.equal(start.TaskPath, WIN_TASK_PATH);
      assert.equal(start.TaskName, WIN_PROXY_TASK);
    } finally {
      fs.rmSync(sandbox.root, { recursive: true, force: true });
    }
  },
);

test(
  'uninstall removes only the two exact root tasks and leaves a non-root same-name task alone',
  { skip: !isWin ? 'Windows-only scheduled task behavior' : false },
  () => {
    const sandbox = createSandbox();
    try {
      const { res, captures } = runCli(sandbox, ['--uninstall']);
      assert.equal(res.status, 0, res.stderr);
      const script = captures.find(c => c.kind === 'powershell')?.script;
      assert.ok(script, 'uninstall script captured');
      assert.ok(script.includes(`-TaskPath ${psLiteral(WIN_TASK_PATH)}`), 'uninstall scopes to the root task path');
      assert.ok(!script.includes('\\Custom\\'), 'uninstall never references a custom folder');
      assert.ok(!/[\\/]\*/.test(script), 'uninstall has no wildcard task path');

      requirePowershell();
      const executed = runGeneratedPowerShell(sandbox, script, [
        { TaskPath: WIN_TASK_PATH, TaskName: WIN_HEADLESS_TASK, State: 'Ready' },
        { TaskPath: WIN_TASK_PATH, TaskName: WIN_PROXY_TASK, State: 'Ready' },
        { TaskPath: '\\Custom\\', TaskName: WIN_HEADLESS_TASK, State: 'Ready' },
        { TaskPath: '\\Custom\\', TaskName: WIN_PROXY_TASK, State: 'Ready' },
      ]);
      assert.equal(executed.res.status, 0, executed.res.stderr);
      const stops = executed.records.filter(r => r.kind === 'stop');
      const unregisters = executed.records.filter(r => r.kind === 'unregister');
      assert.deepEqual(
        stops.map(r => `${r.TaskPath}${r.TaskName}`).sort(),
        [`${WIN_TASK_PATH}${WIN_HEADLESS_TASK}`, `${WIN_TASK_PATH}${WIN_PROXY_TASK}`].sort(),
      );
      assert.deepEqual(
        unregisters.map(r => `${r.TaskPath}${r.TaskName}`).sort(),
        [`${WIN_TASK_PATH}${WIN_HEADLESS_TASK}`, `${WIN_TASK_PATH}${WIN_PROXY_TASK}`].sort(),
      );
      assert.ok(
        executed.records.every(r => r.kind === 'action' || r.TaskPath === WIN_TASK_PATH),
        'every task mutation targeted the root path only',
      );
      assert.ok(!executed.records.some(r => r.TaskPath === '\\Custom\\'), 'non-root same-name tasks untouched');
    } finally {
      fs.rmSync(sandbox.root, { recursive: true, force: true });
    }
  },
);
