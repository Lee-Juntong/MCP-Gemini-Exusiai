// Run only on a private log from benchmark-layout.py, on the original primary profile.
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { withAuditPage } from './gemini-edge-mcp.mjs';
import { composerReady, removeOwned } from './gemini-regular.mjs';

const pending = new Map();
for (const line of readFileSync(process.argv[2], 'utf8').split(/\r?\n/)) {
  if (!line.startsWith('{')) continue;
  const { path, marker, gone } = JSON.parse(line);
  if (gone) pending.delete(gone);
  if (!path) continue;
  if (!/^\/app\/[a-z0-9]+$/i.test(path) ||
      !(/^Request reference [a-f0-9-]{36}$/.test(marker) ||
        /^MCP-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(marker)))
    throw new Error('Invalid benchmark record.');
  pending.set(path, marker);
}

let verified = 0, navigations = 0;
for (const [path, marker] of pending) {
  await withAuditPage(async (page, signal) => {
    const evaluate = (fn, ...args) => page.evaluate('(' + fn + ')(...' + JSON.stringify(args) + ')');
    const navigate = async () => {
      signal.throwIfAborted();
      const before = await page.evaluate('performance.timeOrigin');
      const nav = await page.command('Page.navigate', {url: 'https://gemini.google.com' + path});
      navigations++;
      if (nav.errorText) throw new Error('Navigation failed.');
      while (before === await page.evaluate('performance.timeOrigin')) await sleep(300, undefined, {signal});
    };
    try {
      await navigate();
      let submitted = false;
      while (!signal.aborted) {
        await sleep(500, undefined, {signal});
        if (await evaluate(composerReady)) {
          verified++;
          return;
        }
        if (submitted || !process.argv.includes('--delete-owned')) continue;
        const result = await evaluate(removeOwned, path, marker);
        if (result === 'guard' || result === 'menu') continue;
        if (result !== 'submitted') throw new Error('Deletion unconfirmed.');
        submitted = true;
        await navigate();
      }
    } finally {
      signal.throwIfAborted();
    }
  });
}
console.log({ pending: pending.size, verified, navigations });
