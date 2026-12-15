// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Browser closed-loop for the hybrid tool inventory.
 *
 * The runner starts a separate loopback process (scripts/hybrid-tools/bridge-server.mjs) that owns
 * a real SSE MCP server; this page talks to its HTTP bridge. The production AI Studio renderer,
 * turn gate, automation service and AIStudioAdapter submit path execute the cards; only the MV3
 * runtime transport is replaced (contextBridge sends tools/call to the bridge). Assertions cover
 * actual sent transcript markers, expanded result panels, disabled-card blocking, history replay
 * and server audit counts.
 */

import { AIStudioAdapter } from '@src/plugins/adapters/aistudio.adapter';
import { automationService } from '@src/services/automation.service';
import { inputChips } from '@src/services/input-chips';
import { useUIStore } from '@src/stores/ui.store';
import { useToolStore } from '@src/stores/tool.store';
import { useAdapterStore } from '@src/stores/adapter.store';
import { useConnectionStore } from '@src/stores/connection.store';
import { contextBridge } from '@src/core/context-bridge';
import { mcpClient } from '@src/core/mcp-client';
import { renderFunctionCall } from '@src/render_prescript/src/renderer/functionBlock';
import {
  __resetAistudioTurnGateForTests,
  initializeAistudioTurnGate,
} from '@src/render_prescript/src/provenance/aistudioTurnGate';
import { generateInstructionsForPreferences } from '@src/components/sidebar/Instructions/instructionPipeline';

declare global {
  interface Window {
    __setMockHost: (h: string) => void;
    __setMockPath: (p: string) => void;
    __testEnv?: { bridgeUrl?: string };
    __testResults?: Array<{ name: string; pass: boolean; error?: string }>;
    __testsDone?: boolean;
  }
}

const results: Array<{ name: string; pass: boolean; error?: string }> = [];
const assert = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const waitFor = async (cond: () => boolean, ms: number, msg: string): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() >= deadline) throw new Error(`Timed out: ${msg}`);
    await sleep(40);
  }
};
const count = (text: string, needle: string): number => text.split(needle).length - 1;
const makeTrustedEvent = <T extends Event>(event: T): T => {
  (event as any).__simTrusted = true;
  return event;
};

interface MockPage {
  ta: HTMLTextAreaElement;
  runBtn: HTMLButtonElement;
  sentMessages: string[];
  appendUserTurn: (id: string, text: string) => HTMLElement;
  appendModelTurn: (id: string) => { turn: HTMLElement; block: HTMLElement };
}

