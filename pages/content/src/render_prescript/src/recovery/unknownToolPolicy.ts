// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

export const MAX_UNKNOWN_AUTO_CORRECTION_ROUNDS = 2;

export type UnknownRecoveryHost = 'aistudio' | 'aistudio-apps' | 'gemini';

export type ToolCallEligibility =
  | 'meta'
  | 'known-enabled'
  | 'known-disabled'
  | 'browser-disabled'
  | 'unknown-recovery'
  | 'unready';

export interface UnknownCatalogState {
  catalogListVerified: boolean;
  enablementLoadedOk: boolean;
  isLoadingEnablement: boolean;
  isRefreshingCatalog: boolean;
  catalogRevision: number;
  connected: boolean;
}

export interface ToolCallEligibilityInput {
  toolName: string;
  availableToolNames: ReadonlySet<string> | readonly string[] | null | undefined;
  enabledTools: ReadonlySet<string> | readonly string[] | null | undefined;
  catalogReady: boolean;
  autoExecute: boolean;
  isMetaTool: boolean;
}

export interface UnknownRecoveryAuthority {
  mode: 'auto' | 'manual';
  host: UnknownRecoveryHost;
  toolName: string;
  callId?: string;
  invocationId?: string | null;
  catalogRevision: number;
  resultText: string;
  chainKey?: string;
  roundKey?: string;
  holderId?: string;
}

const toReadonlySet = (input: ReadonlySet<string> | readonly string[] | null | undefined): ReadonlySet<string> => {
  if (!input) return new Set<string>();
  return input instanceof Set ? input : new Set(input);
};

export const hasNonBrowserToolName = (
  availableToolNames: ReadonlySet<string> | readonly string[] | null | undefined,
): boolean => {
  if (!availableToolNames) return false;
  for (const name of availableToolNames) {
    if (typeof name === 'string' && name.length > 0 && !name.startsWith('browser_')) {
      return true;
    }
  }
  return false;
};

export const isUnknownCatalogReady = (
  state: UnknownCatalogState | null | undefined,
  availableToolNames: ReadonlySet<string> | readonly string[] | null | undefined,
): boolean =>
  Boolean(
    state &&
      state.connected &&
      state.catalogListVerified &&
      state.enablementLoadedOk &&
      !state.isLoadingEnablement &&
      !state.isRefreshingCatalog &&
      hasNonBrowserToolName(availableToolNames),
  );

export const classifyToolCallEligibility = (input: ToolCallEligibilityInput): ToolCallEligibility => {
  const toolName = input.toolName;
  if (!toolName) return 'unready';

  const enabledSet = toReadonlySet(input.enabledTools);
  if (input.isMetaTool) {
    return enabledSet.size > 0 ? 'meta' : 'unready';
  }

  const enabled = enabledSet.has(toolName);
  if (toolName.startsWith('browser_')) {
    return enabled ? 'known-enabled' : 'browser-disabled';
  }
  if (enabled) {
    return 'known-enabled';
  }

  const availableSet = toReadonlySet(input.availableToolNames);
  if (availableSet.has(toolName)) {
    return 'known-disabled';
  }

  if (!input.catalogReady || enabledSet.size === 0 || !input.autoExecute) {
    return 'unready';
  }

  return 'unknown-recovery';
};

interface RoundRecord {
  holders: Set<string>;
  delivered: boolean;
}

interface ChainState {
  rounds: Map<string, RoundRecord>;
}

const chainStates = new Map<string, ChainState>();

export type ClaimUnknownRoundResult =
  | { ok: true; duplicate: boolean; roundsSpent: number }
  | { ok: false; reason: 'exhausted'; roundsSpent: number };

