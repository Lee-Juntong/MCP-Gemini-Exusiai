// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * AvailableTools component coverage (real React mount, real Zustand stores).
 *
 * The Tools panel computes its compact summary from the enabled tools in the server's
 * original order, while the rows it renders are a separate search/group projection. These
 * tests assert both projections against fixed, hand-written tool inventories: counts,
 * deferred badges, checkbox state, group/bulk toggles, Full/Compact switching, namespaces,
 * refresh/loading states and the en/zh-CN copy.
 */

import { createRoot, type Root } from 'react-dom/client';
import AvailableTools from '@src/components/sidebar/AvailableTools/AvailableTools';
import { useToolStore } from '@src/stores/tool.store';
import { useUIStore, initialUserPreferences } from '@src/stores/ui.store';
import { generateInstructionsForPreferences } from '@src/components/sidebar/Instructions/instructionPipeline';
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
const assertDeepEqual = (actual: unknown, expected: unknown, msg: string): void => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  assert(a === e, `${msg}: ${a} !== ${e}`);
};

interface FixtureTool {
  name: string;
  description: string;
  schema: string;
}

const tool = (name: string, description = `${name} description`): FixtureTool => ({
  name,
  description,
  schema: JSON.stringify({ type: 'object', properties: { query: { type: 'string' } } }),
});

const FILESYSTEM_16 = [
  'read_file',
  'write_file',
  'edit_file',
  'list_directory',
  'search_files',
  'get_file_info',
  'create_directory',
  'move_file',
  'copy_file',
  'delete_file',
  'append_file',
  'read_multiple_files',
  'directory_tree',
  'list_allowed_directories',
  'get_metadata',
  'set_permissions',
].map(name => tool(`filesystem.${name}`));

const FILESYSTEM_PLUS_RUN_PROCESS: FixtureTool[] = [
  ...FILESYSTEM_16,
  tool('commands.run_process', 'Run a process'),
];

const WEBCODEX_17: FixtureTool[] = [
  tool('webcodex.list_projects', 'List WebCodex projects'),
  tool('webcodex.work_on_project', 'Attach a project'),
  tool('webcodex.search_project_texts', 'Search project text'),
  tool('webcodex.read_files', 'Read project files'),
  tool('webcodex.run_shell', 'Run a shell command'),
  tool('webcodex.read_file', 'Read one file'),
  tool('webcodex.write_file', 'Write one file'),
  tool('webcodex.edit_file', 'Edit one file'),
  tool('webcodex.apply_patch', 'Apply a patch'),
  tool('webcodex.delete_file', 'Delete a file'),
  tool('webcodex.move_file', 'Move a file'),
  tool('webcodex.list_files', 'List files'),
  tool('webcodex.search_files', 'Search files'),
  tool('webcodex.run_script', 'Run a script'),
  tool('webcodex.git_status', 'Git status'),
  tool('webcodex.git_diff', 'Git diff'),
  tool('webcodex.git_log', 'Git log'),
];

const MIXED: FixtureTool[] = [...WEBCODEX_17, tool('filesystem.read_file'), tool('commands.run_process')];

const ORDINARY_30: FixtureTool[] = Array.from({ length: 30 }, (_, i) =>
  tool(`filesystem.tool${String(i + 1).padStart(2, '0')}`),
);

const SAME_SUFFIX: FixtureTool[] = [
  ...Array.from({ length: 10 }, (_, i) => tool(`alpha.a${i + 1}`)),
  tool('alpha.read_file', 'Alpha read file'),
  tool('beta.read_file', 'Beta read file'),
];