function mountAistudioDom(): MockPage {
  document.body.innerHTML = '';
  const sessionContent = document.createElement('div');
  sessionContent.className = 'chat-session-content';
  document.body.appendChild(sessionContent);

  const footer = document.createElement('footer');
  footer.className = 'ng-star-inserted';
  const promptBox = document.createElement('ms-prompt-box');
  const boxContainer = document.createElement('div');
  boxContainer.className = 'mat-mdc-tooltip-trigger prompt-box-container';
  const textareaRow = document.createElement('div');
  textareaRow.className = 'textarea-row ng-star-inserted';
  const textWrapper = document.createElement('div');
  textWrapper.className = 'text-wrapper ng-pristine';
  const ta = document.createElement('textarea');
  ta.className = 'cdk-textarea-autosize textarea';
  ta.setAttribute('aria-label', 'Enter a prompt');
  ta.setAttribute('placeholder', 'Start typing a prompt to see what our models can do');
  textWrapper.appendChild(ta);
  textareaRow.appendChild(textWrapper);

  const buttonsRow = document.createElement('div');
  buttonsRow.className = 'buttons-row';
  const btnWrapper = document.createElement('div');
  btnWrapper.className = 'button-wrapper panel-controls-trailing';
  const msRun = document.createElement('ms-run-button');
  msRun.className = 'composer-send-button';
  const runBtn = document.createElement('button');
  runBtn.type = 'submit';
  runBtn.className = 'mat-mdc-tooltip-trigger ctrl-enter-submits ms-button-primary';
  runBtn.textContent = 'Run  Ctrl  keyboard_return';
  runBtn.setAttribute('aria-disabled', 'true');
  msRun.appendChild(runBtn);
  btnWrapper.appendChild(msRun);
  buttonsRow.appendChild(btnWrapper);
  boxContainer.append(textareaRow, buttonsRow);
  promptBox.appendChild(boxContainer);
  footer.appendChild(promptBox);
  document.body.appendChild(footer);

  const sentMessages: string[] = [];
  let busy = false;
  const syncRun = () => {
    if (busy) {
      runBtn.textContent = 'Stop';
      runBtn.setAttribute('aria-label', 'Stop');
      runBtn.removeAttribute('aria-disabled');
    } else {
      runBtn.textContent = 'Run  Ctrl  keyboard_return';
      runBtn.removeAttribute('aria-label');
      if (ta.value.trim()) runBtn.removeAttribute('aria-disabled');
      else runBtn.setAttribute('aria-disabled', 'true');
    }
  };
  ta.addEventListener('input', syncRun);
  runBtn.addEventListener('click', () => {
    if (busy || runBtn.getAttribute('aria-disabled') === 'true') return;
    sentMessages.push(ta.value);
    ta.value = '';
    syncRun();
  });

  const appendUserTurn = (id: string, text: string): HTMLElement => {
    const host = document.createElement('ms-chat-turn');
    host.id = id;
    const turn = document.createElement('div');
    turn.className = 'virtual-scroll-container user-prompt-container';
    turn.setAttribute('data-turn-role', 'User');
    const chunk = document.createElement('ms-text-chunk');
    const inner = document.createElement('div');
    inner.textContent = text;
    chunk.appendChild(inner);
    turn.appendChild(chunk);
    host.appendChild(turn);
    sessionContent.appendChild(host);
    return turn;
  };

  const appendModelTurn = (id: string) => {
    const host = document.createElement('ms-chat-turn');
    host.id = id;
    const turn = document.createElement('div');
    turn.className = 'virtual-scroll-container model-prompt-container';
    turn.setAttribute('data-turn-role', 'Model');
    const chunk = document.createElement('ms-text-chunk');
    const block = document.createElement('div');
    block.className = 'function-block';
    chunk.appendChild(block);
    turn.appendChild(chunk);
    host.appendChild(turn);
    sessionContent.appendChild(host);
    return { turn, block };
  };

  return { ta, runBtn, sentMessages, appendUserTurn, appendModelTurn };
}

function setupStoresAndAdapter(): AIStudioAdapter {
  const adapter = new AIStudioAdapter();
  const noop = () => {};
  (adapter as any).context = {
    logger: { debug: noop, info: noop, warn: noop, error: noop },
    eventBus: { emit: noop, on: noop, off: noop },
    stores: { ui: useUIStore.getState(), tool: useToolStore.getState() },
  };
  useUIStore.setState(state => ({
    ...state,
    preferences: {
      ...state.preferences,
      autoExecute: true,
      autoInsert: true,
      autoSubmit: true,
      autoDiscovery: true,
      autoExecuteDelay: 0,
      autoInsertDelay: 0,
      autoSubmitDelay: 0,
    },
  }));
  useAdapterStore.setState(state => ({
    ...state,
    activeAdapterName: adapter.name,
    lastAdapterError: null,
    getActiveAdapter: () => ({ plugin: adapter, instance: adapter, status: 'active' }),
  }) as any);
  return adapter;
}

