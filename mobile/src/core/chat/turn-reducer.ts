/**
 * Pure chat-turn fold: history, live frames, send/stop/HITL busy state.
 * The screen owns timers, sockets, and HTTP; this module owns transcript truth.
 */

import type { ServerFrame, TurnAttachment } from '../api/types';
import { attachmentFromFrame, sameAttachment } from './attachments';
import {
  parseHitlRequest,
  type AskQuestion,
  type HitlActionRequest,
  type HitlResolution,
  type HitlReviewConfig,
} from './hitl';
import {
  applyProcessFrame,
  emptyProcessCounts,
  type CountableFrame,
  type ProcessCountState,
} from './process-counts';
import {
  mergeHistoryTurns,
  mergeRefreshedHistory,
  prependTurns,
} from './history';
import { appendReasoning, appendToolCall, type ProcessStep } from './process-steps';
import {
  appendThinking as appendTimelineThinking,
  appendTimelineText,
  appendToolCall as appendTimelineToolCall,
  applyToolResult,
  parseToolResultFrame,
  type ChatTimelineItem,
} from './timeline';

export type ChatTurn =
  | { kind: 'user'; id: string; text: string; attachments?: TurnAttachment[] }
  | {
      kind: 'assistant';
      id: string;
      text: string;
      timeline?: ChatTimelineItem[];
      /** Images/files the agent pushed during this turn. */
      attachments?: TurnAttachment[];
      /** Files this reply wrote or edited (history stamp). */
      editedFiles?: string[];
      /** Server-side message id (history); keys file checkpoints. */
      serverId?: string;
    }
  | {
      kind: 'error';
      id: string;
      text: string;
      retryText?: string;
      retryAttachments?: TurnAttachment[];
    }
  | {
      kind: 'hitl';
      id: string;
      pendingId: string;
      summary: string;
      detail?: string;
      actions: HitlActionRequest[];
      questions: AskQuestion[];
      status: 'pending' | 'approved' | 'rejected';
      resolution?: HitlResolution;
      message?: string;
      /** Set when the pause is a device-tool approval, not server HITL. */
      deviceCall?: { callId: string; name: string; input: unknown };
    };

export interface HitlPending {
  pendingId: string;
  threadId?: string;
  summary: string;
  detail?: string;
  actions: HitlActionRequest[];
  reviewConfigs: HitlReviewConfig[];
  questions: AskQuestion[];
  /** True while the resume request is in flight. */
  submitting?: boolean;
  /** Last resume failure; the card stays actionable. */
  error?: string;
  /** Set when the pause is a device-tool approval, not server HITL. */
  deviceCall?: { callId: string; name: string; input: unknown };
}

export interface ChatTurnState {
  threadId: string | null;
  turns: ChatTurn[];
  /** True while tokens are flowing or a turn is active. */
  streaming: boolean;
  /** Composer blocked: streaming, stop waiting for terminal, or HITL. */
  busy: boolean;
  hitl: HitlPending | null;
  process: ProcessCountState;
  /** Reasoning / tool trace of the turn on screen, for the expandable card. */
  trace: ProcessStep[];
  stopRequested: boolean;
  /** Monotonic id seed for local turn keys. */
  idSeq: number;
}

