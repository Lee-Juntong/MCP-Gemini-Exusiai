import test from 'node:test';
import assert from 'node:assert/strict';

// Install mock chrome.storage.local before importing tool.store
const storageMap = new Map<string, any>();
let storageGetImpl: ((keys: any) => Promise<Record<string, any>>) | null = null;

(globalThis as any).chrome = {
  storage: {
    local: {
      get: async (keys: any) => {
        if (storageGetImpl) return storageGetImpl(keys);
        const list = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, any> = {};
        for (const k of list) {
          if (storageMap.has(k)) out[k] = storageMap.get(k);
        }
        return out;
      },
      set: async (obj: Record<string, any>) => {
        for (const [k, v] of Object.entries(obj)) storageMap.set(k, v);
      },
      remove: async (key: string) => {
        storageMap.delete(key);
      },
    },
  },
};

const { useToolStore } = await import('./tool.store');

const mkTool = (name: string) => ({ name, description: name, input_schema: {}, schema: '{}' });

test('setAvailableTools never clears enabledTools synchronously and bumps catalogRevision only on name-set change', async () => {
  storageMap.clear();
  storageGetImpl = null;
  useToolStore.setState({
    availableTools: [],
    enabledTools: new Set(['t1']),
    isLoadingEnablement: false,
    catalogListVerified: false,
    enablementLoadedOk: false,
    isRefreshingCatalog: false,
    catalogRevision: 0,
  });

  let resolveRead!: (v: Record<string, any>) => void;
  storageGetImpl = () => new Promise(r => { resolveRead = r; });

  useToolStore.getState().setAvailableTools([mkTool('t1'), mkTool('t2')], { verified: true });
  // Immediately after setAvailableTools, enabledTools is NOT cleared to empty
  assert.equal(useToolStore.getState().enabledTools.has('t1'), true);
  assert.equal(useToolStore.getState().catalogListVerified, true);
  assert.equal(useToolStore.getState().isLoadingEnablement, true);
  assert.equal(useToolStore.getState().enablementLoadedOk, false);
  const revAfterFirst = useToolStore.getState().catalogRevision;
  assert.equal(revAfterFirst, 1);

  resolveRead({});
  await new Promise(r => setTimeout(r, 10));
  assert.equal(useToolStore.getState().isLoadingEnablement, false);
  assert.equal(useToolStore.getState().enablementLoadedOk, true);
  assert.equal(useToolStore.getState().enabledTools.has('t2'), true);

  // Same tool name set does not bump catalogRevision
  storageGetImpl = null;
  useToolStore.getState().setAvailableTools([mkTool('t1'), mkTool('t2')], { verified: true });
  assert.equal(useToolStore.getState().catalogRevision, revAfterFirst);
  await new Promise(r => setTimeout(r, 10));
});

test('readToolEnablementStorage failure keeps enablementLoadedOk false', async () => {
  storageGetImpl = async () => { throw new Error('storage boom'); };
  useToolStore.getState().setAvailableTools([mkTool('t1')], { verified: true });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(useToolStore.getState().isLoadingEnablement, false);
  assert.equal(useToolStore.getState().enablementLoadedOk, false);
  storageGetImpl = null;
});

test('single-tool toggle during loading is merged when storage read finishes and restores enablementLoadedOk', async () => {
  storageMap.clear();
  storageMap.set('mcp_tool_enablement', ['t1', 't2']);
  storageMap.set('mcp_tool_known', ['t1', 't2']);

  let resolveRead!: (v: Record<string, any>) => void;
  storageGetImpl = () => new Promise(r => { resolveRead = r; });

  useToolStore.getState().setAvailableTools([mkTool('t1'), mkTool('t2')], { verified: true });
  assert.equal(useToolStore.getState().isLoadingEnablement, true);

  // User disables t2 while enablement is still loading
  useToolStore.getState().disableTool('t2');

  resolveRead({
    mcp_tool_enablement: ['t1', 't2'],
    mcp_tool_known: ['t1', 't2'],
  });
  await new Promise(r => setTimeout(r, 15));

  assert.equal(useToolStore.getState().isLoadingEnablement, false);
  assert.equal(useToolStore.getState().enablementLoadedOk, true);
  assert.equal(useToolStore.getState().enabledTools.has('t1'), true);
  assert.equal(useToolStore.getState().enabledTools.has('t2'), false);
  assert.deepEqual(storageMap.get('mcp_tool_enablement'), ['t1']);
  storageGetImpl = null;
});

test('invalidateUnknownCatalog revokes catalogListVerified and bumps catalogRevision without clearing enabledTools', () => {
  useToolStore.setState({
    enabledTools: new Set(['t1']),
    catalogListVerified: true,
    catalogRevision: 5,
  });
  useToolStore.getState().invalidateUnknownCatalog();
  assert.equal(useToolStore.getState().catalogListVerified, false);
  assert.equal(useToolStore.getState().catalogRevision, 6);
  assert.equal(useToolStore.getState().enabledTools.has('t1'), true);
});

test('setAvailableTools defaults catalogListVerified to false (fail-closed) when verified option is omitted', () => {
  useToolStore.setState({
    availableTools: [],
    catalogListVerified: true,
    catalogRevision: 0,
  });
  useToolStore.getState().setAvailableTools([mkTool('webcodex.run_shell')]);
  assert.equal(useToolStore.getState().catalogListVerified, false);
});

