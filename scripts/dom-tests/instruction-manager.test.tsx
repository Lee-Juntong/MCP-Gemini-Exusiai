// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * InstructionManager import/export coverage (real React mount, real file input, real Blob).
 *
 * Every case goes through the component's actual event handlers: the hidden file input's
 * change event, metadata preflight, File.text(), the production parser, Zustand preference
 * updates, the instruction generator/broadcast, and the export button's Blob/anchor path.
 * Only the browser download boundary (URL.createObjectURL/revokeObjectURL + anchor click) is
 * intercepted; no file is written to the user's download directory.
 */

import { createRoot, type Root } from 'react-dom/client';
import InstructionManager, {
  instructionsState,
} from '@src/components/sidebar/Instructions/InstructionManager';
import { useToolStore } from '@src/stores/tool.store';
import { useUIStore, initialUserPreferences } from '@src/stores/ui.store';
import {
  CUSTOM_INSTRUCTIONS_EXPORT_FILE_NAME,
  CUSTOM_INSTRUCTIONS_EXPORT_TYPE,
} from '@src/stores/customInstructionsStorage';
import { resetI18nForTesting } from '@extension/shared';

declare global {
  interface Window {
    __testResults?: Array<{ name: string; pass: boolean; error?: string }>;
    __testsDone?: boolean;
  }
}

const results: Array<{ name: string; pass: boolean; error?: string }> = [];
const assert = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const TOOLS = [
  { name: 'filesystem.read_file', description: 'Read a file', schema: '{"type":"object"}' },
  { name: 'filesystem.list_directory', description: 'List a directory', schema: '{"type":"object"}' },
];

const OLD_CONTENT = 'OLD\nexisting 指令 "quoted"';
const ROUND_TRIP_CONTENT = '第一行\nsecond line\n"quoted" and \\backslash\\\n中文引号“测试”';

function resetStores(prefs: Record<string, unknown> = {}): void {
  localStorage.clear();
  instructionsState.instructions = '';
  instructionsState.listeners.splice(0, instructionsState.listeners.length);
  useToolStore.setState({
    availableTools: TOOLS as never,
    detectedTools: [],
    toolExecutions: {},
    isExecuting: false,
    lastExecutionId: null,
    enabledTools: new Set(TOOLS.map(t => t.name)),
    isLoadingEnablement: false,
  });
  useUIStore.setState({
    preferences: { ...initialUserPreferences, ...prefs },
    notifications: [],
    activeModal: null,
    isLoading: false,
  });
}

interface Mounted {
  container: HTMLElement;
  root: Root;
  input: HTMLInputElement;
  unmount: () => Promise<void>;
}

async function mountManager(): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(<InstructionManager adapter={{ name: 'TestAdapter', supportsFileUpload: () => false }} tools={TOOLS} />);
  await waitFor(() => container.querySelector('input[type="file"]') !== null, 3000, 'real file input mounted');
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  return {
    container,
    root,
    input: input!,
    unmount: async () => {
      root.unmount();
      await sleep(0);
      container.remove();
    },
  };
}

function textOf(el: Element | null): string {
  return (el?.textContent || '').replace(/\s+/g, ' ').trim();
}

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate() && performance.now() < deadline) await sleep(25);
  assert(predicate(), `timed out waiting for ${label}`);
}

function buttonByText(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => textOf(b) === label);
  assert(button, `button "${label}" exists`);
  return button!;
}

function makeFile(content: string, name: string, type = 'text/plain'): File {
  return new File([content], name, { type });
}

async function importFile(input: HTMLInputElement, file: File): Promise<void> {
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function prefs(): { customInstructions: string; customInstructionsEnabled: boolean } {
  const current = useUIStore.getState().preferences;
  return {
    customInstructions: current.customInstructions,
    customInstructionsEnabled: current.customInstructionsEnabled,
  };
}

function mainInstructions(container: HTMLElement): string {
  const pres = [...container.querySelectorAll('pre')];
  return pres.map(p => p.textContent || '').join('\n');
}

async function runTest(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    resetI18nForTesting('en');
    await fn();
    results.push({ name, pass: true });
  } catch (err) {
    results.push({ name, pass: false, error: err instanceof Error ? (err.stack || err.message) : String(err) });
    console.error(`FAIL: ${name}`, err);
  }
}

