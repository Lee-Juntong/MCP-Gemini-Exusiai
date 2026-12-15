import type { FunctionInfo } from '../core/types';
import { extractLanguageTag } from './languageParser';
import { containsJSONFunctionCalls, extractJSONFunctionInfo } from './jsonFunctionParser';

const isPendingXmlFunctionPrefix = (text: string): boolean => {
  const trimmed = text.trim();
  if (!trimmed.startsWith('<') || trimmed.includes('>')) return false;
  return '<function_calls>'.startsWith(trimmed) || '<invoke'.startsWith(trimmed);
};

/**
 * Analyzes content to determine if it contains function calls
 * and related information about their completeness
 *
 * @param block The HTML element containing potential function call content
 * @returns Information about the detected function calls
 */
export const containsFunctionCalls = (block: HTMLElement): FunctionInfo => {
  const content = block.textContent?.trim() || '';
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

  if (!content) {
    return result;
  }

  // First, check for confirmed JSON function calls
  const jsonResult = containsJSONFunctionCalls(block);
  if (jsonResult.hasFunctionCalls) {
    const { description } = extractJSONFunctionInfo(content);
    return {
      ...jsonResult,
      detectionStatus: 'confirmed_mcp',
      description: description ?? undefined,
    };
  }

  // Check for XML function call content before falling back to JSON pending
  if (
    content.includes('<') ||
    content.includes('<function_calls>') ||
    content.includes('<invoke') ||
    content.includes('</invoke>') ||
    content.includes('<parameter')
  ) {
    const langTagResult = extractLanguageTag(content);
    if (langTagResult.tag) {
      result.languageTag = langTagResult.tag;
    }
    const contentToExamine = langTagResult.content || content;

    if (contentToExamine.includes('<function_calls>') || contentToExamine.includes('<invoke')) {
      result.hasFunctionCalls = true;
      result.detectionStatus = 'confirmed_mcp';
      result.detectedBlockType = 'antml';
      result.hasInvoke = contentToExamine.includes('<invoke');
      result.hasParameters = contentToExamine.includes('<parameter');

      if (result.hasInvoke) {
        const invokeMatch = contentToExamine.match(/<invoke name="([^"]+)"(?:\s+call_id="([^"]+)")?>/);
        if (invokeMatch && invokeMatch[1]) {
          result.invokeName = invokeMatch[1];
        }
      }

      const hasOpeningTag = contentToExamine.includes('<function_calls>');
      const hasClosingTag = contentToExamine.includes('</function_calls>');
      result.hasClosingTags = hasOpeningTag && hasClosingTag;
      result.isComplete = result.hasClosingTags;
      return result;
    }

    if (isPendingXmlFunctionPrefix(contentToExamine)) {
      result.detectionStatus = 'pending';
      result.partialTagDetected = true;
      return result;
    }
  }

  if (jsonResult.detectionStatus === 'pending') {
    return {
      ...result,
      detectionStatus: 'pending',
      partialTagDetected: jsonResult.partialTagDetected,
    };
  }

  return result;
};