function resetStores(tools: FixtureTool[], prefs: Record<string, unknown> = {}): void {
  localStorage.clear();
  useToolStore.setState({
    availableTools: tools as never,
    detectedTools: [],
    toolExecutions: {},
    isExecuting: false,
    lastExecutionId: null,
    enabledTools: new Set(tools.map(t => t.name)),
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
  rerender: (props: { isRefreshing?: boolean }) => void;
  unmount: () => Promise<void>;
}

function mountPanel(tools: FixtureTool[], isRefreshing = false): Mounted {
  document.body.innerHTML = '';
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  const render = (props: { isRefreshing?: boolean }) =>
    root.render(
      <AvailableTools
        tools={tools as never}
        onExecute={() => {}}
        onRefresh={() => {}}
        isRefreshing={props.isRefreshing ?? false}
      />,
    );

  render({ isRefreshing });

  return {
    container,
    root,
    rerender: props => render(props),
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

function groupByName(container: HTMLElement, name: string): HTMLElement | null {
  const groups = [...container.querySelectorAll<HTMLElement>('div.rounded-lg.overflow-hidden')];
  return (
    groups.find(group => {
      const header = group.firstElementChild as HTMLElement | null;
      const label = header?.querySelector('span.text-sm.font-medium');
      return textOf(label ?? null) === name;
    }) ?? null
  );
}

function groupHeader(group: HTMLElement): HTMLElement {
  return group.firstElementChild as HTMLElement;
}

function groupCheckbox(group: HTMLElement): HTMLInputElement {
  return groupHeader(group).querySelector('input[type="checkbox"]') as HTMLInputElement;
}

async function expandGroup(container: HTMLElement, name: string): Promise<HTMLElement> {
  const group = groupByName(container, name);
  assert(group, `group ${name} exists`);
  if (group!.querySelectorAll('span.truncate[title]').length === 0) {
    groupHeader(group!).click();
  }
  const isExpanded = () => {
    const current = groupByName(container, name);
    return !!current && current.querySelectorAll('span.truncate[title]').length > 0;
  };
  await waitFor(isExpanded, 2000, `group ${name} expanded`);
  return groupByName(container, name)!;
}

async function toolRow(container: HTMLElement, groupName: string, displayName: string): Promise<HTMLElement> {
  const group = await expandGroup(container, groupName);
  const span = [...group.querySelectorAll<HTMLElement>('span.truncate[title]')].find(
    el => el.getAttribute('title') === displayName,
  );
  assert(span, `tool ${groupName}/${displayName} exists`);
  return span!.parentElement as HTMLElement;
}

async function toolCheckbox(container: HTMLElement, groupName: string, displayName: string): Promise<HTMLInputElement> {
  const input = (await toolRow(container, groupName, displayName)).querySelector('input[type="checkbox"]');
  assert(input, `checkbox for ${groupName}/${displayName}`);
  return input as HTMLInputElement;
}

async function toolBadge(container: HTMLElement, groupName: string, displayName: string): Promise<string | null> {
  const badge = (await toolRow(container, groupName, displayName)).querySelector('[class*="bg-amber-100"]');
  return badge ? textOf(badge) : null;
}

function buttonByText(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    b => textOf(b) === label && !b.getAttribute('aria-label'),
  );
  assert(button, `button "${label}" exists`);
  return button!;
}

function compactSummary(container: HTMLElement): { core: number; deferred: number } | null {
  const text = textOf(container);
  const en = text.match(/Compact prompt:\s*(\d+) listed directly,\s*(\d+) deferred/);
  if (en) return { core: Number(en[1]), deferred: Number(en[2]) };
  const zh = text.match(/精简提示：直接列出(\d+)个，延迟(\d+)个/);
  if (zh) return { core: Number(zh[1]), deferred: Number(zh[2]) };
  return null;
}

function badgeCount(container: HTMLElement): number {
  return container.querySelectorAll('[class*="bg-amber-100"]').length;
}

function enabledSummary(container: HTMLElement): string {
  const match = textOf(container).match(/\d+ of \d+ enabled|已启用\d+\/\d+/);
  return match ? match[0] : '';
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
  await runTest('16 filesystem tools + commands.run_process are all listed directly', async () => {
    resetStores(FILESYSTEM_PLUS_RUN_PROCESS);
    const mounted = mountPanel(FILESYSTEM_PLUS_RUN_PROCESS);
    try {
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'compact summary');
      const summary = compactSummary(mounted.container)!;
      assert(summary.core === 17, `expected 17 core tools, got ${summary.core}`);
      assert(summary.deferred === 0, `expected 0 deferred tools, got ${summary.deferred}`);
      assert(enabledSummary(mounted.container) === '17 of 17 enabled', 'enabled summary is 17/17');
      await expandGroup(mounted.container, 'filesystem');
      assert(badgeCount(mounted.container) === 0, 'no deferred badges when everything fits');
      assert((await toolCheckbox(mounted.container, 'commands', 'run_process')).checked, 'run_process enabled by default');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('mixed WebCodex17 shows 5 core / 12 deferred without changing the ordinary tools', async () => {
    resetStores(MIXED);
    const mounted = mountPanel(MIXED);
    try {
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'compact summary');
      const summary = compactSummary(mounted.container)!;
      assert(summary.core === 7, `expected 7 core (5 WebCodex + 2 ordinary), got ${summary.core}`);
      assert(summary.deferred === 12, `expected 12 deferred, got ${summary.deferred}`);
      assert(enabledSummary(mounted.container) === '19 of 19 enabled', 'enabled summary is 19/19');

      const webcodex = await expandGroup(mounted.container, 'webcodex');
      const webcodexRows = webcodex.querySelectorAll('span.truncate[title]').length;
      assert(webcodexRows === 17, `all 17 WebCodex rows render (got ${webcodexRows})`);
      assert(badgeCount(mounted.container) === 12, `expected 12 deferred badges, got ${badgeCount(mounted.container)}`);

      for (const core of ['list_projects', 'work_on_project', 'search_project_texts', 'read_files', 'run_shell']) {
        assert((await toolBadge(mounted.container, 'webcodex', core)) === null, `${core} is core, not deferred`);
      }
      const deferred = await toolCheckbox(mounted.container, 'webcodex', 'git_status');
      assert(deferred.checked, 'deferred tool stays enabled');
      assert(!deferred.disabled, 'deferred tool is not disabled');
      assert((await toolBadge(mounted.container, 'webcodex', 'git_status')) === 'Deferred', 'deferred badge is shown');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('ordinary tools over the 25-tool budget defer the deterministic tail', async () => {
    resetStores(ORDINARY_30);
    const mounted = mountPanel(ORDINARY_30);
    try {
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'compact summary');
      const summary = compactSummary(mounted.container)!;
      assert(summary.core === 25, `expected 25 core, got ${summary.core}`);
      assert(summary.deferred === 5, `expected 5 deferred, got ${summary.deferred}`);
      assert(enabledSummary(mounted.container) === '30 of 30 enabled', 'enabled summary is 30/30');

      await expandGroup(mounted.container, 'filesystem');
      for (const name of ['tool01', 'tool25']) {
        assert((await toolBadge(mounted.container, 'filesystem', name)) === null, `${name} remains core`);
      }
      for (const name of ['tool26', 'tool27', 'tool28', 'tool29', 'tool30']) {
        assert((await toolBadge(mounted.container, 'filesystem', name)) === 'Deferred', `${name} is deferred`);
      }
      assert(badgeCount(mounted.container) === 5, 'exactly five deferred badges');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('search filters rows and grouping but leaves the compact core/deferred summary intact', async () => {
    resetStores(MIXED);
    const mounted = mountPanel(MIXED);
    try {
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'compact summary');
      const before = compactSummary(mounted.container)!;
      const search = mounted.container.querySelector('input[type="text"]') as HTMLInputElement;
      assert(search, 'search input exists');

      const setSearch = async (value: string) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(search, value);
        search.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(30);
      };

      await setSearch('git_diff');
      const searchRows = () => mounted.container.querySelectorAll('span.truncate[title]').length;
      await waitFor(
        () => searchRows() === 1,
        2000,
        `search shows only the matching row (value=${search.value}, rows=${searchRows()})`,
      );
      assert(compactSummary(mounted.container)!.core === before.core, 'search does not change core count');
      assert(compactSummary(mounted.container)!.deferred === before.deferred, 'search does not change deferred count');
      assert((await toolBadge(mounted.container, 'webcodex', 'git_diff')) === 'Deferred', 'deferred badge survives search');

      await setSearch('');
      await sleep(30);
      assert(compactSummary(mounted.container)!.core === 7, 'core count restored after clearing search');
      assert(compactSummary(mounted.container)!.deferred === 12, 'deferred count restored after clearing search');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('per-tool, per-group and bulk toggles keep summary, badges and checkboxes in sync', async () => {
    resetStores(MIXED);
    const mounted = mountPanel(MIXED);
    try {
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'compact summary');

      // Per-tool: disable a core ordinary tool.
      (await toolCheckbox(mounted.container, 'commands', 'run_process')).click();
      await waitFor(() => compactSummary(mounted.container)!.core === 6, 2000, 'core count after disabling run_process');
      assert(compactSummary(mounted.container)!.deferred === 12, 'deferred count unchanged');
      (await toolCheckbox(mounted.container, 'commands', 'run_process')).click();
      await waitFor(() => compactSummary(mounted.container)!.core === 7, 2000, 'core count after re-enabling run_process');

      // Per-tool: disabling a deferred tool does not promote/demote the core set.
      const deferred = await toolCheckbox(mounted.container, 'webcodex', 'git_status');
      assert(deferred.checked && (await toolBadge(mounted.container, 'webcodex', 'git_status')) === 'Deferred', 'deferred starts on');
      deferred.click();
      await waitFor(() => compactSummary(mounted.container)!.deferred === 11, 2000, 'deferred count after disable');
      assert(compactSummary(mounted.container)!.core === 7, 'core count unchanged after disabling deferred tool');
      assert(!deferred.checked, 'deferred checkbox unchecked');
      assert((await toolBadge(mounted.container, 'webcodex', 'git_status')) === null, 'badge hides only because the tool is disabled');
      deferred.click();
      await waitFor(() => compactSummary(mounted.container)!.deferred === 12, 2000, 'deferred count restored');

      // Group toggle: disable every WebCodex tool, then re-enable.
      const group = await expandGroup(mounted.container, 'webcodex');
      groupCheckbox(group).click();
      await waitFor(() => compactSummary(mounted.container)!.core === 2, 2000, 'core count after group disable');
      assert(compactSummary(mounted.container)!.deferred === 0, 'deferred disappears with the group disabled');
      assert(textOf(groupHeader(groupByName(mounted.container, 'webcodex')!)).includes('0/17'), 'group shows 0/17');
      groupCheckbox(groupByName(mounted.container, 'webcodex')!).click();
      await waitFor(() => compactSummary(mounted.container)!.core === 7, 2000, 'core count after group enable');
      assert(compactSummary(mounted.container)!.deferred === 12, 'deferred count restored with the group');

      // Bulk.
      buttonByText(mounted.container, 'Disable all').click();
      await waitFor(() => enabledSummary(mounted.container) === '0 of 19 enabled', 2000, 'all disabled');
      assert(compactSummary(mounted.container) === null, 'compact summary hidden with zero enabled tools');
      buttonByText(mounted.container, 'Enable all').click();
      await waitFor(() => enabledSummary(mounted.container) === '19 of 19 enabled', 2000, 'all enabled');
      assert(compactSummary(mounted.container)!.core === 7, 'core restored after Enable all');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('Full/Compact switch hides and restores summary and badges', async () => {
    resetStores(MIXED);
    const mounted = mountPanel(MIXED);
    try {
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'compact summary');
      await expandGroup(mounted.container, 'webcodex');
      assert(badgeCount(mounted.container) === 12, '12 badges in compact mode');

      useUIStore.getState().updatePreferences({ promptMode: 'full' });
      await waitFor(() => compactSummary(mounted.container) === null, 2000, 'summary hidden in full mode');
      assert(badgeCount(mounted.container) === 0, 'no deferred badges in full mode');

      useUIStore.getState().updatePreferences({ promptMode: 'compact' });
      await waitFor(() => compactSummary(mounted.container) !== null, 2000, 'summary restored in compact mode');
      assert(badgeCount(mounted.container) === 12, '12 badges restored in compact mode');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('same-suffix tools in different namespaces toggle independently', async () => {
    resetStores(SAME_SUFFIX);
    const mounted = mountPanel(SAME_SUFFIX);
    try {
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'compact summary');
      assert(compactSummary(mounted.container)!.core === 12, 'all 12 same-suffix fixture tools are core');

      (await toolCheckbox(mounted.container, 'alpha', 'read_file')).click();
      const alphaBox = await toolCheckbox(mounted.container, 'alpha', 'read_file');
      await waitFor(() => !alphaBox.checked, 2000, 'alpha.read_file disabled');
      assert((await toolCheckbox(mounted.container, 'beta', 'read_file')).checked, 'beta.read_file stays enabled');
      assert(compactSummary(mounted.container)!.core === 11, 'only the alpha tool left the compact core');
      assert(enabledSummary(mounted.container) === '11 of 12 enabled', 'enabled summary counts the right tool name');

      (await toolCheckbox(mounted.container, 'beta', 'read_file')).click();
      const betaBox = await toolCheckbox(mounted.container, 'beta', 'read_file');
      await waitFor(() => !betaBox.checked, 2000, 'beta.read_file disabled');
      assert(compactSummary(mounted.container)!.core === 10, 'both namespaces now excluded');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('refresh and enablement-loading states replace the tool list', async () => {
    resetStores(MIXED);
    const mounted = mountPanel(MIXED, true);
    try {
      await waitFor(() => textOf(mounted.container).includes('Refreshing tools...'), 3000, 'refreshing state');
      assert(groupByName(mounted.container, 'webcodex') === null, 'groups hidden while refreshing');
      mounted.rerender({ isRefreshing: false });
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'compact summary after refresh');

      useToolStore.setState({ isLoadingEnablement: true });
      await waitFor(() => textOf(mounted.container).includes('Loading tool preferences...'), 2000, 'loading prefs state');
      assert(groupByName(mounted.container, 'webcodex') === null, 'groups hidden while loading preferences');
      useToolStore.setState({ isLoadingEnablement: false });
      await waitFor(() => compactSummary(mounted.container) !== null, 2000, 'compact summary after loading prefs');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('visible compact summary stays aligned with the real generated prompt through search, toggles and mode', async () => {
    resetStores(MIXED);
    const mounted = mountPanel(MIXED);
    try {
      const promptForStore = () => {
        const state = useToolStore.getState();
        const enabled = state.availableTools.filter(tool => state.enabledTools.has(tool.name));
        return generateInstructionsForPreferences(
          { promptMode: useUIStore.getState().preferences.promptMode },
          enabled as never,
        );
      };
      const promptIndex = (prompt: string) =>
        prompt.split('TOOL INDEX (core + on-demand)')[1].split('DISCOVERY')[0];
      const coreNames = (prompt: string) =>
        promptIndex(prompt)
          .split(/\r?\n/)
          .filter(line => line.startsWith('- ') && !line.startsWith('- More '))
          .map(line => line.slice(2).split('(')[0].split(' —')[0].trim());
      const deferredLine = (prompt: string) =>
        promptIndex(prompt)
          .split(/\r?\n/)
          .find(line => line.startsWith('- More ')) || '';
      const expectedCore = [
        'webcodex.list_projects',
        'webcodex.work_on_project',
        'webcodex.search_project_texts',
        'webcodex.read_files',
        'webcodex.run_shell',
        'commands.run_process',
        'filesystem.read_file',
      ];
      const expectedDeferred = [
        'read_file',
        'write_file',
        'edit_file',
        'apply_patch',
        'delete_file',
        'move_file',
        'list_files',
        'search_files',
        'run_script',
        'git_status',
        'git_diff',
        'git_log',
      ];

      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'initial compact summary');
      assert(compactSummary(mounted.container)!.core === 7, 'visible core count is 7');
      assert(compactSummary(mounted.container)!.deferred === 12, 'visible deferred count is 12');
      assertDeepEqual(coreNames(promptForStore()), expectedCore, 'prompt core identities match the fixed inventory');
      for (const name of expectedDeferred) {
        assert(deferredLine(promptForStore()).includes(name), `prompt deferred identity ${name}`);
      }

      // Search hides rows but both projections must keep the same selection.
      const search = mounted.container.querySelector('input[type="text"]') as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(search, 'git_diff');
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await waitFor(
        () => mounted.container.querySelectorAll('span.truncate[title]').length === 1,
        2000,
        'search hides non-matching rows',
      );
      assert(
        compactSummary(mounted.container)!.core === 7 && compactSummary(mounted.container)!.deferred === 12,
        'summary unchanged by search',
      );
      assertDeepEqual(coreNames(promptForStore()), expectedCore, 'prompt core identities unchanged by search');
      setter.call(search, '');
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(50);

      // Group collapse/expand and order must not change the prompt.
      const groupOrder = [...mounted.container.querySelectorAll('div.rounded-lg.overflow-hidden')].map(group =>
        textOf(group.firstElementChild?.querySelector('span.text-sm.font-medium') ?? null),
      );
      assertDeepEqual(groupOrder, ['commands', 'filesystem', 'webcodex'], 'group order stays deterministic');
      const webcodex = await expandGroup(mounted.container, 'webcodex');
      groupHeader(webcodex).click();
      await sleep(50);
      assert(compactSummary(mounted.container)!.core === 7, 'collapsed group keeps the visible core count');
      assertDeepEqual(coreNames(promptForStore()), expectedCore, 'collapsed group keeps prompt core identities');

      // Whole-group disable: both the visible summary and the prompt drop to the two ordinary tools.
      const group = await expandGroup(mounted.container, 'webcodex');
      groupCheckbox(group).click();
      await waitFor(() => compactSummary(mounted.container)!.core === 2, 2000, 'group disable summary');
      assert(compactSummary(mounted.container)!.deferred === 0, 'group disable removes deferred tools');
      assertDeepEqual(
        coreNames(promptForStore()),
        ['filesystem.read_file', 'commands.run_process'],
        'prompt follows group disable',
      );
      assert(deferredLine(promptForStore()) === '', 'prompt has no deferred group after disable');
      assert(!promptForStore().includes('webcodex.'), 'prompt drops every disabled WebCodex tool');

      groupCheckbox(groupByName(mounted.container, 'webcodex')!).click();
      await waitFor(() => compactSummary(mounted.container)!.core === 7, 2000, 'group enable summary');

      // Full/Compact: the visible summary disappears and the separate prompt boundary changes mode.
      useUIStore.getState().updatePreferences({ promptMode: 'full' });
      await waitFor(() => compactSummary(mounted.container) === null, 2000, 'full mode summary hidden');
      const fullPrompt = promptForStore();
      assert(fullPrompt.includes('filesystem.read_file'), 'full prompt still lists the enabled ordinary tool');
      assert(!fullPrompt.includes('Compact prompt:'), 'full prompt is not the compact projection');
      useUIStore.getState().updatePreferences({ promptMode: 'compact' });
      await waitFor(() => compactSummary(mounted.container) !== null, 2000, 'compact mode summary restored');
      assertDeepEqual(coreNames(promptForStore()), expectedCore, 'compact prompt restored');
    } finally {
      await mounted.unmount();
    }
  });

  await runTest('zh-CN compact count and deferred badge copy', async () => {
    resetI18nForTesting('zh-CN');
    resetStores(MIXED);
    const mounted = mountPanel(MIXED);
    try {
      await waitFor(() => compactSummary(mounted.container) !== null, 3000, 'zh compact summary');
      const summary = compactSummary(mounted.container)!;
      assert(summary.core === 7 && summary.deferred === 12, `zh summary counts 7/12, got ${summary.core}/${summary.deferred}`);
      assert(
        textOf(mounted.container).includes('精简提示：直接列出7个，延迟12个'),
        'exact zh-CN compact summary string',
      );
      await expandGroup(mounted.container, 'webcodex');
      assert((await toolBadge(mounted.container, 'webcodex', 'git_status')) === '延迟', 'zh-CN deferred badge');
    } finally {
      await mounted.unmount();
    }
  });

  window.__testResults = results;
  window.__testsDone = true;
}

void main();