function submitPrompt(page: MockPage, text: string): number {
  page.ta.value = text;
  page.ta.dispatchEvent(new Event('input', { bubbles: true }));
  page.runBtn.dispatchEvent(makeTrustedEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
  return page.sentMessages.length;
}

function jsonlFor(calls: Array<{ name: string; id: number; params: Record<string, unknown> }>): string {
  return calls
    .flatMap(call => [
      JSON.stringify({ type: 'function_call_start', name: call.name, call_id: call.id }),
      ...Object.entries(call.params).map(([key, value]) => JSON.stringify({ type: 'parameter', key, value })),
      JSON.stringify({ type: 'function_call_end', call_id: call.id }),
    ])
    .join('\n');
}

function renderModelPre(page: MockPage, id: string, text: string, current = false): HTMLPreElement {
  const { block } = page.appendModelTurn(id);
  const pre = document.createElement('pre');
  pre.setAttribute('data-block-id', id);
  pre.textContent = text;
  block.replaceWith(pre);
  assert(renderFunctionCall(pre, { current }), `card ${id} rendered`);
  return pre;
}

async function bridgeAudit(bridgeUrl: string): Promise<any> {
  const res = await fetch(`${bridgeUrl}/audit`);
  assert(res.ok, 'audit endpoint reachable');
  return (await res.json()).stats;
}

async function main(): Promise<void> {
  window.__setMockHost('aistudio.google.com');
  window.__setMockPath('/prompts/hybrid-closed-loop');
  const bridgeUrl = window.__testEnv?.bridgeUrl;
  if (!bridgeUrl) {
    results.push({ name: 'hybrid closed loop', pass: false, error: 'missing window.__testEnv.bridgeUrl' });
    window.__testResults = results;
    window.__testsDone = true;
    return;
  }

  const originalSend = contextBridge.sendMessage.bind(contextBridge);
  const originalInit = contextBridge.initialize;

  try {
    const inventoryRes = await fetch(`${bridgeUrl}/inventory`);
    assert(inventoryRes.ok, 'inventory reachable');
    const inventory = await inventoryRes.json();
    const tools: Array<{ name: string; description?: string; inputSchema: unknown }> = inventory.tools;
    assert(tools.length === 34, `true tools/list exposes 34 tools, got ${tools.length}`);

    const DISABLED = 'filesystem.set_permissions';
    const records = tools.map(tool => ({
      name: tool.name,
      description: tool.description || '',
      schema: JSON.stringify(tool.inputSchema),
      input_schema: tool.inputSchema,
    }));
    const enabled = new Set(records.map(tool => tool.name).filter(name => name !== DISABLED));
    useToolStore.setState({
      availableTools: records as any,
      enabledTools: enabled,
      isLoadingEnablement: false,
      toolExecutions: {},
      isExecuting: false,
    });
    useConnectionStore.setState({ status: 'connected' } as any);

    const enabledRecords = records.filter(tool => enabled.has(tool.name));
    const prompt = generateInstructionsForPreferences({ promptMode: 'compact' }, enabledRecords);
    assert(prompt.includes('- filesystem.read_file'), 'prompt lists the ordinary core tool');
    assert(prompt.includes('git_diff'), 'prompt lists the deferred tool preview');
    assert(!prompt.includes(DISABLED), 'prompt omits the disabled tool');
    const indexSection = prompt.split('TOOL INDEX (core + on-demand)')[1].split('DISCOVERY')[0];
    const coreLines = indexSection.split(/\r?\n/).filter(line => line.startsWith('- ') && !line.startsWith('- More '));
    assert(coreLines.length === 21, `prompt has 21 core tools, got ${coreLines.length}`);
    assert(/More webcodex\.\* \(12\)/.test(indexSection), 'prompt defers 12 WebCodex tools');

    (contextBridge as any).sendMessage = async (target: string, type: string, payload: any, options?: any) => {
      if (type === 'mcp:call-tool') {
        const response = await fetch(`${bridgeUrl}/call`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: payload.toolName, arguments: payload.args }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'bridge call failed');
        return (body.content || []).map((part: { text?: string }) => part.text || '').join('\n');
      }
      return originalSend(target, type, payload, options);
    };
    (window as any).mcpClient = mcpClient;

    const page = mountAistudioDom();
    setupStoresAndAdapter();
    initializeAistudioTurnGate();
    await automationService.initialize();

    // Batch 1: local lookup/schema cards + one ordinary core tool + one deferred tool.
    const firstBatch = jsonlFor([
      { name: 'tool_lookup', id: 11, params: { query: 'git_diff' } },
      { name: 'get_tool_schema', id: 12, params: { names: ['webcodex.git_diff'] } },
      { name: 'filesystem.read_file', id: 13, params: { path: '/tmp/readme.txt' } },
      { name: 'webcodex.git_diff', id: 14, params: { project_id: 'proj-42' } },
    ]);
    const promptCount = submitPrompt(page, 'Use the selected tools');
    assert(promptCount === 1, `first prompt sent, got ${promptCount}`);
    page.appendUserTurn('user-hybrid-1', page.sentMessages[0]);
    await sleep(20);
    renderModelPre(page, 'model-hybrid-1', firstBatch);

    await waitFor(
      () => page.sentMessages.length >= promptCount + 1,
      10000,
      'first tool batch did not return a user transcript message',
    );
    const sent = page.sentMessages[promptCount];
    assert(page.sentMessages.length === promptCount + 1, `one result send, got ${page.sentMessages.length - promptCount}`);
    assert((sent.match(/<function_result\b/g) || []).length === 4, 'four result blocks: lookup, schema, core, deferred');
    assert(sent.includes('"required":["project_id"]'), 'the required schema field reaches the transcript');
    assert(sent.includes('webcodex.git_diff'), 'lookup/schema names the deferred tool');

    const markers = Array.from(new Set(sent.match(/HYBRID_MARKER_[0-9a-f]{16}/g) || []));
    assert(markers.length === 2, `two distinct execution markers, got ${markers.length}`);
    for (const marker of markers) assert(count(sent, marker) === 1, `marker appears exactly once in transcript: ${marker}`);

    // Expand each executed result panel and confirm markers are present and unique there too.
    let expandedText = '';
    for (const panel of Array.from(document.querySelectorAll<HTMLElement>('.function-results-panel'))) {
      panel.querySelector<HTMLElement>('.result-header')?.click();
      expandedText += `\n${panel.textContent || ''}`;
    }
    for (const marker of markers) assert(count(expandedText, marker) === 1, `expanded result shows marker once: ${marker}`);

    let audit = await bridgeAudit(bridgeUrl);
    assert(audit.toolCounts['filesystem.read_file'] === 1, 'core tool executed once');
    assert(audit.toolCounts['webcodex.git_diff'] === 1, 'deferred tool executed once');
    assert(audit.toolCounts[DISABLED] === 0, 'disabled tool never executed');
    assert(audit.totalBusinessToolCalls === 2, 'two business calls for batch 1');

    // History re-render: same call ids/signatures must not replay.
    const sendsBeforeHistory = page.sentMessages.length;
    renderModelPre(page, 'history-hybrid-1', firstBatch, true);
    await sleep(1500);
    assert(page.sentMessages.length === sendsBeforeHistory, 'history re-render must not send');
    const auditAfterHistory = await bridgeAudit(bridgeUrl);
    assert(auditAfterHistory.totalBusinessToolCalls === 2, 'history re-render must not execute');

    // Batch 2: a disabled real tool card must be skipped by the AI Studio enablement gate.
    const disabledBatch = jsonlFor([{ name: DISABLED, id: 15, params: { path: '/tmp/locked' } }]);
    const beforeSecond = page.sentMessages.length;
    const promptCount2 = submitPrompt(page, 'Try the disabled tool');
    assert(promptCount2 === beforeSecond + 1, `second prompt sent, got ${promptCount2} from ${beforeSecond}`);
    page.appendUserTurn('user-hybrid-2', page.sentMessages[promptCount2 - 1]);
    await sleep(20);
    renderModelPre(page, 'model-hybrid-2', disabledBatch);
    await sleep(1600);
    assert(page.sentMessages.length === promptCount2, 'disabled card must not produce a tool-result send');
    assert(!inputChips.hasPendingChips(), 'disabled card leaves no pending result chips');
    assert(page.ta.value === '', 'disabled card leaves the composer empty');
    const disabledCard = [...document.querySelectorAll<HTMLElement>('.function-block')].find(block =>
      (block.textContent || '').includes(DISABLED),
    );
    assert(!!disabledCard, 'disabled card is present in the page');
    assert(disabledCard!.querySelector('.function-result-success') === null, 'disabled card has no result chip');
    assert(disabledCard!.querySelector('.function-result-error') === null, 'disabled card has no error chip');
    const auditAfterDisabled = await bridgeAudit(bridgeUrl);
    assert(auditAfterDisabled.toolCounts[DISABLED] === 0, 'disabled tool audit stays zero');
    assert(auditAfterDisabled.totalBusinessToolCalls === 2, 'disabled attempt adds no business call');

    results.push({ name: 'hybrid browser closed loop: live tools/list -> prompt -> cards -> send', pass: true });
  } catch (err) {
    results.push({
      name: 'hybrid browser closed loop: live tools/list -> prompt -> cards -> send',
      pass: false,
      error: err instanceof Error ? err.stack || err.message : String(err),
    });
  } finally {
    (contextBridge as any).sendMessage = originalSend;
    (contextBridge as any).initialize = originalInit;
    mcpClient.cleanup();
    inputChips.teardown();
    automationService.cleanup();
    __resetAistudioTurnGateForTests();
    delete (window as any).mcpClient;
    delete (window as any).__mcpAvailableToolNames;
    delete (window as any).__mcpToolEnablement;
    window.__testResults = results;
    window.__testsDone = true;
  }
}

void main();
