// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Bounded integration check for the tool-call error metadata path:
 * background-shaped ResponseMessage -> Chrome message carrier -> production ContextBridge ->
 * production mcpClient.callTool -> schema hint with the same authoritative metadata.
 *
 * The carrier is mocked; both production handlers and the production classifier are used.
 */

import { mcpClient } from '@src/core/mcp-client';
import { useConnectionStore } from '@src/stores/connection.store';
import { useToolStore } from '@src/stores/tool.store';
import { classifyThrownToolError } from '@extension/shared';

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

const runTest = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    results.push({ name, pass: true });
  } catch (error: any) {
    results.push({ name, pass: false, error: error?.stack || String(error) });
  }
};

const installTool = (): void => {
  useConnectionStore.setState(state => ({ ...state, status: 'connected' }));
  useToolStore.setState(state => ({
    ...state,
    availableTools: [
      {
        name: 'webcodex.run_shell',
        description: 'Run shell',
        schema: JSON.stringify({
          type: 'object',
          properties: { project: { type: 'string' }, command: { type: 'string' } },
          required: ['project', 'command'],
        }),
        input_schema: {
          type: 'object',
          properties: { project: { type: 'string' }, command: { type: 'string' } },
          required: ['project', 'command'],
        },
      },
    ] as any,
    enabledTools: new Set(['webcodex.run_shell']),
    isLoadingEnablement: false,
  }));
};

const makeSdk400 = (): Error => {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 7,
    error: {
      code: -32602,
      message: 'Input validation error: invalid arguments; expected project, received project_id',
      data: { expected: { project: 'string' } },
    },
  });
  const error = new Error(`Streamable HTTP error: Error POSTing to endpoint: ${body}`) as Error & { code?: number };
  error.code = 400;
  return error;
};

const callWithResponse = async (
  response: Record<string, any>,
  toolName = 'webcodex.run_shell',
): Promise<{ result?: any; error?: any; calls: number }> => {
  const runtime = (window as any).chrome.runtime;
  const original = runtime.sendMessage;
  let calls = 0;
  runtime.sendMessage = (message: any, callback: (response: any) => void) => {
    if (message?.type !== 'mcp:call-tool') {
      callback({ success: true, payload: {} });
      return;
    }
    calls++;
    callback(response);
  };
  try {
    try {
      const result = await mcpClient.callTool(toolName, { project_id: '~p1', command: 'x' });
      return { result, calls };
    } catch (error) {
      return { error, calls };
    }
  } finally {
    runtime.sendMessage = original;
  }
};

