import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

export const MAX_TOOLS_LIST_PAGES = 100;

export async function listAllTools(client: Client): Promise<any[]> {
  const collected: any[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let pageCount = 0;

  while (true) {
    pageCount += 1;
    const page = await client.listTools(cursor ? { cursor } : undefined);
    if (!page || !Array.isArray(page.tools)) {
      throw new Error('Invalid tools/list response: missing tools array');
    }
    if (page.nextCursor !== undefined && page.nextCursor !== null && typeof page.nextCursor !== 'string') {
      throw new Error('Invalid tools/list response: nextCursor must be a string');
    }
    collected.push(...page.tools);
    if (!page.nextCursor) {
      return collected;
    }
    if (seenCursors.has(page.nextCursor)) {
      throw new Error(`Duplicate tools/list pagination cursor: ${page.nextCursor}`);
    }
    if (pageCount >= MAX_TOOLS_LIST_PAGES) {
      throw new Error(`tools/list pagination exceeded maximum page limit (${MAX_TOOLS_LIST_PAGES})`);
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}
