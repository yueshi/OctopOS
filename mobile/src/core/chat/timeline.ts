/** Ordered thinking / tool / text segments of one assistant turn. */

import type { ContentBlock } from '../api/types';

export type ChatTimelineItem =
  | { kind: 'thinking'; text: string }
  | {
      kind: 'tool';
      index: number;
      /** Display name shown in the timeline. */
      name: string;
      /** Raw tool name (e.g. `app_open`), used for UI rules. */
      rawName?: string;
      id?: string;
      result?: string;
    }
  | { kind: 'text'; text: string };

/**
 * Index of the turn's final answer: the last non-empty text segment.
 *
 * Trailing tool calls stay in the process view — a turn that ends with a
 * tool call must still show its answer.
 */
export function lastAnswerIndex(
  items: readonly ChatTimelineItem[],
): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'text' && item.text.trim()) {
      return i;
    }
  }
  return -1;
}

export function appendThinking(
  items: ChatTimelineItem[],
  delta: string,
): ChatTimelineItem[] {
  if (!delta) {
    return items;
  }
  const last = items[items.length - 1];
  if (last && last.kind === 'thinking') {
    const next = items.slice();
    next[next.length - 1] = { kind: 'thinking', text: last.text + delta };
    return next;
  }
  return [...items, { kind: 'thinking', text: delta }];
}

export function appendTimelineText(
  items: ChatTimelineItem[],
  delta: string,
): ChatTimelineItem[] {
  if (!delta) {
    return items;
  }
  const last = items[items.length - 1];
  if (last && last.kind === 'text') {
    const next = items.slice();
    next[next.length - 1] = { kind: 'text', text: last.text + delta };
    return next;
  }
  return [...items, { kind: 'text', text: delta }];
}

export function appendToolCall(
  items: ChatTimelineItem[],
  call: {
    index: number;
    name: string;
    rawName?: string;
    displayName?: string;
    id?: string;
  },
): ChatTimelineItem[] {
  const name = call.displayName?.trim() || call.name;
  const rawName = call.rawName ?? call.name;
  const last = items[items.length - 1];
  if (last && last.kind === 'tool' && last.index === call.index) {
    if (last.name === name && last.id === call.id && last.rawName === rawName) {
      return items;
    }
    const next = items.slice();
    next[next.length - 1] = {
      ...last,
      name,
      rawName,
      id: call.id ?? last.id,
    };
    return next;
  }
  return [
    ...items,
    { kind: 'tool', index: call.index, name, rawName, id: call.id },
  ];
}

export function stringifyToolOutput(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  try {
    const rendered = JSON.stringify(value, null, 2);
    return rendered && rendered !== 'null' ? rendered : "";
  } catch {
    return String(value);
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toolMessageOutput(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const texts = content
      .map(part => asRecord(part)?.text)
      .filter((text): text is string => typeof text === 'string');
    if (texts.length > 0) {
      return texts.join('\n');
    }
    return content.length > 0 ? JSON.stringify(content) : '';
  }
  if (content && typeof content === 'object') {
    return JSON.stringify(content);
  }
  for (const key of ['output', 'artifact', 'result'] as const) {
    const value = message[key];
    if (typeof value === 'string' && value) return value;
    if (value && typeof value === 'object') return JSON.stringify(value);
  }
  return '';
}

/**
 * Normalize a live `tool_result` frame for {@link applyToolResult}.
 *
 * The harness streams `messages: [ToolMessage]` (LangChain shape), while the
 * gateway may also emit the flattened `id`/`name`/`output` fields. Reading only
 * the flattened form left every live tool result empty on the phone, so
 * `app_card` payloads never reached the renderer until a history reload.
 */
export function parseToolResultFrame(frame: unknown): {
  id?: string;
  name?: string;
  output?: unknown;
} {
  const root = asRecord(frame);
  if (!root) {
    return {};
  }
  const legacyId = typeof root.id === 'string' ? root.id : undefined;
  const legacyName = typeof root.name === 'string' ? root.name : undefined;
  const messages = Array.isArray(root.messages)
    ? root.messages
        .map(asRecord)
        .filter((item): item is Record<string, unknown> => item !== null)
    : [];
  const message =
    messages.find(item => typeof item.tool_call_id === 'string') ??
    messages.find(item => item.content !== undefined) ??
    messages[0];
  if (message) {
    const data = asRecord(message.data);
    // Stored checkpoint messages wrap the ToolMessage under `data`; live
    // frames carry it at the top level.
    const source = data && ('content' in data || 'tool_call_id' in data)
      ? data
      : message;
    const id =
      typeof source.tool_call_id === 'string'
        ? source.tool_call_id
        : typeof source.toolCallId === 'string'
          ? source.toolCallId
          : legacyId;
    const name = typeof source.name === 'string' ? source.name : legacyName;
    const output = toolMessageOutput(source);
    if (output || id) {
      return { id, name, output: output || undefined };
    }
  }
  if (root.output !== undefined) {
    return { id: legacyId, name: legacyName, output: root.output };
  }
  return { id: legacyId, name: legacyName };
}

export function applyToolResult(
  items: ChatTimelineItem[],
  result: { id?: string; name?: string; output?: unknown },
): ChatTimelineItem[] {
  const rendered = stringifyToolOutput(result.output).slice(0, 4000);
  let index = -1;
  let pendingIndex = -1;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind !== 'tool') {
      continue;
    }
    if (item.result === undefined) {
      pendingIndex = i;
    }
    if (result.id && item.id === result.id) {
      index = i;
      break;
    }
    if (!result.id && result.name && item.name === result.name) {
      index = i;
      break;
    }
    if (!result.id && !result.name) {
      index = i;
      break;
    }
  }
  // Live frames sometimes carry a call id the tool-call chunk never exposed
  // (providers may omit ids in the first chunk). Attach to the most recent
  // still-running tool rather than dropping the result — that is what the
  // dashboard does for the same stream shape.
  if (index < 0 && result.id && pendingIndex >= 0) {
    index = pendingIndex;
  }
  if (index < 0) {
    return items;
  }
  const next = items.slice();
  next[index] = { ...(next[index] as Extract<ChatTimelineItem, { kind: 'tool' }>), result: rendered };
  return next;
}

/** Rebuild a timeline from one assistant message's ordered content blocks. */
export function timelineFromContent(
  content: readonly ContentBlock[],
): ChatTimelineItem[] {
  let items: ChatTimelineItem[] = [];
  let toolIndex = 0;
  for (const block of content) {
    if (block.type === 'text') {
      items = appendTimelineText(items, block.text);
    } else if (block.type === 'thinking') {
      items = appendThinking(items, block.thinking);
    } else if (block.type === 'tool_use') {
      items = appendToolCall(items, {
        index: toolIndex,
        name: block.name,
        rawName: block.name,
        id: block.id,
      });
      toolIndex += 1;
    } else if (block.type === 'tool_result') {
      items = applyToolResult(items, {
        id: block.id,
        name: block.name,
        output: block.output,
      });
    }
  }
  return items;
}
