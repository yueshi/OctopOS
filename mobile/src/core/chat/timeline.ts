/** Ordered thinking / tool / text segments of one assistant turn. */

import type { ContentBlock } from '../api/types';

export type ChatTimelineItem =
  | { kind: 'thinking'; text: string }
  | {
      kind: 'tool';
      index: number;
      name: string;
      id?: string;
      result?: string;
    }
  | { kind: 'text'; text: string };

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
    displayName?: string;
    id?: string;
  },
): ChatTimelineItem[] {
  const name = call.displayName?.trim() || call.name;
  const last = items[items.length - 1];
  if (last && last.kind === 'tool' && last.index === call.index) {
    if (last.name === name && last.id === call.id) {
      return items;
    }
    const next = items.slice();
    next[next.length - 1] = { ...last, name, id: call.id ?? last.id };
    return next;
  }
  return [
    ...items,
    { kind: 'tool', index: call.index, name, id: call.id },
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

export function applyToolResult(
  items: ChatTimelineItem[],
  result: { id?: string; name?: string; output?: unknown },
): ChatTimelineItem[] {
  const rendered = stringifyToolOutput(result.output).slice(0, 4000);
  let index = -1;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind !== 'tool') {
      continue;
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
