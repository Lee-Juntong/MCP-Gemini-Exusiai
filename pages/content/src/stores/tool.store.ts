import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { eventBus } from '../events';
import { readToolEnablementStorage, saveKnownTools, saveToolEnablementState } from '../utils/storage';
import { resolveEnablement } from './toolEnablement';
import type { Tool, DetectedTool, ToolExecution } from '../types/stores';
import { createLogger } from '@extension/shared/lib/logger';


const logger = createLogger('useToolStore');

export interface ToolState {
  availableTools: Tool[];
  detectedTools: DetectedTool[];
  toolExecutions: Record<string, ToolExecution>; // Store executions by ID
  isExecuting: boolean;
  lastExecutionId: string | null;
  // New: Tool enablement state
  enabledTools: Set<string>; // Set of enabled tool names
  isLoadingEnablement: boolean; // Loading state for tool enablement
  catalogListVerified: boolean;
  enablementLoadedOk: boolean;
  isRefreshingCatalog: boolean;
  catalogRevision: number;
  
  // Actions
  setAvailableTools: (tools: Tool[], options?: { verified?: boolean }) => void;
  setRefreshingCatalog: (refreshing: boolean) => void;
  invalidateUnknownCatalog: () => void;
  addDetectedTool: (tool: DetectedTool) => void;
  clearDetectedTools: () => void;
  startToolExecution: (toolName: string, parameters: Record<string, any>) => string; // Returns execution ID
  updateToolExecution: (execution: Partial<ToolExecution> & { id: string }) => void;
  completeToolExecution: (id: string, result: any, status: 'success' | 'error', error?: string) => void;
  getToolExecution: (id: string) => ToolExecution | undefined;
  // New: Tool enablement actions
  enableTool: (toolName: string) => void;
  disableTool: (toolName: string) => void;
  enableAllTools: () => void;
  disableAllTools: () => void;
  isToolEnabled: (toolName: string) => boolean;
  loadToolEnablementState: () => Promise<void>;
}

let enablementLoadToken = 0;
const pendingToggles = new Map<string, boolean>();

const sameToolNameSet = (prev: Tool[], next: Tool[]): boolean => {
  if (prev.length !== next.length) return false;
  const prevNames = new Set(prev.map(x => x.name));
  if (prevNames.size !== next.length) return false;
  return next.every(x => prevNames.has(x.name));
};

const sameStringSet = (a: Set<string>, b: Set<string>): boolean => {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
};

const initialState: Omit<ToolState, 'setAvailableTools' | 'setRefreshingCatalog' | 'invalidateUnknownCatalog' | 'addDetectedTool' | 'clearDetectedTools' | 'startToolExecution' | 'updateToolExecution' | 'completeToolExecution' | 'getToolExecution' | 'enableTool' | 'disableTool' | 'enableAllTools' | 'disableAllTools' | 'isToolEnabled' | 'loadToolEnablementState'> = {
  availableTools: [],
  detectedTools: [],
  toolExecutions: {},
  isExecuting: false,
  lastExecutionId: null,
  enabledTools: new Set(),
  isLoadingEnablement: false,
  catalogListVerified: false,
  enablementLoadedOk: false,
  isRefreshingCatalog: false,
  catalogRevision: 0,
};