async function main(): Promise<void> {
  await runTest('background ResponseMessage errorMeta survives the Chrome carrier and mcpClient schema hint', async () => {
    installTool();
    const raw = makeSdk400();
    const meta = classifyThrownToolError(raw);
    assert(meta?.kind === 'invalid_params', 'the production classifier must classify the SDK-shaped 400');

    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: raw.message,
      errorMeta: meta,
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });

    assert(!!error, 'mcpClient.callTool must reject');
    assert(calls === 1, `invalid_params must not be retried by the message carrier, got ${calls}`);
    assert(error.toolErrorMeta?.kind === 'invalid_params', 'authoritative kind must survive mcpClient');
    assert(error.toolErrorMeta?.code === -32602, 'JSON-RPC code must survive');
    assert(error.toolErrorMeta?.httpStatus === 400, 'HTTP status must survive');
    assert(String(error.message).includes('-32602'), 'native JSON-RPC error must be preserved');
    assert(String(error.message).includes('Expected input_schema'), 'schema hint must be appended with metadata intact');
  });

  await runTest('successful tool text mentioning errors is returned without any recovery classification', async () => {
    installTool();
    const { result, error } = await callWithResponse({
      type: 'mcp:call-tool:response',
      payload: {
        content: [{ type: 'text', text: 'Unknown tool 400 invalid arguments from project stdout' }],
        isError: false,
      },
      success: true,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!error, 'successful text must not reject');
    assert(String(result?.content?.[0]?.text).includes('Unknown tool 400'), 'success text must be preserved');
  });

  await runTest('browser tool errors are not classified from their message text', async () => {
    installTool();
    const raw = makeSdk400();
    const { error } = await callWithResponse(
      {
        type: 'mcp:call-tool:response',
        error: raw.message,
        success: false,
        origin: 'background',
        timestamp: Date.now(),
      },
      'browser_read_tab',
    );
    assert(!!error, 'browser tool error must reject');
    assert(!error.toolErrorMeta, 'browser tool errors must not receive remote-tool recovery classification');
  });

  await runTest('MCP -32001 request timeout is not retried and does not falsely disconnect the client', async () => {
    installTool();
    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: 'MCP error -32001: Request timed out',
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!!error, 'timeout must reject');
    assert(calls === 1, `timed-out tool call must not be retried, got ${calls}`);
    assert(
      useConnectionStore.getState().status === 'connected',
      `per-call timeout must keep connection connected, got ${useConnectionStore.getState().status}`,
    );
  });

  await runTest('non-400 tool runtime error is not retried and keeps the connection connected', async () => {
    installTool();
    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: 'Command exited with code 1',
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!!error, 'runtime tool error must reject');
    assert(calls === 1, `background-returned tool error must not be retried, got ${calls}`);
    assert(
      useConnectionStore.getState().status === 'connected',
      `runtime tool error must keep connection connected, got ${useConnectionStore.getState().status}`,
    );
  });

  await runTest('HTTP 400 -32602 mentioning timeout_secs and connection keeps the client connected', async () => {
    installTool();
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      error: {
        code: -32602,
        message: 'invalid arguments: timeout_secs and connection fields are invalid',
      },
    });
    const raw = new Error(`Streamable HTTP error: Error POSTing to endpoint: ${body}`) as Error & { code?: number };
    raw.code = 400;
    const meta = classifyThrownToolError(raw);
    assert(meta?.kind === 'invalid_params', '400 -32602 must classify as invalid_params');

    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: raw.message,
      errorMeta: meta,
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!!error, 'structured 400 must reject');
    assert(calls === 1, `structured 400 must not be retried, got ${calls}`);
    assert(
      useConnectionStore.getState().status === 'connected',
      `structured 400 mentioning timeout_secs/connection must keep connection connected, got ${useConnectionStore.getState().status}`,
    );
  });

  await runTest('undelivered MV3 IPC wake-up error retries mcp:call-tool once and succeeds', async () => {
    installTool();
    const runtime = (window as any).chrome.runtime;
    const originalSend = runtime.sendMessage;
    let calls = 0;
    runtime.sendMessage = (message: any, callback: (response?: any) => void) => {
      if (message?.type !== 'mcp:call-tool') {
        runtime.lastError = undefined;
        callback({ success: true, payload: {} });
        return;
      }
      calls++;
      if (calls === 1) {
        runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
        callback(undefined);
        runtime.lastError = undefined;
        return;
      }
      runtime.lastError = undefined;
      callback({
        type: 'mcp:call-tool:response',
        payload: { content: [{ type: 'text', text: 'woke up ok' }], isError: false },
        success: true,
        origin: 'background',
        timestamp: Date.now(),
      });
    };
    try {
      const result = await mcpClient.callTool('webcodex.run_shell', { project: '~p1', command: 'echo ok' });
      assert(calls === 2, `undelivered IPC cold-start error should retry once (2 attempts), got ${calls}`);
      assert(result?.content?.[0]?.text === 'woke up ok', 'retry should return tool result');
      assert(useConnectionStore.getState().status === 'connected', 'client should remain connected');
    } finally {
      runtime.lastError = undefined;
      runtime.sendMessage = originalSend;
    }
  });

  await runTest('ambiguous port-closed IPC error does not retry mcp:call-tool and does not disconnect', async () => {
    installTool();
    const runtime = (window as any).chrome.runtime;
    const originalSend = runtime.sendMessage;
    let calls = 0;
    runtime.sendMessage = (message: any, callback: (response?: any) => void) => {
      if (message?.type !== 'mcp:call-tool') {
        runtime.lastError = undefined;
        callback({ success: true, payload: {} });
        return;
      }
      calls++;
      runtime.lastError = {
        message: 'A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received',
      };
      callback(undefined);
      runtime.lastError = undefined;
    };
    try {
      let caught: any;
      try {
        await mcpClient.callTool('webcodex.run_shell', { project: '~p1', command: 'echo ok' });
      } catch (error) {
        caught = error;
      }
      assert(!!caught, 'port-closed IPC error must reject');
      assert(calls === 1, `port-closed tool call must not be retried, got ${calls}`);
      assert(
        useConnectionStore.getState().status === 'connected',
        `port-closed IPC error must keep connection connected, got ${useConnectionStore.getState().status}`,
      );
    } finally {
      runtime.lastError = undefined;
      runtime.sendMessage = originalSend;
    }
  });

  await runTest('genuine connection error still marks client disconnected without retrying tool execution', async () => {
    installTool();
    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: 'connect ECONNREFUSED 127.0.0.1:3006',
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!!error, 'ECONNREFUSED must reject');
    assert(calls === 1, `background-returned connection error on tool call must not retry, got ${calls}`);
    assert(
      useConnectionStore.getState().status !== 'connected',
      `ECONNREFUSED should mark client disconnected/error, got ${useConnectionStore.getState().status}`,
    );
  });

  await runTest('control messages like getServerConfig still retry transient IPC failures', async () => {
    installTool();
    const runtime = (window as any).chrome.runtime;
    const originalSend = runtime.sendMessage;
    let calls = 0;
    runtime.sendMessage = (message: any, callback: (response?: any) => void) => {
      if (message?.type !== 'mcp:get-server-config') {
        runtime.lastError = undefined;
        callback({ success: true, payload: {} });
        return;
      }
      calls++;
      if (calls === 1) {
        runtime.lastError = { message: 'The message port closed before a response was received.' };
        callback(undefined);
        runtime.lastError = undefined;
        return;
      }
      runtime.lastError = undefined;
      callback({
        type: 'mcp:get-server-config:response',
        payload: { uri: 'http://localhost:3006/sse', connectionType: 'sse' },
        success: true,
        origin: 'background',
        timestamp: Date.now(),
      });
    };
    try {
      const cfg = await mcpClient.getServerConfig();
      assert(calls === 2, `control message should still retry transient IPC error, got ${calls}`);
      assert(cfg.uri === 'http://localhost:3006/sse', 'control message should return config after retry');
    } finally {
      runtime.lastError = undefined;
      runtime.sendMessage = originalSend;
    }
  });

  await runTest('stale getAvailableTools response never flips catalogListVerified back to true or overwrites newer catalog', async () => {
    const { contextBridge } = await import('@src/core/context-bridge');
    const origSend = (contextBridge as any).sendMessage.bind(contextBridge);
    const pending: Array<{ resolve: (v: any) => void; reject: (err: Error) => void }> = [];
    (contextBridge as any).sendMessage = (target: string, type: string, payload?: any, options?: any) => {
      if (type === 'mcp:get-tools') {
        return new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        });
      }
      if (type === 'mcp:get-connection-status') {
        return Promise.resolve({ status: 'connected', isConnected: true });
      }
      return origSend(target, type, payload, options);
    };
    try {
      // Reset any in-flight state from prior initialization
      (mcpClient as any).inFlightToolsFetch = null;
      (mcpClient as any).inFlightToolsRevision = null;

      // Case A: invalidateUnknownCatalog occurs mid-flight -> stale response must NOT flip verified=true or overwrite
      useConnectionStore.setState({ status: 'connected' });
      useToolStore.setState({
        availableTools: [{ name: 'initial.tool', description: 'Init', schema: '{}' }],
        catalogListVerified: false,
        catalogRevision: 10,
        isRefreshingCatalog: false,
      });
      const p1 = mcpClient.getAvailableTools(true);
      assert(pending.length === 1, 'expected first mcp:get-tools request');
      useToolStore.getState().invalidateUnknownCatalog();
      assert(useToolStore.getState().catalogRevision === 11, 'catalogRevision must bump on invalidate');
      pending.shift()!.resolve([{ name: 'stale.tool', description: 'Stale' }, { name: '' }, null]);
      await p1;
      assert(useToolStore.getState().catalogListVerified === false, 'stale response must not restore catalogListVerified');
      assert(
        useToolStore.getState().availableTools.map(t => t.name).join(',') === 'initial.tool',
        'stale response must not overwrite store catalog',
      );

      // Case B: handleToolUpdate pushes newer catalog mid-flight -> stale response must NOT overwrite newer catalog
      useToolStore.setState({
        availableTools: [{ name: 'old.tool', description: 'Old', schema: '{}' }],
        catalogListVerified: false,
        catalogRevision: 20,
        isRefreshingCatalog: false,
      });
      const p2 = mcpClient.getAvailableTools(true);
      assert(pending.length === 1, 'expected second mcp:get-tools request');
      (mcpClient as any).handleToolUpdate([{ name: 'fresh.tool', description: 'Fresh' }, { name: '' }]);
      assert(useToolStore.getState().catalogListVerified === true, 'fresh tool update should verify catalog');
      assert(useToolStore.getState().availableTools.map(t => t.name).join(',') === 'fresh.tool', 'fresh catalog stored');
      pending.shift()!.resolve([{ name: 'stale.tool2', description: 'Stale2' }]);
      await p2;
      assert(useToolStore.getState().catalogListVerified === true, 'fresh verification preserved');
      assert(
        useToolStore.getState().availableTools.map(t => t.name).join(',') === 'fresh.tool',
        'stale response must not overwrite fresh handleToolUpdate catalog',
      );

      // Case C: stale rejection after a newer request started must NOT invalidate newer verified catalog
      useToolStore.setState({
        availableTools: [{ name: 'base.tool', description: 'Base', schema: '{}' }],
        catalogListVerified: false,
        catalogRevision: 30,
        isRefreshingCatalog: false,
      });
      const pOld = mcpClient.getAvailableTools(true);
      const oldReq = pending.shift()!;
      useToolStore.getState().invalidateUnknownCatalog();
      const pNew = mcpClient.getAvailableTools(true);
      const newReq = pending.shift()!;
      newReq.resolve([{ name: 'newest.tool', description: 'Newest' }]);
      await pNew;
      assert(useToolStore.getState().catalogListVerified === true, 'newer request verified catalog');
      oldReq.reject(new Error('stale network timeout'));
      let oldFailed = false;
      try { await pOld; } catch { oldFailed = true; }
      assert(oldFailed, 'stale failed request should reject its caller');
      assert(useToolStore.getState().catalogListVerified === true, 'stale rejection must not invalidate newer verified catalog');
      assert(useToolStore.getState().availableTools.map(t => t.name).join(',') === 'newest.tool', 'newer catalog remains intact');
    } finally {
      (contextBridge as any).sendMessage = origSend;
    }
  });

  window.__testResults = results;
  window.__testsDone = true;
}

void main();
