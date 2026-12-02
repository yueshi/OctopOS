import type { HitlDecision, HitlPolicy } from '../chat/hitl';
import type { HttpClient } from './http';
import type { ServerFrame } from './types';
import { decodeUtf8 } from './utf8';

export interface HitlResumeBody {
  thread_id: string;
  decisions: HitlDecision[];
  pending_id?: string;
  hitl_policy?: HitlPolicy;
}

/**
 * Consume complete SSE events from `buffer`, leaving the trailing partial
 * event for the next chunk. Returns the unconsumed remainder.
 */
export function consumeSseBuffer(
  buffer: string,
  onFrame: (frame: ServerFrame) => void,
): string {
  let rest = buffer;
  while (true) {
    const match = /\r?\n\r?\n/.exec(rest);
    if (!match || match.index === undefined) {
      break;
    }
    const rawEvent = rest.slice(0, match.index);
    rest = rest.slice(match.index + match[0].length);
    const data = rawEvent
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice('data:'.length).trimStart())
      .join('\n')
      .trim();
    if (!data || data === '[DONE]') {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data) as unknown;
    } catch {
      // Malformed chunk — skip; later events may still complete the turn.
      continue;
    }
    if (typeof parsed === 'object' && parsed !== null && 'type' in parsed) {
      onFrame(parsed as ServerFrame);
    }
  }
  return rest;
}

/**
 * HITL resume over SSE (`POST …/chat/hitl/resume`). Frames mirror the chat
 * WebSocket, so the caller folds them into the same turn reducer.
 *
 * Streams incrementally through `expo/fetch`; falls back to buffering the whole
 * body when the runtime cannot stream (text is decoded UTF-8 explicitly to keep
 * CJK intact on Android).
 */
export class ChatApi {
  constructor(private readonly http: HttpClient) {}

  async resumeHitl(
    agentId: string,
    body: HitlResumeBody,
    onFrame: (frame: ServerFrame) => void,
    options: { signal?: AbortSignal; onOpen?: () => void } = {},
  ): Promise<void> {
    const response = await this.http.streamRequest(
      `/api/agents/${agentId}/chat/hitl/resume`,
      { method: 'POST', body, signal: options.signal },
    );
    let opened = false;
    const deliver = (frame: ServerFrame) => {
      if (!opened) {
        opened = true;
        options.onOpen?.();
      }
      onFrame(frame);
    };

    const stream = response.body;
    if (!stream || typeof stream.getReader !== 'function') {
      const text = decodeUtf8(new Uint8Array(await response.arrayBuffer()));
      consumeSseBuffer(`${text}\n\n`, deliver);
      if (!opened) {
        options.onOpen?.();
      }
      return;
    }

    const reader = stream.getReader();
    if (typeof TextDecoder === 'undefined') {
      const chunks: Uint8Array[] = [];
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
      const total = chunks.reduce((size, chunk) => size + chunk.length, 0);
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      consumeSseBuffer(`${decodeUtf8(merged)}\n\n`, deliver);
      if (!opened) {
        options.onOpen?.();
      }
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          buffer += decoder.decode(value, { stream: true });
        }
        buffer = consumeSseBuffer(buffer, deliver);
      }
      buffer += decoder.decode();
      consumeSseBuffer(`${buffer}\n\n`, deliver);
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Already released/errored; nothing to clean up.
      }
    }
    if (!opened) {
      options.onOpen?.();
    }
  }
}
