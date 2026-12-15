// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Test-only child_process boundary for start-mcp-webcodex.mjs.
 *
 * Loaded with `node --import` before the production CLI. Every powershell.exe call the
 * launcher makes is recorded to MCP_WEBCODEX_CAPTURE_FILE (decoded -EncodedCommand payload)
 * and replaced with an in-memory result. Nothing is executed and no scheduled task is
 * touched. The scheduled-task query returns MCP_WEBCODEX_TASKS as its JSON stdout.
 */

import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const captureFile = process.env.MCP_WEBCODEX_CAPTURE_FILE;
const tasks = process.env.MCP_WEBCODEX_TASKS || '[]';

const record = (entry) => {
  if (!captureFile) return;
  fs.appendFileSync(captureFile, `${JSON.stringify(entry)}\n`, 'utf8');
};

const originalExecFileSync = childProcess.execFileSync;

childProcess.execFileSync = function patchedExecFileSync(file, args, options) {
  if (String(file).toLowerCase() === 'powershell.exe') {
    const list = Array.isArray(args) ? args : [];
    const encodedIndex = list.indexOf('-EncodedCommand');
    const encoded = encodedIndex >= 0 ? list[encodedIndex + 1] : '';
    const script = encoded ? Buffer.from(String(encoded), 'base64').toString('utf16le') : '';
    record({
      kind: 'powershell',
      file: String(file),
      args: list.map(String),
      script,
    });
    // queryWinRootTaskStates asks for a JSON array via ConvertTo-Json.
    return script.includes('ConvertTo-Json') ? tasks : '';
  }
  return originalExecFileSync.apply(this, arguments);
};

const originalSpawnSync = childProcess.spawnSync;
childProcess.spawnSync = function patchedSpawnSync(file, args, options) {
  if (String(file).toLowerCase() === 'taskkill' || String(file).toLowerCase() === 'taskkill.exe') {
    record({ kind: 'taskkill', file: String(file), args: Array.isArray(args) ? args.map(String) : [] });
    return { status: 0, signal: null, stdout: '', stderr: '', pid: 0, output: [] };
  }
  return originalSpawnSync.apply(this, arguments);
};

// Make ESM named imports (`import { execFileSync } from 'node:child_process'`) see the patches.
syncBuiltinESMExports();