async function main(): Promise<void> {
  await runTest('disabled state imports .txt, .md and .json and enables custom instructions', async () => {
    resetStores({ customInstructions: '', customInstructionsEnabled: false });
    const mounted = await mountManager();
    try {
      const cases: Array<{ file: File; expected: string }> = [
        { file: makeFile('TXT\n第一行 "quote"', 'notes.txt', 'text/plain'), expected: 'TXT\n第一行 "quote"' },
        { file: makeFile('MD\n第二行', 'notes.md', 'text/markdown'), expected: 'MD\n第二行' },
        {
          file: makeFile(
            JSON.stringify({ customInstructions: 'JSON\n第三行', customInstructionsEnabled: true }),
            'backup.json',
            'application/json',
          ),
          expected: 'JSON\n第三行',
        },
      ];

      for (const item of cases) {
        useUIStore.getState().updatePreferences({ customInstructionsEnabled: false });
        await waitFor(() => !useUIStore.getState().preferences.customInstructionsEnabled, 2000, 'disabled state');
        await waitFor(() => textOf(mounted.container).includes('Custom instructions disabled'), 2000, 'disabled copy');
        await importFile(mounted.input, item.file);
        await waitFor(
          () => useUIStore.getState().preferences.customInstructions === item.expected,
          2000,
          `import ${item.file.name}`,
        );
        const after = prefs();
        assert(after.customInstructionsEnabled === true, `${item.file.name} enables custom instructions`);
        assert(textOf(mounted.container).includes('Imported'), `${item.file.name} shows the success message`);
        assert(
          mainInstructions(mounted.container).includes(item.expected),
          `${item.file.name} content reaches the generated instructions`,
        );
        assert(
          instructionsState.instructions.includes(item.expected),
          `${item.file.name} content reaches the instruction broadcast`,
        );
        assert(mounted.input.value === '', `${item.file.name} input value is reset for re-selection`);
      }
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('JSON backup restores a disabled flag without adding its content to the prompt', async () => {
    resetStores({ customInstructions: OLD_CONTENT, customInstructionsEnabled: true });
    const mounted = await mountManager();
    const savedText = 'DISABLED_BACKUP\n保留但不发送';
    try {
      await waitFor(() => mainInstructions(mounted.container).includes(OLD_CONTENT), 3000, 'old instructions');
      await importFile(mounted.input, makeFile(JSON.stringify({
        customInstructions: savedText,
        customInstructionsEnabled: false,
      }), 'disabled-backup.json', 'application/json'));
      await waitFor(() => prefs().customInstructions === savedText, 2000, 'disabled backup content');
      await waitFor(() => textOf(mounted.container).includes('Custom instructions disabled'), 2000, 'disabled preview');
      assert(prefs().customInstructionsEnabled === false, 'JSON disabled flag is restored');
      assert(!mainInstructions(mounted.container).includes(savedText), 'disabled content stays out of the generated prompt');
      assert(!instructionsState.instructions.includes(savedText), 'disabled content stays out of the instruction broadcast');
      assert(!instructionsState.instructions.includes(OLD_CONTENT), 'previous enabled instructions are removed');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('invalid JSON, missing field and read failure preserve old content and enabled state', async () => {
    resetStores({ customInstructions: OLD_CONTENT, customInstructionsEnabled: true });
    const mounted = await mountManager();
    try {
      await waitFor(() => mainInstructions(mounted.container).includes(OLD_CONTENT), 3000, 'old instructions');

      const cases: Array<{ file: File; message: string }> = [
        { file: makeFile('{not valid json', 'bad.json', 'application/json'), message: 'Import failed: invalid JSON format' },
        {
          file: makeFile(JSON.stringify({ customInstructionsEnabled: false }), 'missing.json', 'application/json'),
          message: 'Import failed: no custom instructions found in file',
        },
      ];

      for (const item of cases) {
        await importFile(mounted.input, item.file);
        await waitFor(() => textOf(mounted.container).includes(item.message), 3000, item.message);
        const after = prefs();
        assert(after.customInstructions === OLD_CONTENT, `${item.file.name} keeps the old content`);
        assert(after.customInstructionsEnabled === true, `${item.file.name} keeps the enabled state`);
        assert(mainInstructions(mounted.container).includes(OLD_CONTENT), `${item.file.name} keeps old prompt text`);
      }

      const unreadable = makeFile('would be readable', 'unreadable.md', 'text/markdown');
      Object.defineProperty(unreadable, 'text', {
        value: () => Promise.reject(new Error('simulated read failure')),
      });
      await importFile(mounted.input, unreadable);
      await waitFor(() => textOf(mounted.container).includes('Import failed: could not read the file'), 3000, 'read error');
      const afterReadError = prefs();
      assert(afterReadError.customInstructions === OLD_CONTENT, 'read failure keeps the old content');
      assert(afterReadError.customInstructionsEnabled === true, 'read failure keeps the enabled state');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('oversized file is rejected from metadata before File.text() is called', async () => {
    resetStores({ customInstructions: OLD_CONTENT, customInstructionsEnabled: true });
    const mounted = await mountManager();
    try {
      const oversized = new File([new Uint8Array(512 * 1024 + 1)], 'huge.txt', { type: 'text/plain' });
      let readCalls = 0;
      Object.defineProperty(oversized, 'text', {
        value: () => {
          readCalls++;
          return Promise.resolve('should not be read');
        },
      });
      await importFile(mounted.input, oversized);
      await waitFor(() => textOf(mounted.container).includes('Import failed: file is too large'), 3000, 'too large');
      assert(readCalls === 0, 'oversized metadata rejected before file.text()');
      const after = prefs();
      assert(after.customInstructions === OLD_CONTENT, 'oversized file keeps the old content');
      assert(after.customInstructionsEnabled === true, 'oversized file keeps the enabled state');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('re-selecting the same file, and cancelling the picker, behave predictably', async () => {
    resetStores({ customInstructions: '', customInstructionsEnabled: false });
    const mounted = await mountManager();
    try {
      const file = makeFile('REPEAT\n重复内容', 'repeat.md', 'text/markdown');
      await importFile(mounted.input, file);
      await waitFor(() => prefs().customInstructions === 'REPEAT\n重复内容', 2000, 'first import');

      // Same File object again: the component cleared input.value, so onChange fires again.
      await importFile(mounted.input, file);
      await waitFor(
        () => textOf(mounted.container).match(/Imported/g)?.length === 1,
        2000,
        'second import feedback visible',
      );
      assert(prefs().customInstructions === 'REPEAT\n重复内容', 're-import keeps the same content');

      const beforeCancel = prefs();
      mounted.input.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(200);
      assert(prefs().customInstructions === beforeCancel.customInstructions, 'empty picker keeps content');
      assert(prefs().customInstructionsEnabled === beforeCancel.customInstructionsEnabled, 'empty picker keeps enabled');
      assert(!textOf(mounted.container).includes('Import failed'), 'empty picker shows no error');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('export captures a real Blob, filename and URL cleanup, then re-imports unchanged', async () => {
    resetStores({ customInstructions: ROUND_TRIP_CONTENT, customInstructionsEnabled: true });
    const mounted = await mountManager();
    try {
      await waitFor(() => mainInstructions(mounted.container).includes('第一行'), 3000, 'round-trip instructions');

      const originalCreate = URL.createObjectURL;
      const originalRevoke = URL.revokeObjectURL;
      const originalClick = HTMLAnchorElement.prototype.click;
      let blob: Blob | null = null;
      let downloadName = '';
      const revoked: string[] = [];
      try {
        URL.createObjectURL = (value: Blob | MediaSource) => {
          blob = value as Blob;
          return 'blob:dom-test-object-url';
        };
        URL.revokeObjectURL = (url: string) => {
          revoked.push(url);
        };
        HTMLAnchorElement.prototype.click = function () {
          downloadName = this.download;
        };

        buttonByText(mounted.container, 'Export').click();
        await waitFor(() => blob !== null, 2000, 'Blob created');
        assert(downloadName === CUSTOM_INSTRUCTIONS_EXPORT_FILE_NAME, `download name ${downloadName}`);
        assert(blob!.type === 'application/json', `Blob type ${blob!.type}`);

        const json = JSON.parse(await blob!.text());
        assert(json.type === CUSTOM_INSTRUCTIONS_EXPORT_TYPE, 'export type marker');
        assert(json.customInstructions === ROUND_TRIP_CONTENT, 'export preserves exact text');
        assert(json.customInstructionsEnabled === true, 'export preserves enabled state');
        assert(typeof json.exportedAt === 'string' && !Number.isNaN(Date.parse(json.exportedAt)), 'export timestamp');
        await waitFor(() => textOf(mounted.container).includes('Exported'), 2000, 'export feedback');

        await waitFor(() => revoked.length === 1, 3000, 'object URL revoked');
        assert(revoked[0] === 'blob:dom-test-object-url', 'revokes the created URL');

        // Real export JSON back through the real file input.
        const roundTrip = new File([await blob!.text()], 'round-trip.json', { type: 'application/json' });
        useUIStore.getState().updatePreferences({ customInstructions: '', customInstructionsEnabled: false });
        await sleep(50);
        await importFile(mounted.input, roundTrip);
        await waitFor(() => prefs().customInstructions === ROUND_TRIP_CONTENT, 3000, 'round-trip import');
        assert(prefs().customInstructionsEnabled === true, 'round-trip keeps enabled state');
        assert(
          instructionsState.instructions.includes(ROUND_TRIP_CONTENT),
          'round-trip content reaches the broadcast',
        );
      } finally {
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
        HTMLAnchorElement.prototype.click = originalClick;
      }
    } finally {
      await mounted.unmount();
    }
  });

  window.__testResults = results;
  window.__testsDone = true;
}

void main();
