#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const args = new Set(process.argv.slice(2));
if (import.meta.main && args.has('--help')) {
  process.stderr.write(
    'Usage: node scripts/start-gemini-edge.mjs [--headful] [--account primary|secondary] [--port 9333] [--user-data-dir PATH] [--url URL]\n',
  );
  process.exit(0);
}
const valueOf = name => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

export function profileFor(account) {
  if (account === 'primary') return process.env.GEMINI_EDGE_PROFILE;
  if (account !== 'secondary') throw new Error('Unknown account.');
  const secondary = process.env.GEMINI_SECONDARY_PROFILE;
  if (!secondary || !path.isAbsolute(secondary)) throw new Error('Configure GEMINI_SECONDARY_PROFILE first.');
  return secondary;
}

function findEdge() {
  const candidates = [
    process.env.MSEDGE_PATH,
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  const executable = candidates.find(candidate => fs.existsSync(candidate));
  if (!executable) throw new Error('Microsoft Edge was not found. Set MSEDGE_PATH to msedge.exe.');
  return executable;
}

export function startEdge({ headless = true, port = 0, profile, url, managed = false } = {}) {
  const directory = profile || process.env.GEMINI_EDGE_PROFILE || path.join(import.meta.dirname, '..', '.gemini-edge-profile');
  fs.mkdirSync(directory, { recursive: true });
  const options = [
    `--remote-debugging-port=${port}`, `--user-data-dir=${directory}`,
    '--disable-extensions', '--disable-background-mode', '--no-first-run', '--no-default-browser-check',
    ...(headless ? [
      '--headless=new', '--disable-gpu', '--disable-background-networking',
      '--blink-settings=imagesEnabled=false', '--window-size=640,640',
      '--disable-sync', '--mute-audio',
    ] : []),
    managed ? '--no-startup-window' : url || (headless ? 'about:blank' : 'https://gemini.google.com/app'),
  ];
  return spawn(findEdge(), options, { stdio: managed ? ['ignore', 'ignore', 'pipe'] : 'inherit', windowsHide: headless });
}

if (import.meta.main) {
  const port = Number(valueOf('--port') || process.env.GEMINI_EDGE_CDP_PORT || 9333);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port.');
  const child = startEdge({ port, profile: valueOf('--user-data-dir') || profileFor(valueOf('--account') || 'primary'), headless: !args.has('--headful'), url: valueOf('--url') });
  child.once('error', error => { console.error(error.message); process.exitCode = 1; });
  child.once('exit', code => { process.exitCode = code ?? 1; });
}
