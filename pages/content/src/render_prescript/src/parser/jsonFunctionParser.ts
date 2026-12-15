import type { FunctionInfo } from '../core/types';
import { CONFIG } from '../core/config';
import { createLogger } from '@extension/shared/lib/logger';

/**
 * JSON function call line types
 */

const logger = createLogger('parseJSONLine');

interface JSONFunctionLine {
  type: 'function_call_start' | 'description' | 'parameter' | 'function_call_end';
  name?: string;
  call_id?: number | string;
  text?: string;
  key?: string;
  value?: any;
}

/**
 * State for tracking JSON function call parsing
 */
interface JSONFunctionState {
  hasFunctionStart: boolean;
  hasFunctionEnd: boolean;
  functionName: string | null;
  callId: string | null;
  description: string | null;
  parameterCount: number;
  lines: JSONFunctionLine[];
}

/**
 * Parse a single line of JSON function call
 */
const parseJSONLine = (line: string): JSONFunctionLine | null => {
  try {
    const trimmed = line.trim();
    if (!trimmed) return null;

    // First try: strip language tags (fast path for clean content)
    let cleaned = stripLanguageTags(trimmed);

    // If cleaned content doesn't start with { or [, extract JSON directly
    // This handles localized UI labels like "json复制代码{...}"
    if (cleaned && !cleaned.startsWith('{') && !cleaned.startsWith('[')) {
      // Find first { or [ and try to extract from there
      const jsonStart = cleaned.search(/[\[{]/);
      if (jsonStart > 0) {
        cleaned = cleaned.substring(jsonStart);
      }
    }

    if (!cleaned) return null;

    const parsed = JSON.parse(cleaned);

    // Validate it's a function call line
    if (!parsed.type || typeof parsed.type !== 'string') {
      return null;
    }

    return parsed as JSONFunctionLine;
  } catch (e) {
    return null;
  }
};

/**
 * Strip Language tags and prefixes from a line
 * Handles various formats:
 * - Language identifiers: json, jsonl, javascript, typescript, python, etc.
 * - Copy code buttons: "Copy code", "copy", etc.
 * - Combined formats: "jsonCopy code", "javascriptcopy", etc.
 * - Markdown code fence indicators: ```json, ```javascript, etc.
 * - Multiple spaces and case variations
 */
export const stripLanguageTags = (line: string): string => {
  const trimmed = line.trim();

  // First, strip markdown code fence markers (```)
  let cleaned = trimmed.replace(
    /^```\s*(javascript|typescript|markdown|csharp|kotlin|python|jsonl|bash|rust|java|scala|swift|shell|json|text|perl|yaml|toml|html|ruby|cpp|php|lua|css|sql|yml|ini|xml|ts|js|py|sh|md|cs|go|rb|c|r)?\s*/i,
    '',
  );

  // Then strip language tags with optional "copy" or "copy code" suffix
  // Supports: json, jsonCopy, json Copy, json copy code, jsonCopycode, jsonlCopy code, etc.
  // IMPORTANT: Order matters! Longer language names must come first (e.g., jsonl before json)
  cleaned = cleaned.replace(
    /^(javascript|typescript|markdown|csharp|kotlin|python|jsonl|bash|rust|java|scala|swift|shell|json|text|perl|yaml|toml|html|ruby|cpp|php|lua|css|sql|yml|ini|xml|ts|js|py|sh|md|cs|go|rb|c|r)(\s*copy(\s*code)?)?\s*/i,
    '',
  );

  // Strip standalone "copy" or "copy code" buttons that might remain
  cleaned = cleaned.replace(/^[cC]opy(\s+code)?\s*/i, '');

  return cleaned;
};

/**
 * Extract JSON objects/arrays directly from content using bracket matching.
 * Ignores any surrounding text (localized UI labels, language tags, etc.)
 * This is language-agnostic and handles any prefix/suffix around JSON.
 */
export const extractJSONObjects = (content: string): string[] => {
  const objects: string[] = [];
  let i = 0;

  while (i < content.length) {
    // Find start of JSON object or array
    if (content[i] === '{' || content[i] === '[') {
      const startChar = content[i];
      const endChar = startChar === '{' ? '}' : ']';
      const startIndex = i;
      let depth = 1;
      let inString = false;
      let escapeNext = false;
      i++;

      while (i < content.length && depth > 0) {
        const char = content[i];

        if (escapeNext) {
          escapeNext = false;
        } else if (char === '\\' && inString) {
          escapeNext = true;
        } else if (char === '"') {
          inString = !inString;
        } else if (!inString) {
          if (char === startChar) depth++;
          else if (char === endChar) depth--;
        }
        i++;
      }

      if (depth === 0) {
        const jsonStr = content.substring(startIndex, i);
        // Validate it's actually JSON with expected structure
        try {
          const parsed = JSON.parse(jsonStr);
          // For function calls, ensure it has a 'type' field or is an array
          if (parsed.type || Array.isArray(parsed)) {
            objects.push(jsonStr);
          }
        } catch {
          // Not valid JSON, skip
        }
      }
    } else {
      i++;
    }
  }

  return objects;
};

/**
 * Extract clean content for display - finds all JSON objects and joins them.
 * Use this to sanitize content that may contain localized UI labels.
 */
export const extractCleanContent = (content: string): string => {
  const jsonObjects = extractJSONObjects(content);
  if (jsonObjects.length > 0) {
    return jsonObjects.join('\n');
  }

  // Fallback: if no valid JSON found, return original with basic cleanup
  return content.trim();
};

/**
 * Reconstruct complete JSON objects from pretty-printed multi-line format
 * Converts multi-line formatted JSON into compact single-line JSON objects
 *
 * Example input:
 *   {
 *     "type": "function_call_start",
 *     "name": "foo"
 *   }
 *
 * Example output:
 *   {"type": "function_call_start", "name": "foo"}
 */
function reconstructJSONObjects(lines: string[]): string[] {
  const reconstructed: string[] = [];
  let currentObject = '';
  let braceDepth = 0;
  let inObject = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue; // Skip empty lines

    // Count braces to track object boundaries
    for (const char of trimmed) {
      if (char === '{') {
        braceDepth++;
        inObject = true;
      } else if (char === '}') {
        braceDepth--;
      }
    }

    // Accumulate lines for current object (join with space)
    currentObject += (currentObject ? ' ' : '') + trimmed;

    // When braces balance back to 0, we have a complete object
    if (inObject && braceDepth === 0) {
      reconstructed.push(currentObject);
      currentObject = '';
      inObject = false;
    }
  }

  // If there's leftover content (incomplete object), add it
  if (currentObject.trim()) {
    reconstructed.push(currentObject);
  }

  return reconstructed;
}

/**
 * Normalize raw JSONL content into one-object-per-line strings.
 * Handles the three wire formats the model/UI produce: newline-delimited,
 * multiple objects on a single line, and pretty-printed multi-line objects.
 * Extracted so both containsJSONFunctionCalls and splitJSONFunctionSegments
 * share the exact same line reconstruction (no forked logic).
 */
export const normalizeJSONLines = (content: string): string[] => {
  let lines = content.split(/\r?\n|\u2028|\u2029/);

  const isSingleLineFormat = lines.length === 1 && (content.match(/\{/g) || []).length > 1;
  const isPrettyPrinted =
    lines.length > 1 &&
    (content.includes('{\n') || content.includes('{ \n') || lines.some(line => line.trim() === '{'));

  if (isSingleLineFormat) {
    const splitContent = content.split(/\}\s*\{/);
    lines = splitContent.map((part, index, array) => {
      if (index === 0) return part + '}';
      if (index === array.length - 1) return '{' + part;
      return '{' + part + '}';
    });
  } else if (isPrettyPrinted) {
    lines = reconstructJSONObjects(lines);
  }

  return lines;
};

/**
 * Split a block that may contain MULTIPLE function-call groups into one string
 * per group. A segment opens at a `function_call_start` line and closes at the
 * next `function_call_end` (inclusive). A trailing still-open group (streaming)
 * is returned as the last, incomplete segment. Lines before the first start are
 * dropped. Single-group blocks yield a single segment (back-compat).
 */
export const splitJSONFunctionSegments = (content: string): string[] => {
  const lines = normalizeJSONLines(content);
  const segments: string[] = [];
  let current: string[] | null = null;

  for (const line of lines) {
    const parsed = parseJSONLine(line);
    const type = parsed?.type;

    if (type === 'function_call_start') {
      // Defensive: a new start without a preceding end closes the prior open group.
      if (current) segments.push(current.join('\n'));
      current = [line];
    } else if (current) {
      // Include every line (even unparseable streaming fragments) in the open group.
      current.push(line);
      if (type === 'function_call_end') {
        segments.push(current.join('\n'));
        current = null;
      }
    }
    // Lines before the first start (current === null) are dropped.
  }

  if (current) segments.push(current.join('\n'));

  return segments;
};

/**
 * Analyze a single function-call segment (built on parseJSONLine — no forked regexes).
 */
export const analyzeJSONSegment = (
  segment: string,
): { functionName: string | null; callId: string | null; description: string | null; isComplete: boolean } => {
  const info = extractJSONFunctionInfo(segment);
  let isComplete = false;
  for (const line of segment.split('\n')) {
    if (parseJSONLine(line)?.type === 'function_call_end') {
      isComplete = true;
      break;
    }
  }
  return { functionName: info.functionName, callId: info.callId, description: info.description, isComplete };
};

/**
 * Check if content contains JSON-style function calls
 * Returns detailed information about the JSON function call state
 */
const skipWhitespace = (s: string, start: number): number => {
  let i = start;
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
};

const readQuotedString = (
  s: string,
  start: number,
): { closed: boolean; value: string; nextIndex: number } | null => {
  const quote = s[start];
  if (quote !== '"' && quote !== "'") return null;
  let i = start + 1;
  let value = '';
  let escaped = false;
  while (i < s.length) {
    const ch = s[i];
    if (escaped) {
      value += ch;
      escaped = false;
      i++;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      i++;
      continue;
    }
    if (ch === quote) {
      return { closed: true, value, nextIndex: i + 1 };
    }
    value += ch;
    i++;
  }
  return { closed: false, value, nextIndex: i };
};

const skipTopLevelJsonValue = (s: string, start: number): number => {
  let i = start;
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  let escaped = false;

  while (i < s.length) {
    const ch = s[i];
    if (inQuote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      i++;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      if (depth === 0) {
        return i;
      }
      depth--;
      i++;
      continue;
    }
    if (ch === ',' && depth === 0) {
      return i;
    }
    i++;
  }
  return i;
};

const stripLocalizedPartialPrefix = (line: string): string => {
  let cleaned = stripLanguageTags(line.trim());
  if (cleaned && !cleaned.startsWith('{')) {
    const braceIdx = cleaned.indexOf('{');
    if (braceIdx > 0) {
      const prefix = cleaned.slice(0, braceIdx).trim();
      if (prefix.length <= 24 && !/[;=()\[\]]/.test(prefix)) {
        cleaned = cleaned.slice(braceIdx);
      }
    }
  }
  return cleaned;
};

const classifyPartialJSONLine = (cleaned: string): 'confirmed_mcp' | 'pending' | 'not_mcp' => {
  if (!cleaned.startsWith('{') || cleaned.endsWith('}')) return 'not_mcp';

  let i = 1;
  let seenAnyKey = false;

  while (i < cleaned.length) {
    i = skipWhitespace(cleaned, i);
    if (i >= cleaned.length) {
      return seenAnyKey ? 'not_mcp' : 'pending';
    }
    if (cleaned[i] === '}') {
      return 'not_mcp';
    }

    const key = readQuotedString(cleaned, i);
    if (!key) return 'not_mcp';
    if (!key.closed) {
      return !seenAnyKey && 'type'.startsWith(key.value) ? 'pending' : 'not_mcp';
    }
    seenAnyKey = true;
    i = skipWhitespace(cleaned, key.nextIndex);

    if (i >= cleaned.length) {
      return key.value === 'type' ? 'pending' : 'not_mcp';
    }
    if (cleaned[i] !== ':') return 'not_mcp';
    i = skipWhitespace(cleaned, i + 1);

    if (i >= cleaned.length) {
      return key.value === 'type' ? 'pending' : 'not_mcp';
    }

    if (key.value === 'type') {
      const val = readQuotedString(cleaned, i);
      if (!val) return 'not_mcp';
      if (!val.closed) {
        return 'function_call_start'.startsWith(val.value) ? 'pending' : 'not_mcp';
      }
      return val.value === 'function_call_start' ? 'confirmed_mcp' : 'not_mcp';
    }

    i = skipTopLevelJsonValue(cleaned, i);
    if (i >= cleaned.length) {
      return 'not_mcp';
    }
    if (cleaned[i] === ',') {
      i++;
      continue;
    }
    return 'not_mcp';
  }

  return seenAnyKey ? 'not_mcp' : 'pending';
};

export const containsJSONFunctionCalls = (block: HTMLElement): FunctionInfo => {
  let content = '';

  // Skip if this element is inside a function-block (avoid re-parsing rendered UI)
  if (typeof block.closest === 'function' && block.closest('.function-block')) {
    return {
      hasFunctionCalls: false,
      detectionStatus: 'not_mcp',
      isComplete: false,
      hasInvoke: false,
      hasParameters: false,
      hasClosingTags: false,
      languageTag: null,
      detectedBlockType: null,
      partialTagDetected: false,
    };
  }

  // Priority 1: Check if this element IS the hidden pre from codemirror-accessor
  // Hidden pre elements have id="cm-hidden-pre-*" or data-cm-source attribute
  const isHiddenPre =
    block.id?.startsWith('cm-hidden-pre-') ||
    (typeof block.hasAttribute === 'function' && block.hasAttribute('data-cm-source'));
  if (isHiddenPre && block.textContent) {
    content = block.textContent.trim();
    if (CONFIG.debug) {
      logger.debug('[JSON Parser] Using content from hidden pre element directly');
    }
  }

  // Priority 2: Check for hidden pre element linked to this block (Monaco/CodeMirror editors)
  if (!content && typeof block.getAttribute === 'function' && typeof document !== 'undefined') {
    const cmMonitoredId = block.getAttribute('data-cm-monitored');
    const blockId = block.getAttribute('data-block-id');
    const cmSourceId = block.getAttribute('data-cm-source');
    const sourceId = cmMonitoredId || blockId || cmSourceId;

    if (sourceId) {
      const hiddenPre =
        document.getElementById(`cm-hidden-pre-${sourceId}`) ||
        document.querySelector(`pre[data-cm-source="${sourceId}"]`);
      if (hiddenPre?.textContent) {
        content = hiddenPre.textContent.trim();
        if (CONFIG.debug) {
          logger.debug('[JSON Parser] Using clean content from hidden pre:', sourceId);
        }
      }
    }
  }

  // Priority 3: Check for code child (for syntax-highlighted blocks, avoiding .function-block children)
  if (!content && typeof block.querySelector === 'function') {
    const codeChild = block.querySelector('code:not(.function-block code)');
    if (codeChild?.textContent) {
      content = codeChild.textContent.trim();
    }
  }

  // Priority 4: Use raw textContent but extract JSON objects directly
  if (!content) {
    const rawContent = block.textContent?.trim() || '';
    const jsonObjects = extractJSONObjects(rawContent);
    if (jsonObjects.length > 0) {
      content = jsonObjects.join('\n');
      if (CONFIG.debug) {
        logger.debug('[JSON Parser] Extracted', jsonObjects.length, 'JSON objects from raw content');
      }
    } else {
      content = rawContent;
    }
  }

  const result: FunctionInfo = {
    hasFunctionCalls: false,
    detectionStatus: content.length === 0 ? 'pending' : 'not_mcp',
    isComplete: false,
    hasInvoke: false,
    hasParameters: false,
    hasClosingTags: false,
    languageTag: null,
    detectedBlockType: null,
    partialTagDetected: false,
  };

  if (CONFIG.debug) {
    logger.debug('[JSON Parser] Checking element:', block.tagName, block.className);
    logger.debug('[JSON Parser] Content length:', content.length);
    logger.debug('[JSON Parser] Content preview:', content.substring(0, 200));
  }

  if (!content || !content.includes('{')) {
    return result;
  }

  const state: JSONFunctionState = {
    hasFunctionStart: false,
    hasFunctionEnd: false,
    functionName: null,
    callId: null,
    description: null,
    parameterCount: 0,
    lines: [],
  };

  const lines = normalizeJSONLines(content);
  let hasPartialJSON = false;
  let hasConfirmedPartialStart = false;
  let hasPendingPartial = false;

  // Count starts vs ends so multi-group blocks report completion correctly.
  let startCount = 0;
  let endCount = 0;

  for (const line of lines) {
    const parsed = parseJSONLine(line);
    if (!parsed) {
      const cleaned = stripLocalizedPartialPrefix(line);
      if (cleaned.startsWith('{') && !cleaned.endsWith('}')) {
        hasPartialJSON = true;
        const partialStatus = classifyPartialJSONLine(cleaned);
        if (partialStatus === 'confirmed_mcp') {
          hasConfirmedPartialStart = true;
        } else if (partialStatus === 'pending') {
          hasPendingPartial = true;
        }
        if (CONFIG.debug) {
          logger.debug('[JSON Parser] Detected partial JSON line:', cleaned.substring(0, 50), partialStatus);
        }
      }
      continue;
    }

    state.lines.push(parsed);

    switch (parsed.type) {
      case 'function_call_start':
        state.hasFunctionStart = true;
        state.functionName = parsed.name || null;
        state.callId = parsed.call_id?.toString() || null;
        startCount++;
        break;

      case 'description':
        state.description = parsed.text || null;
        break;

      case 'parameter':
        state.parameterCount++;
        break;

      case 'function_call_end':
        state.hasFunctionEnd = true;
        endCount++;
        break;
    }
  }

  if (state.hasFunctionStart || hasConfirmedPartialStart) {
    result.hasFunctionCalls = true;
    result.detectionStatus = 'confirmed_mcp';
    result.detectedBlockType = 'json';
    result.hasInvoke = state.hasFunctionStart;
    result.hasParameters = state.parameterCount > 0;
    result.hasClosingTags = state.hasFunctionEnd;
    // Multi-group aware: complete only once every started group has been closed and no new start is streaming.
    result.isComplete = startCount > 0 && endCount >= startCount && !hasConfirmedPartialStart;
    result.invokeName = state.functionName || undefined;
    result.textContent = state.description || undefined;
    result.partialTagDetected = hasPartialJSON;
  } else if (hasPendingPartial) {
    result.hasFunctionCalls = false;
    result.detectionStatus = 'pending';
    result.partialTagDetected = true;
  } else {
    result.hasFunctionCalls = false;
    result.detectionStatus = 'not_mcp';
  }

  if (typeof window !== 'undefined' && (window as any).__DEBUG_JSON_PARSER) {
    logger.debug('[JSON Parser] Final result:', {
      hasFunctionCalls: result.hasFunctionCalls,
      detectionStatus: result.detectionStatus,
      detectedBlockType: result.detectedBlockType,
      isComplete: result.isComplete,
      functionName: state.functionName,
      paramCount: state.parameterCount,
      hasEnd: state.hasFunctionEnd,
    });
  }

  return result;
};

/**
 * Extract function name and call_id from JSON function calls (handles partial/streaming content)
 */
export const extractJSONFunctionInfo = (
  content: string,
): {
  functionName: string | null;
  callId: string | null;
  description: string | null;
} => {
  const lines = content.split('\n');
  let functionName: string | null = null;
  let callId: string | null = null;
  let description: string | null = null;

  for (const line of lines) {
    const parsed = parseJSONLine(line);
    if (!parsed) {
      // Try to extract from partial JSON line
      let trimmed = line.trim();
      // Strip language tags and copy-code prefixes before checking
      // IMPORTANT: Order matters! Longer language names must come first (e.g., jsonl before json)
      trimmed = trimmed.replace(
        /^(javascript|typescript|markdown|csharp|kotlin|python|jsonl|bash|rust|java|scala|swift|shell|json|text|perl|yaml|toml|html|ruby|cpp|php|lua|css|sql|yml|ini|xml|ts|js|py|sh|md|cs|go|rb|c|r)(\s*copy(\s*code)?)?\s*/i,
        '',
      );

      if (trimmed.startsWith('{') && trimmed.includes('"type"') && trimmed.includes('function_call_start')) {
        // Try to extract name from partial JSON
        const nameMatch = trimmed.match(/"name"\s*:\s*"([^"]+)"/);
        if (nameMatch) {
          functionName = nameMatch[1];
        }
        const callIdMatch = trimmed.match(/"call_id"\s*:\s*(\d+|"[^"]+")/);
        if (callIdMatch) {
          callId = callIdMatch[1].replace(/"/g, '');
        }
      }
      continue;
    }

    if (parsed.type === 'function_call_start') {
      functionName = parsed.name || null;
      callId = parsed.call_id?.toString() || null;
    } else if (parsed.type === 'description') {
      description = parsed.text || null;
    }

    // Early exit once we have all info
    if (functionName && callId && description) {
      break;
    }
  }

  return { functionName, callId, description };
};

export const unescapePartialJsonString = (raw: string): string =>
  raw.replace(/\\(?:u([0-9a-fA-F]{4})|(.))/g, (_match, hex: string | undefined, ch: string | undefined) => {
    if (hex !== undefined) {
      return String.fromCharCode(parseInt(hex, 16));
    }
    switch (ch) {
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      case 'b':
        return '\b';
      case 'f':
        return '\f';
      case '"':
        return '"';
      case '\\':
        return '\\';
      case '/':
        return '/';
      default:
        // Preserve non-JSON regex escapes (e.g. \s, \d, \w, \.) verbatim instead of eating the backslash.
        return `\\${ch}`;
    }
  });

/**
 * Extract parameters from JSON function calls
 */
export const extractJSONParameters = (content: string): Record<string, any> => {
  const parameters: Record<string, any> = {};

  if (!content || typeof content !== 'string') {
    if (CONFIG.debug) {
      logger.debug('[JSON Parser] extractJSONParameters: Invalid content');
    }
    return parameters;
  }

  const lines = content.split('\n');

  // First pass: Extract from complete, parseable JSON lines
  for (const line of lines) {
    const parsed = parseJSONLine(line);
    if (!parsed) continue;

    if (parsed.type === 'parameter' && parsed.key) {
      parameters[parsed.key] = parsed.value ?? ''; // Ensure value is never undefined
    }
  }

  // Second pass: Fallback regex extraction for incomplete/streaming parameter lines
  // This handles cases where parameter values are long and arrive in chunks
  // Pattern matches: {"type": "parameter", "key": "keyname", "value": "partial content...
  // Even if the closing quote and brace are missing (streaming incomplete JSON)
  // Note: No trailing quote required - matches partial values during streaming
  const parameterPattern = /"type"\s*:\s*"parameter"[^}]*"key"\s*:\s*"([^"]+)"[^}]*"value"\s*:\s*"((?:[^"\\]|\\.)*)/g;

  let match;
  while ((match = parameterPattern.exec(content)) !== null) {
    const key = match[1];
    const value = match[2];

    // Only use regex-extracted value if we don't already have this parameter
    // (prefer complete values from successfully parsed JSON lines)
    if (!parameters.hasOwnProperty(key)) {
      const unescapedValue = unescapePartialJsonString(value);

      parameters[key] = unescapedValue;

      if (CONFIG.debug) {
        logger.debug(`Extracted partial parameter via regex: ${key} (${unescapedValue.length} chars)`);
      }
    }
  }

  if (CONFIG.debug && Object.keys(parameters).length > 0) {
    logger.debug('[JSON Parser] extractJSONParameters result:', Object.keys(parameters));
  }

  return parameters;
};

/**
 * Check if JSON function call is streaming (incomplete)
 */
export const isJSONFunctionStreaming = (content: string): boolean => {
  const lines = content.split('\n');
  let hasStart = false;
  let hasEnd = false;

  for (const line of lines) {
    const parsed = parseJSONLine(line);
    if (!parsed) continue;

    if (parsed.type === 'function_call_start') {
      hasStart = true;
    } else if (parsed.type === 'function_call_end') {
      hasEnd = true;
    }
  }

  return hasStart && !hasEnd;
};
