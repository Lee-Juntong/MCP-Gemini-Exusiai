import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_UNKNOWN_AUTO_CORRECTION_ROUNDS,
  captureUnknownRecoveryProgress,
  claimUnknownRecoveryRound,
  classifyToolCallEligibility,
  getUnknownRecoveryRoundsSpent,
  isUnknownCatalogReady,
  isUnknownRecoveryDetail,
  markUnknownRecoveryRoundDelivered,
  noteUnknownNewTask,
  recordUnknownRecoveryAuthority,
  releaseUnknownRecoveryRound,
  resetUnknownRecoveryBudgetForTests,
  takeUnknownRecoveryAuthority,
} from './unknownToolPolicy';

test('classifyToolCallEligibility handles all 6 states without enabled->available fallback', () => {
  const available = ['webcodex.run_shell', 'webcodex.read_files', 'browser_click'];
  const enabled = ['webcodex.run_shell'];

  assert.equal(
    classifyToolCallEligibility({
      toolName: 'tool_lookup',
      availableToolNames: available,
      enabledTools: enabled,
      catalogReady: false,
      autoExecute: false,
      isMetaTool: true,
    }),
    'meta',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'tool_lookup',
      availableToolNames: available,
      enabledTools: [],
      catalogReady: true,
      autoExecute: true,
      isMetaTool: true,
    }),
    'unready',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'webcodex.run_shell',
      availableToolNames: available,
      enabledTools: enabled,
      catalogReady: false,
      autoExecute: true,
      isMetaTool: false,
    }),
    'known-enabled',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'webcodex.read_files',
      availableToolNames: available,
      enabledTools: enabled,
      catalogReady: true,
      autoExecute: true,
      isMetaTool: false,
    }),
    'known-disabled',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'browser_click',
      availableToolNames: available,
      enabledTools: enabled,
      catalogReady: true,
      autoExecute: true,
      isMetaTool: false,
    }),
    'browser-disabled',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'browser_click',
      availableToolNames: available,
      enabledTools: [...enabled, 'browser_click'],
      catalogReady: false,
      autoExecute: true,
      isMetaTool: false,
    }),
    'known-enabled',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'google:search',
      availableToolNames: available,
      enabledTools: enabled,
      catalogReady: true,
      autoExecute: true,
      isMetaTool: false,
    }),
    'unknown-recovery',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'google:search',
      availableToolNames: available,
      enabledTools: enabled,
      catalogReady: false,
      autoExecute: true,
      isMetaTool: false,
    }),
    'unready',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'google:search',
      availableToolNames: available,
      enabledTools: [],
      catalogReady: true,
      autoExecute: true,
      isMetaTool: false,
    }),
    'unready',
  );
  assert.equal(
    classifyToolCallEligibility({
      toolName: 'google:search',
      availableToolNames: available,
      enabledTools: enabled,
      catalogReady: true,
      autoExecute: false,
      isMetaTool: false,
    }),
    'unready',
  );
});

test('isUnknownCatalogReady requires connected, verified, loaded, idle, and non-browser tool', () => {
  const base = {
    catalogListVerified: true,
    enablementLoadedOk: true,
    isLoadingEnablement: false,
    isRefreshingCatalog: false,
    catalogRevision: 1,
    connected: true,
  };
  assert.equal(isUnknownCatalogReady(base, ['webcodex.run_shell']), true);
  assert.equal(isUnknownCatalogReady(base, ['browser_click']), false);
  assert.equal(isUnknownCatalogReady({ ...base, connected: false }, ['webcodex.run_shell']), false);
  assert.equal(isUnknownCatalogReady({ ...base, catalogListVerified: false }, ['webcodex.run_shell']), false);
  assert.equal(isUnknownCatalogReady({ ...base, enablementLoadedOk: false }, ['webcodex.run_shell']), false);
  assert.equal(isUnknownCatalogReady({ ...base, isLoadingEnablement: true }, ['webcodex.run_shell']), false);
  assert.equal(isUnknownCatalogReady({ ...base, isRefreshingCatalog: true }, ['webcodex.run_shell']), false);
});

test('2-round budget deduplicates same roundKey, isolates holderId release, and caps at 2', () => {
  resetUnknownRecoveryBudgetForTests();
  const chain = 'aistudio:1';
  assert.equal(MAX_UNKNOWN_AUTO_CORRECTION_ROUNDS, 2);

  const r1a = claimUnknownRecoveryRound(chain, 'turn-1', 'card-1a');
  assert.equal(r1a.ok, true);
  const r1b = claimUnknownRecoveryRound(chain, 'turn-1', 'card-1b');
  assert.equal(r1b.ok, true);
  assert.equal(r1b.duplicate, true);
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 1);

  // Releasing one sibling card keeps the round active
  releaseUnknownRecoveryRound(chain, 'turn-1', 'card-1a');
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 1);

  // Releasing the last undelivered holder frees the round
  releaseUnknownRecoveryRound(chain, 'turn-1', 'card-1b');
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 0);

  // Spend round 1 (delivered) and round 2 (delivered), then round 3 is exhausted
  assert.equal(claimUnknownRecoveryRound(chain, 'turn-1', 'h1').ok, true);
  markUnknownRecoveryRoundDelivered(chain, 'turn-1');
  releaseUnknownRecoveryRound(chain, 'turn-1', 'h1');
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 1);

  assert.equal(claimUnknownRecoveryRound(chain, 'turn-2', 'h2').ok, true);
  markUnknownRecoveryRoundDelivered(chain, 'turn-2');
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 2);

  const r3 = claimUnknownRecoveryRound(chain, 'turn-3', 'h3');
  assert.equal(r3.ok, false);

  // New user task resets budget immediately
  noteUnknownNewTask(chain);
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 0);
  assert.equal(claimUnknownRecoveryRound(chain, 'turn-3', 'h3').ok, true);
});

test('captureUnknownRecoveryProgress resets same task but never resets a newer task', () => {
  resetUnknownRecoveryBudgetForTests();
  const chain = 'gemini:5';
  assert.equal(claimUnknownRecoveryRound(chain, 'r1', 'h1').ok, true);
  markUnknownRecoveryRoundDelivered(chain, 'r1');
  const reportOldTask = captureUnknownRecoveryProgress(chain);

  // Start a new user task and spend 1 round in the new task
  noteUnknownNewTask(chain);
  assert.equal(claimUnknownRecoveryRound(chain, 'r-new', 'hn').ok, true);
  markUnknownRecoveryRoundDelivered(chain, 'r-new');
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 1);

  // Late completion from old task must NOT reset new task
  reportOldTask();
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 1);

  // Same-task real tool completion DOES reset
  const reportNewTask = captureUnknownRecoveryProgress(chain);
  reportNewTask();
  assert.equal(getUnknownRecoveryRoundsSpent(chain), 0);
});

test('WeakMap authority is one-shot and detects replay', () => {
  const detail = { functionName: 'google:search', result: 'err' };
  recordUnknownRecoveryAuthority(detail, {
    mode: 'auto',
    host: 'gemini',
    toolName: 'google:search',
    catalogRevision: 3,
    resultText: 'err',
    chainKey: 'gemini:1',
    roundKey: '1:t1',
    holderId: 'h1',
  });
  assert.equal(isUnknownRecoveryDetail(detail), true);
  const first = takeUnknownRecoveryAuthority(detail);
  assert.ok(first);
  assert.equal(first.mode, 'auto');
  assert.equal(isUnknownRecoveryDetail(detail), true);
  assert.equal(takeUnknownRecoveryAuthority(detail), null);
});