export const claimUnknownRecoveryRound = (
  chainKey: string,
  roundKey: string,
  holderId: string,
): ClaimUnknownRoundResult => {
  let chain = chainStates.get(chainKey);
  if (!chain) {
    chain = { rounds: new Map() };
    chainStates.set(chainKey, chain);
  }

  const existing = chain.rounds.get(roundKey);
  if (existing) {
    existing.holders.add(holderId);
    return { ok: true, duplicate: true, roundsSpent: chain.rounds.size };
  }

  if (chain.rounds.size >= MAX_UNKNOWN_AUTO_CORRECTION_ROUNDS) {
    return { ok: false, reason: 'exhausted', roundsSpent: chain.rounds.size };
  }

  chain.rounds.set(roundKey, { holders: new Set([holderId]), delivered: false });
  return { ok: true, duplicate: false, roundsSpent: chain.rounds.size };
};

export const releaseUnknownRecoveryRound = (chainKey: string, roundKey: string, holderId: string): void => {
  const chain = chainStates.get(chainKey);
  if (!chain) return;
  const record = chain.rounds.get(roundKey);
  if (!record) return;
  record.holders.delete(holderId);
  if (!record.delivered && record.holders.size === 0) {
    chain.rounds.delete(roundKey);
    if (chain.rounds.size === 0) {
      chainStates.delete(chainKey);
    }
  }
};

export const markUnknownRecoveryRoundDelivered = (chainKey: string, roundKey: string): void => {
  const record = chainStates.get(chainKey)?.rounds.get(roundKey);
  if (!record) return;
  record.delivered = true;
  record.holders.clear();
};

export const captureUnknownRecoveryProgress = (chainKey: string): (() => void) => {
  const captured = chainStates.get(chainKey) ?? null;
  if (!captured) {
    return () => {};
  }
  return () => {
    if (chainStates.get(chainKey) === captured) {
      captured.rounds.clear();
      chainStates.delete(chainKey);
    }
  };
};

export const noteUnknownNewTask = (chainKey: string): void => {
  chainStates.delete(chainKey);
};

export const getUnknownRecoveryRoundsSpent = (chainKey: string): number => {
  return chainStates.get(chainKey)?.rounds.size ?? 0;
};

export const resetUnknownRecoveryBudgetForTests = (): void => {
  chainStates.clear();
};

const authorityMap = new WeakMap<object, UnknownRecoveryAuthority>();
const unknownDetailSet = new WeakSet<object>();

export const recordUnknownRecoveryAuthority = (detail: object, authority: UnknownRecoveryAuthority): void => {
  unknownDetailSet.add(detail);
  authorityMap.set(detail, authority);
};

export const isUnknownRecoveryDetail = (detail: unknown): boolean => {
  return Boolean(detail && typeof detail === 'object' && unknownDetailSet.has(detail as object));
};

export const takeUnknownRecoveryAuthority = (detail: unknown): UnknownRecoveryAuthority | null => {
  if (!detail || typeof detail !== 'object') return null;
  const authority = authorityMap.get(detail as object) ?? null;
  if (authority) {
    authorityMap.delete(detail as object);
  }
  return authority;
};

export interface UnknownAutoInvocation {
  host: UnknownRecoveryHost;
  toolName: string;
  chainKey: string;
  roundKey: string;
  holderId: string;
  catalogRevision: number;
}

const cardAutoInvocationMap = new WeakMap<object, UnknownAutoInvocation>();

export const setUnknownAutoInvocation = (card: object, info: UnknownAutoInvocation): void => {
  cardAutoInvocationMap.set(card, info);
};

export const getUnknownAutoInvocation = (card: object | null | undefined): UnknownAutoInvocation | null => {
  return card ? (cardAutoInvocationMap.get(card) ?? null) : null;
};

export const takeUnknownAutoInvocation = (card: object | null | undefined): UnknownAutoInvocation | null => {
  if (!card) return null;
  const info = cardAutoInvocationMap.get(card) ?? null;
  if (info) {
    cardAutoInvocationMap.delete(card);
  }
  return info;
};

export const clearUnknownAutoInvocation = (card: object | null | undefined): void => {
  if (card) {
    cardAutoInvocationMap.delete(card);
  }
};