export type ChatTurnAction =
  | { type: 'reset' }
  | { type: 'threadReady'; threadId: string }
  | {
      type: 'historyLoaded';
      threadId: string;
      turns: ChatTurn[];
      hitl?: HitlPending | null;
      process?: ProcessCountState;
      /** Precomputed trace from the replayed messages; derived when omitted. */
      trace?: ProcessStep[];
      /** Server reports a turn still streaming for this thread. */
      turnActive?: boolean;
    }
  | {
      type: 'historyPrepended';
      threadId: string;
      turns: ChatTurn[];
    }
  | {
      type: 'historyRefreshed';
      threadId: string;
      turns: ChatTurn[];
      turnActive?: boolean;
    }
  | {
      type: 'userSend';
      text: string;
      attachments?: TurnAttachment[];
    }
  /** Retrying a failed send: the optimistic user turn is already on screen. */
  | { type: 'resendStarted' }
  | {
      type: 'sendFailed';
      retryText: string;
      message: string;
      retryAttachments?: TurnAttachment[];
    }
  | { type: 'clearRetry'; retryText: string }
  | { type: 'stopRequested' }
  | { type: 'stopTimedOut'; message: string }
  | { type: 'flushTokens'; delta: string }
  | {
      type: 'frame';
      frame: ServerFrame;
      defaults: { hitlTitle: string; sendFailed: string };
    }
  | { type: 'hitlSubmitting' }
  | { type: 'hitlDecide' }
  | { type: 'hitlFailed'; message: string }
  | {
      type: 'deviceToolCall';
      callId: string;
      name: string;
      input: unknown;
      summary: string;
      detail?: string;
    };

export function initialChatTurnState(): ChatTurnState {
  return {
    threadId: null,
    turns: [],
    streaming: false,
    busy: false,
    hitl: null,
    process: emptyProcessCounts(),
    trace: [],
    stopRequested: false,
    idSeq: 0,
  };
}

function nextId(state: ChatTurnState, prefix: string): { id: string; idSeq: number } {
  const idSeq = state.idSeq + 1;
  return { id: `${prefix}-${idSeq}`, idSeq };
}

function frameThreadId(frame: ServerFrame): string | undefined {
  if (typeof frame !== 'object' || frame === null) {
    return undefined;
  }
  const value = (frame as { thread_id?: unknown }).thread_id;
  return typeof value === 'string' ? value : undefined;
}

/**
 * Frames that clear `stopRequested` in the reducer. The stop watchdog in
 * the thread screen disarms on the same predicate — one source of truth,
 * so the two cannot drift.
 */
export function endsStopWait(frame: ServerFrame): boolean {
  switch (frame.type) {
    case 'turn.started':
    case 'turn.resumed':
    case 'turn.ended':
    case 'done':
    case 'error':
    case 'hitl_required':
      return true;
    case 'turn_status':
      return (frame as { active?: unknown }).active !== true;
    default:
      return false;
  }
}

function isCountable(frame: ServerFrame): CountableFrame | null {
  switch (frame.type) {
    case 'reasoning':
    case 'token':
    case 'tool_result':
    case 'turn.started':
    case 'turn.ended':
    case 'done':
      return { type: frame.type };
    case 'tool_call_chunk': {
      const index = (frame as { index?: unknown }).index;
      return typeof index === 'number' ? { type: 'tool_call_chunk', index } : null;
    }
    default:
      return null;
  }
}

function appendAssistantText(
  turns: ChatTurn[],
  idSeq: number,
  delta: string,
): {
  turns: ChatTurn[];
  idSeq: number;
} {
  const last = turns[turns.length - 1];
  if (last?.kind === 'assistant') {
    const copy = turns.slice();
    copy[copy.length - 1] = {
      ...last,
      text: last.text + delta,
      timeline: appendTimelineText(last.timeline ?? [], delta),
    };
    return { turns: copy, idSeq };
  }
  const next = nextId({ idSeq } as ChatTurnState, 'a');
  return {
    turns: [
      ...turns,
      {
        kind: 'assistant',
        id: next.id,
        text: delta,
        timeline: appendTimelineText([], delta),
      },
    ],
    idSeq: next.idSeq,
  };
}