export const useToolStore = create<ToolState>()(
  devtools(
    (set, get) => ({
      ...initialState,

      setAvailableTools: (tools: Tool[], options?: { verified?: boolean }) => {
        set(state => {
          const changed = !sameToolNameSet(state.availableTools, tools);
          const verified = options?.verified === true;
          return {
            availableTools: tools,
            catalogListVerified: verified,
            isLoadingEnablement: true,
            enablementLoadedOk: false,
            catalogRevision: changed ? state.catalogRevision + 1 : state.catalogRevision,
          };
        });
        logger.debug('[ToolStore] Available tools updated:', tools);
        eventBus.emit('tool:list-updated', { tools });
        void get().loadToolEnablementState();
      },

      setRefreshingCatalog: (refreshing: boolean) => {
        set({ isRefreshingCatalog: refreshing });
      },

      invalidateUnknownCatalog: () => {
        set(state => ({
          catalogListVerified: false,
          catalogRevision: state.catalogRevision + 1,
        }));
      },

      addDetectedTool: (tool: DetectedTool) => {
        set(state => ({ detectedTools: [...state.detectedTools, tool] }));
        logger.debug('[ToolStore] Tool detected:', tool);
        eventBus.emit('tool:detected', { tools: [tool], source: tool.source || 'unknown' });
      },

      clearDetectedTools: () => {
        set({ detectedTools: [] });
        logger.debug('[ToolStore] Detected tools cleared.');
      },

      startToolExecution: (toolName: string, parameters: Record<string, any>): string => {
        const executionId = `exec_${toolName}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const newExecution: ToolExecution = {
          id: executionId,
          toolName,
          parameters,
          status: 'pending',
          timestamp: Date.now(),
          result: null,
        };
        set(state => ({
          toolExecutions: { ...state.toolExecutions, [executionId]: newExecution },
          isExecuting: true,
          lastExecutionId: executionId,
        }));
        logger.debug(`Starting execution for ${toolName} (ID: ${executionId})`, parameters);
        eventBus.emit('tool:execution-started', { toolName, callId: executionId });
        return executionId;
      },

      updateToolExecution: (executionUpdate: Partial<ToolExecution> & { id: string }) => {
        const { id, ...updateData } = executionUpdate;
        const existingExecution = get().toolExecutions[id];
        if (existingExecution) {
          const updatedExecution = { ...existingExecution, ...updateData, timestamp: Date.now() };
          set(state => ({
            toolExecutions: { ...state.toolExecutions, [id]: updatedExecution },
            isExecuting: updatedExecution.status === 'pending',
          }));
          logger.debug(`Execution updated (ID: ${id}):`, updatedExecution);
          if (updatedExecution.status === 'success' || updatedExecution.status === 'error') {
             eventBus.emit('tool:execution-completed', { execution: updatedExecution });
          }
        } else {
          logger.warn(`Attempted to update non-existent execution (ID: ${id})`);
        }
      },
      
      completeToolExecution: (id: string, result: any, status: 'success' | 'error', error?: string) => {
        const execution = get().toolExecutions[id];
        if (execution) {
          const completedExecution: ToolExecution = {
            ...execution,
            result,
            status,
            error,
            timestamp: Date.now(),
          };
          set(state => ({
            toolExecutions: { ...state.toolExecutions, [id]: completedExecution },
            isExecuting: Object.values(state.toolExecutions).some(ex => ex.id !== id && ex.status === 'pending'),
          }));
          logger.debug(`Execution ${status} (ID: ${id}):`, completedExecution);
          eventBus.emit('tool:execution-completed', { execution: completedExecution });
          if (status === 'error') {
            eventBus.emit('tool:execution-failed', { toolName: execution.toolName, error: error || 'Unknown execution error', callId: id });
          }
        } else {
          logger.warn(`Attempted to complete non-existent execution (ID: ${id})`);
        }
      },

      getToolExecution: (id: string): ToolExecution | undefined => {
        return get().toolExecutions[id];
      },

      // New: Tool enablement methods
      enableTool: (toolName: string) => {
        if (get().isLoadingEnablement) {
          pendingToggles.set(toolName, true);
          set(state => ({ enabledTools: new Set([...state.enabledTools, toolName]) }));
          return;
        }
        enablementLoadToken++;
        pendingToggles.delete(toolName);
        set(state => {
          const newEnabledTools = new Set([...state.enabledTools, toolName]);
          saveToolEnablementState(newEnabledTools).catch(error =>
            logger.error('[ToolStore] Failed to save tool enablement state:', error)
          );
          return { enabledTools: newEnabledTools };
        });
      },

      disableTool: (toolName: string) => {
        if (get().isLoadingEnablement) {
          pendingToggles.set(toolName, false);
          set(state => {
            const newEnabledTools = new Set(state.enabledTools);
            newEnabledTools.delete(toolName);
            return { enabledTools: newEnabledTools };
          });
          return;
        }
        enablementLoadToken++;
        pendingToggles.delete(toolName);
        set(state => {
          const newEnabledTools = new Set(state.enabledTools);
          newEnabledTools.delete(toolName);
          saveToolEnablementState(newEnabledTools).catch(error =>
            logger.error('[ToolStore] Failed to save tool enablement state:', error)
          );
          return { enabledTools: newEnabledTools };
        });
      },

      enableAllTools: () => {
        enablementLoadToken++;
        pendingToggles.clear();
        set(state => {
          const newEnabledTools = new Set(state.availableTools.map(tool => tool.name));
          saveToolEnablementState(newEnabledTools).catch(error =>
            logger.error('[ToolStore] Failed to save tool enablement state:', error)
          );
          return { enabledTools: newEnabledTools, isLoadingEnablement: false, enablementLoadedOk: true };
        });
      },

      disableAllTools: () => {
        enablementLoadToken++;
        pendingToggles.clear();
        const newEnabledTools = new Set<string>();
        set({ enabledTools: newEnabledTools, isLoadingEnablement: false, enablementLoadedOk: true });
        saveToolEnablementState(newEnabledTools).catch(error =>
          logger.error('[ToolStore] Failed to save tool enablement state:', error)
        );
      },

      isToolEnabled: (toolName: string): boolean => get().enabledTools.has(toolName),

      loadToolEnablementState: async () => {
        const token = ++enablementLoadToken;
        set({ isLoadingEnablement: true });
        try {
          const res = await readToolEnablementStorage();
          if (token !== enablementLoadToken) return;
          if (!res.ok) {
            pendingToggles.clear();
            set({ isLoadingEnablement: false, enablementLoadedOk: false });
            return;
          }
          const current = get().availableTools.map(tool => tool.name);
          if (!current.length) {
            const enabled = new Set(res.stored);
            let hadPending = false;
            if (pendingToggles.size > 0) {
              hadPending = true;
              for (const [name, on] of pendingToggles.entries()) {
                if (on) enabled.add(name);
                else enabled.delete(name);
              }
              pendingToggles.clear();
            }
            set({ enabledTools: enabled, isLoadingEnablement: false, enablementLoadedOk: true });
            if (hadPending || !sameStringSet(enabled, res.stored)) await saveToolEnablementState(enabled);
            return;
          }
          const { enabled, known: nextKnown } = resolveEnablement(res.stored, res.known, current);
          let hadPending = false;
          if (pendingToggles.size > 0) {
            hadPending = true;
            for (const [name, on] of pendingToggles.entries()) {
              if (on) enabled.add(name);
              else enabled.delete(name);
            }
            pendingToggles.clear();
          }
          set({ enabledTools: enabled, isLoadingEnablement: false, enablementLoadedOk: true });
          if (hadPending || !sameStringSet(enabled, res.stored)) await saveToolEnablementState(enabled);
          if (!res.known || nextKnown.size !== res.known.size) await saveKnownTools(nextKnown);
        } catch (error) {
          if (token !== enablementLoadToken) return;
          pendingToggles.clear();
          logger.error('[ToolStore] Failed to load tool enablement state:', error);
          set({ isLoadingEnablement: false, enablementLoadedOk: false });
        }
      },
    }),
    { name: 'ToolStore', store: 'tool' }
  )
);
