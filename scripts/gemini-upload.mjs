import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parts, inspect, workspaceRoot } from './gemini-workspace.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

export function stageAttachments(root, folder, files, staging = false) {
  if (!root) throw new Error('Configure a workspace or staging root for attachments.');
  if (typeof folder !== 'string' || !folder) throw new Error('Select an attachment folder.');
  const canonical = workspaceRoot(root);
  if (!Array.isArray(files) || !files.length || files.length > 10) throw new Error('Select 1–10 attachments.');
  if (staging && folder === '.') throw new Error('Use a fresh staging subfolder.');
  const directory = folder === '.' ? [] : parts(folder);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-upload-'));
  const seen = new Set();
  let total = 0;
  const cleanup = () => fs.rmSync(temp, { recursive: true, force: true });
  try {
    const snapshots = files.map(name => {
      const segments = [...directory, ...parts(name)];
      if (!/\.(zip|pdf|txt|md|tex|lean|json|csv|py|js|ts|png|jpg|jpeg|webp)$/i.test(name)) throw new Error('Unsupported attachment extension.');
      const full = inspect(canonical, segments);
      const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        const stat = fs.fstatSync(fd, {bigint:true});
        const current = fs.lstatSync(full, {bigint:true});
        if (!stat.isFile() || stat.nlink !== 1n || stat.size > 20n*1024n*1024n ||
            stat.dev !== current.dev || stat.ino !== current.ino || fs.realpathSync.native(root) !== canonical)
          throw new Error('Expected an unchanged regular attachment, at most 20 MiB.');
        inspect(canonical, segments);
        total += Number(stat.size);
        if (total > 50*1024*1024) throw new Error('Attachments exceed 50 MiB total.');
        const basename = path.basename(full);
        if (seen.has(basename.toLowerCase())) throw new Error('Attachment filenames must be distinct.');
        seen.add(basename.toLowerCase());
        const data = Buffer.alloc(Number(stat.size));
        let used = 0;
        while (used < data.length) {
          const count = fs.readSync(fd, data, used, data.length-used, used);
          if (!count) throw new Error('Attachment changed.');
          used += count;
        }
        const after = fs.fstatSync(fd, {bigint:true});
        if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs)
          throw new Error('Attachment changed.');
        const snapshot = path.join(temp, basename);
        fs.writeFileSync(snapshot, data, {mode:0o600});
        return snapshot;
      } finally { fs.closeSync(fd); }
    });
    return { files: snapshots, names: snapshots.map(file => path.basename(file)), cleanup };
  } catch (error) { cleanup(); throw error; }
}

export async function uploadAttachments(page, batch, signal) {
  signal.throwIfAborted();
  const evaluate = (fn,...args) => page.evaluate('('+fn+')(...'+JSON.stringify(args)+')');
  const selector = 'input-area-v2 images-files-uploader input[type=file]';
  let nodeId;
  for (let attempt=0; attempt<15; attempt++) {
    const {root} = await page.command('DOM.getDocument', {});
    const result = await page.command('DOM.querySelectorAll', {nodeId:root.nodeId,selector});
    if (result.nodeIds.length === 1) { nodeId = result.nodeIds[0]; break; }
    if (result.nodeIds.length > 1) throw new Error('Ambiguous upload input. Nothing sent.');
    if (attempt !== 8) { await sleep(300,undefined,{signal}); continue; }
    const clicked = await evaluate(() => {
      const area = document.querySelector('input-area-v2');
      const buttons = [...(area?.querySelectorAll('button') || [])].filter(b => b.getClientRects().length &&
        /^(upload & tools|add files|add files and tools|open upload file menu|upload files|upload from computer|attach files)$/i.test((b.ariaLabel || b.innerText).trim()));
      const menu = [...document.querySelectorAll('[role=menuitem]')].filter(b => b.getClientRects().length &&
        /^(upload files|upload from computer)$/i.test(b.innerText.trim()));
      const choices = menu.length ? menu : buttons;
      if (choices.length !== 1) return false;
      choices[0].click(); return true;
    });
    if (!clicked) throw new Error('Upload control unavailable. Nothing sent.');
    await sleep(500,undefined,{signal});
  }
  if (!nodeId) throw new Error('Upload input unavailable. Nothing sent.');
  signal.throwIfAborted();
  await page.command('DOM.setFileInputFiles', {nodeId,files:batch.files});
  for (let i=0;i<120;i++) {
    signal.throwIfAborted();
    const state = await evaluate(names => {
      const area = document.querySelector('input-area-v2');
      if (!area || document.querySelector('user-query,model-response')) return 'changed';
      const text = area.innerText;
      if (/file type.*not supported|couldn.t upload|upload failed|file too large/i.test(text)) return 'failed';
      const selected = [...area.querySelectorAll('input[type=file]')].flatMap(input => [...input.files].map(f=>f.name));
      const labels = [...area.querySelectorAll('button[aria-label]')].map(b => b.ariaLabel);
      const lines = text.split(/\r?\n/).map(s=>s.trim());
      const ready = names.every(name => lines.includes(name) || labels.some(label => label.includes(name)) ||
        (lines.includes(name.slice(0,name.lastIndexOf('.'))) && lines.includes(name.split('.').at(-1).toUpperCase()))) && !area.querySelector('[role=progressbar],mat-progress-spinner');
      return ready ? 'ready' : selected.length ? 'uploading' : 'waiting';
    },batch.names);
    if (state === 'ready') return;
    if (state === 'failed' || state === 'changed') throw new Error('Attachment rejected or composer changed. Nothing sent.');
    await sleep(500,undefined,{signal});
  }
  throw new Error('Attachment processing unconfirmed. Nothing sent.');
}