function updateAssistantTimeline(
  turns: ChatTurn[],
  idSeq: number,
  update: (items: ChatTimelineItem[]) => ChatTimelineItem[],
  create: boolean,
): {
  turns: ChatTurn[];
  idSeq: number;
} {
  const last = turns[turns.length - 1];
  if (last?.kind === 'assistant') {
    const copy = turns.slice();
    copy[copy.length - 1] = {
      ...last,
      timeline: update(last.timeline ?? []),
    };
    return { turns: copy, idSeq };
  }
  if (!create) {
    return { turns, idSeq };
  }
  const next = nextId({ idSeq } as ChatTurnState, 'a');
  return {
    turns: [
      ...turns,
      {
        kind: 'assistant',
        id: next.id,
        text: '',
        timeline: update([]),
      },
    ],
    idSeq: next.idSeq,
  };
}

function clearBusy(state: ChatTurnState): ChatTurnState {
  return {
    ...state,
    streaming: false,
    busy: state.hitl !== null,
    stopRequested: false,
  };
}

export function reduceChatTurn(state: ChatTurnState, action: ChatTurnAction): ChatTurnState {
  switch (action.type) {
    case 'reset':
      return initialChatTurnState();

    case 'threadReady':
      if (state.threadId === action.threadId) {
        return state;
      }
      // A pending approval belongs to the thread that raised it; never carry
      // it into another conversation.
      return {
        ...state,
        threadId: action.threadId,
        hitl: null,
        busy: state.streaming || state.stopRequested,
      };

    case 'historyLoaded': {
      if (state.threadId && state.threadId !== action.threadId) {
        // Stale history for a previous thread — ignore.
        return state;
      }
      const turnActive = action.turnActive === true;
      const merged = mergeHistoryTurns(
        state.threadId === action.threadId ? state.turns : [],
        action.turns,
        turnActive,
      );
      const process = action.process ?? emptyProcessCounts();
      const hitl = action.hitl === undefined ? state.hitl : action.hitl;
      // Preserve an in-flight live turn; history must not unlock the composer mid-stream.
      const liveBusy = state.streaming || state.stopRequested || state.busy;
      const streaming = turnActive || (liveBusy ? state.streaming : false);
      return {
        ...state,
        threadId: action.threadId,
        turns: merged,
        hitl,
        process,
        trace: action.trace ?? state.trace,
        streaming,
        busy: streaming || liveBusy || hitl !== null,
        stopRequested: streaming && liveBusy ? state.stopRequested : false,
      };
    }

    case 'historyPrepended': {
      if (state.threadId !== action.threadId || action.turns.length === 0) {
        return state;
      }
      return { ...state, turns: prependTurns(state.turns, action.turns) };
    }

    case 'historyRefreshed': {
      if (state.threadId !== action.threadId) {
        return state;
      }
      const turnActive = action.turnActive === true;
      return {
        ...state,
        turns: mergeRefreshedHistory(state.turns, action.turns, turnActive),
        streaming: turnActive ? true : state.streaming,
        busy: turnActive || state.busy,
      };
    }

    case 'userSend': {
      const { id, idSeq } = nextId(state, 'u');
      return {
        ...state,
        idSeq,
        turns: [
          ...state.turns,
          {
            kind: 'user',
            id,
            text: action.text,
            attachments: action.attachments,
          },
        ],
        streaming: true,
        busy: true,
        hitl: null,
        // Each send starts a fresh trace; the card explains the turn in flight.
        trace: [],
        stopRequested: false,
      };
    }

    case 'resendStarted':
      return {
        ...state,
        streaming: true,
        busy: true,
        stopRequested: false,
      };

    case 'sendFailed': {
      const { id, idSeq } = nextId(state, 'e');
      return clearBusy({
        ...state,
        idSeq,
        turns: [
          ...state.turns,
          {
            kind: 'error',
            id,
            text: action.message,
            retryText: action.retryText,
            retryAttachments: action.retryAttachments,
          },
        ],
      });
    }

    case 'clearRetry':
      return {
        ...state,
        turns: state.turns.filter(t => !(t.kind === 'error' && t.retryText === action.retryText)),
      };

    case 'stopRequested':
      return { ...state, stopRequested: true, busy: true };

    case 'stopTimedOut': {
      const { id, idSeq } = nextId(state, 'e');
      return clearBusy({
        ...state,
        idSeq,
        turns: [...state.turns, { kind: 'error', id, text: action.message }],
      });
    }

    case 'flushTokens': {
      if (!action.delta) {
        return state;
      }
      const appended = appendAssistantText(state.turns, state.idSeq, action.delta);
      return {
        ...state,
        turns: appended.turns,
        idSeq: appended.idSeq,
        streaming: true,
        busy: true,
      };
    }

    case 'deviceToolCall': {
      const { id, idSeq } = nextId(state, 'h');
      const hitl: HitlPending = {
        pendingId: action.callId,
        summary: action.summary,
        detail: action.detail,
        actions: [],
        reviewConfigs: [],
        questions: [],
        deviceCall: { callId: action.callId, name: action.name, input: action.input },
      };
      return {
        ...state,
        idSeq,
        streaming: false,
        busy: true,
        stopRequested: false,
        hitl,
        turns: [
          ...state.turns.filter(t => t.kind !== 'hitl' || t.status !== 'pending'),
          {
            kind: 'hitl',
            id,
            pendingId: action.callId,
            summary: action.summary,
            detail: action.detail,
            actions: [],
            questions: [],
            status: 'pending',
            deviceCall: { callId: action.callId, name: action.name, input: action.input },
          },
        ],
      };
    }

    case 'hitlSubmitting':
      if (!state.hitl) {
        return state;
      }
      return {
        ...state,
        busy: true,
        hitl: { ...state.hitl, submitting: true, error: undefined },
      };

    case 'hitlDecide':
      return {
        ...state,
        hitl: null,
        // Keyed by pending id so historical approved/rejected cards survive.
        turns: state.turns.filter(t => t.kind !== 'hitl' || t.status !== 'pending'),
        streaming: true,
        busy: true,
      };

    case 'hitlFailed':
      if (state.hitl) {
        return {
          ...state,
          busy: true,
          hitl: { ...state.hitl, submitting: false, error: action.message },
        };
      }
      {
        const { id, idSeq } = nextId(state, 'e');
        return clearBusy({
          ...state,
          idSeq,
          turns: [...state.turns, { kind: 'error', id, text: action.message }],
        });
      }

    case 'frame': {
      const tid = frameThreadId(action.frame);
      if (tid && state.threadId && tid !== state.threadId) {
        return state;
      }

      let next = state;
      const countable = isCountable(action.frame);
      if (countable) {
        const process = applyProcessFrame(next.process, countable);
        next = { ...next, process };
      }

      switch (action.frame.type) {
        case 'token': {
          const delta = (action.frame as { content?: unknown }).content;
          if (typeof delta !== 'string' || !delta) {
            return next;
          }
          // Tokens flush through the screen timer via flushTokens; mark busy only.
          return { ...next, streaming: true, busy: true };
        }
        case 'reasoning': {
          const delta = (action.frame as { content?: unknown }).content;
          if (typeof delta !== 'string' || !delta) {
            return { ...next, streaming: true, busy: true };
          }
          const updated = updateAssistantTimeline(
            next.turns,
            next.idSeq,
            items => appendTimelineThinking(items, delta),
            true,
          );
          return {
            ...next,
            turns: updated.turns,
            idSeq: updated.idSeq,
            trace: appendReasoning(next.trace, delta),
            streaming: true,
            busy: true,
          };
        }
        case 'tool_call_chunk': {
          const frame = action.frame as {
            name?: unknown;
            index?: unknown;
            display_name?: unknown;
            id?: unknown;
          };
          if (typeof frame.name !== 'string') {
            return next;
          }
          const index =
            typeof frame.index === 'number' ? frame.index : next.trace.length;
          const updated = updateAssistantTimeline(
            next.turns,
            next.idSeq,
            items =>
              appendTimelineToolCall(items, {
                index,
                name: frame.name as string,
                rawName: frame.name as string,
                displayName:
                  typeof frame.display_name === 'string'
                    ? frame.display_name
                    : undefined,
                id: typeof frame.id === 'string' ? frame.id : undefined,
              }),
            true,
          );
          return {
            ...next,
            turns: updated.turns,
            idSeq: updated.idSeq,
            trace: appendToolCall(next.trace, {
              index,
              name: frame.name,
              displayName:
                typeof frame.display_name === 'string'
                  ? frame.display_name
                  : undefined,
            }),
          };
        }
        case 'tool_result': {
          const result = parseToolResultFrame(action.frame);
          const updated = updateAssistantTimeline(
            next.turns,
            next.idSeq,
            items => applyToolResult(items, result),
            false,
          );
          return { ...next, turns: updated.turns, idSeq: updated.idSeq };
        }
        case 'attachment': {
          const attachment = attachmentFromFrame(action.frame);
          if (!attachment) {
            return next;
          }
          const turns = next.turns.slice();
          for (let i = turns.length - 1; i >= 0; i -= 1) {
            const turn = turns[i];
            if (turn.kind === 'user') {
              break;
            }
            if (turn.kind !== 'assistant') {
              continue;
            }
            const existing = turn.attachments ?? [];
            if (existing.some((item) => sameAttachment(item, attachment))) {
              return next;
            }
            turns[i] = { ...turn, attachments: [...existing, attachment] };
            return { ...next, turns, streaming: true, busy: true };
          }
          const { id, idSeq } = nextId(next, 'a');
          return {
            ...next,
            idSeq,
            streaming: true,
            busy: true,
            turns: [
              ...turns,
              {
                kind: 'assistant',
                id,
                text: '',
                attachments: [attachment],
              },
            ],
          };
        }
        case 'turn.started':
        case 'turn.resumed':
          return {
            ...next,
            streaming: true,
            busy: true,
            hitl: null,
            turns: next.turns.filter(t => t.kind !== 'hitl'),
            stopRequested: false,
          };
        case 'turn_status': {
          const active = (action.frame as { active?: unknown }).active === true;
          return {
            ...next,
            streaming: active,
            busy: active || next.hitl !== null,
            stopRequested: active ? next.stopRequested : false,
          };
        }
        case 'turn.ended':
        case 'done':
          return clearBusy(next);
        case 'error': {
          const message = (action.frame as { message?: unknown }).message;
          const { id, idSeq } = nextId(next, 'e');
          return clearBusy({
            ...next,
            idSeq,
            hitl: null,
            turns: [
              ...next.turns.filter(t => t.kind !== 'hitl'),
              {
                kind: 'error',
                id,
                text: typeof message === 'string' ? message : action.defaults.sendFailed,
              },
            ],
          });
        }
        case 'hitl_required': {
          const frame = action.frame as {
            request?: unknown;
            thread_id?: unknown;
          };
          const parsed = parseHitlRequest(
            frame.request,
            action.defaults.hitlTitle,
          );
          if (!parsed) {
            // Fail closed when the payload has no actionable requests.
            return clearBusy(next);
          }
          const hitl: HitlPending = {
            ...parsed,
            threadId:
              typeof frame.thread_id === 'string'
                ? frame.thread_id
                : (next.threadId ?? undefined),
          };
          return {
            ...next,
            streaming: false,
            busy: true,
            stopRequested: false,
            hitl,
          };
        }
        case 'user': {
          // Echo — skip if we already appended the local user turn.
          const content = (action.frame as { content?: unknown }).content;
          if (typeof content !== 'string' || !content) {
            return next;
          }
          const last = next.turns[next.turns.length - 1];
          if (last?.kind === 'user' && last.text === content) {
            return next;
          }
          const { id, idSeq } = nextId(next, 'u');
          return {
            ...next,
            idSeq,
            turns: [...next.turns, { kind: 'user', id, text: content }],
          };
        }
        default:
          return next;
      }
    }

    default:
      return state;
  }
}
