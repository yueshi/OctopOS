/**
 * Domain types mirroring docs/api-contract.md (Octop 1.0.3b4).
 * Field names follow the server exactly; optional = may be absent in payloads.
 */

// ---------------------------------------------------------------------------
// Auth & user
// ---------------------------------------------------------------------------

export interface OctopUser {
  id: string;
  username: string;
  role: string;
  display_name: string | null;
  locale: string | null;
  permissions: string[];
  has_password?: boolean;
  avatar_icon?: string | null;
  avatar_url?: string | null;
}

export interface LoginResult {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  user: OctopUser;
}

export interface MfaChallenge {
  mfa_required: true;
  mfa_token: string;
  methods: string[];
  user_hint: string | null;
  locale: string | null;
}

// ---------------------------------------------------------------------------
// Agents, teams, experts
// ---------------------------------------------------------------------------

/** Server copy that may arrive as a plain string or a zh/en pair. */
export type LocalizedText = string | { zh?: string; en?: string };

/** Locale-keyed string lists (quick prompts legacy shape, task examples). */
export type LocalizedList = { zh?: string[]; en?: string[] };

/**
 * One quick prompt from the welcome endpoint. `title` labels the pill;
 * `prompt` is the message body a tap should draft (often a template ending
 * in "…:\n\n" for the user to complete). `color` is a light-mode pastel the
 * app deliberately ignores — surfaces stay on theme tokens.
 */
export interface QuickPromptItem {
  title: LocalizedText;
  description?: LocalizedText;
  prompt: LocalizedText;
  color?: string;
  icon_name?: string;
}

/**
 * Quick prompt payload from the welcome endpoint. Current servers send rich
 * `QuickPromptItem[]` (mixed with plain strings on older rows); the legacy
 * `{zh,en}` string-list pair is still accepted. `main` has no welcome
 * endpoint (404) — callers fall back to their own suggestions.
 */
export type QuickPrompts = (QuickPromptItem | string)[] | LocalizedList | null;

/** Locale-keyed routine examples from the welcome endpoint. */
export type TaskExamples = LocalizedList | null;

/** Payload of `GET /api/agents/{id}/chat/welcome`. */
export interface AgentWelcome {
  welcome_message?: LocalizedText | null;
  quick_prompts?: QuickPrompts;
  task_examples?: TaskExamples;
}

export type AgentKind = 'expert' | 'team';

export interface AgentSummary {
  id: string;
  agent_id: string;
  name: string;
  description: string | null;
  kind: AgentKind;
  state: string;
  default_model: string | null;
  icon_name: string | null;
  icon_url: string | null;
  color: string | null;
  welcome_message: string | null;
  is_shared: boolean;
  /** True when the signed-in user created this expert (server-provided). */
  is_owner?: boolean;
  owner_username: string | null;
  member_ids?: string[];
  unread_count: number;
  persona_mbti?: string | null;
}

export interface AgentStatus {
  state: string;
  last_error: string | null;
  channels: { id: string; kind: string; name: string }[];
  cron_jobs: { id: string; prompt: string; trigger: string }[];
}

// ---------------------------------------------------------------------------
// Threads & history
// ---------------------------------------------------------------------------

export interface ThreadSummary {
  thread_id: string;
  title: string | null;
  last_active: string | null;
  created_at: string | null;
  pinned: boolean;
  unread_count: number;
  turn_active: boolean;
  conversation_mode: ConversationMode | null;
  model_ref: string | null;
  /** Thread origin: "dashboard" for App/Web, "cli"/"mcp", or an IM channel id. */
  channel_type?: string | null;
}

export type ConversationMode = 'ask' | 'plan' | 'craft';
export type ReasoningMode = 'auto' | 'enabled' | 'disabled';
export type ChatRole = 'user' | 'assistant' | 'tool';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'tool_use'; name: string; id: string; input: unknown }
  | {
      type: 'tool_result';
      id: string;
      name: string;
      output: unknown;
      artifact?: unknown;
      error_code?: string;
    };

/** History UI metadata for files the user attached on a prior turn. */
export interface InboundAttachmentMeta {
  filename: string;
  media_type: string;
  kind: 'image' | 'file' | string;
  workspace_path: string;
}

export interface HistoryMessage {
  id?: string;
  role: ChatRole;
  content: ContentBlock[];
  created_at?: string;
  status?: 'error';
  error_code?: string;
  agent_id?: string;
  duration_ms?: number;
  /** Present on user turns that carried inbound uploads (dashboard history). */
  inbound_attachments?: InboundAttachmentMeta[];
  /** Persisted resolved HITL decision (`octop_hitl`). */
  hitl?: unknown;
  /** Workspace files written/edited by this assistant turn. */
  edited_files?: unknown;
}

/** Open approval/question pause for the thread, when one is waiting. */
export interface HitlPendingPayload {
  pending_id?: string;
  action_requests: unknown[];
  review_configs?: unknown[];
}

export interface HistoryPage {
  thread_id: string;
  messages: HistoryMessage[];
  has_more: boolean;
  next_cursor: string | null;
  turn_active: boolean;
  hitl_pending: HitlPendingPayload | null;
  /** Legacy threads build their projection in the background. */
  history_loading?: boolean;
  history_status?: string;
  history_retry_after_ms?: number;
}

// ---------------------------------------------------------------------------
// Chat WebSocket frames (docs/api-contract.md → Chat WebSocket)
// ---------------------------------------------------------------------------

export interface TurnAttachment {
  type: 'image' | 'file' | 'video' | 'audio';
  workspace_path: string;
  filename?: string;
  media_type?: string;
  /**
   * JWT-protected relative preview/download path from the upload response
   * (`/api/agents/…/media/preview?…`). Used when building vision content
   * blocks and when rendering thumbnails; never a host absolute URL.
   */
  url?: string;
  /**
   * Local file URI for optimistic bubble thumbnails. Client-only — stripped
   * before the WebSocket frame is sent.
   */
  local_uri?: string;
  /**
   * Extra preview URLs to try when the primary one 404s (history media whose
   * tool output path is relative to the sandbox's `temp/` directory).
   * Client-only.
   */
  fallback_urls?: string[];
}

export interface UserTurnFrame {
  type: 'user_turn';
  /** Plain-text shorthand; omit when `messages` already carries the text block. */
  text?: string;
  thread_id?: string;
  model?: string;
  reasoning_mode?: ReasoningMode;
  reasoning_effort?: string;
  conversation_mode?: ConversationMode;
  knowledge_base_ids?: string[];
  /** Device tool catalog names this phone offers on the turn. */
  device_tools?: string[];
  delivery?: 'auto' | 'steer' | 'follow_up';
  client_pending_id?: string;
  expected_turn_id?: string;
  /**
   * Convenience list — `ChatSocket.sendUserTurn` rewrites these into
   * OpenAI-style `messages[].content` image/file blocks (the server ignores
   * a top-level `attachments` field).
   */
  attachments?: TurnAttachment[];
  /** OpenAI-style messages; preferred wire form when attachments are present. */
  messages?: { role: string; content: unknown; id?: string }[];
}

export type ClientFrame =
  | UserTurnFrame
  | { type: 'ping' }
  | { type: 'subscribe'; thread_id: string }
  | { type: 'cancel'; thread_id: string }
  | {
      type: 'device_tools.register';
      tools: {
        name: string;
        description: string;
        input_schema: Record<string, unknown>;
        requires_confirmation: boolean;
      }[];
    }
  | { type: 'device_tool_result'; call_id: string; output?: unknown; error?: string };

export type ServerFrame =
  | { type: 'turn.started'; turn_id: string; seq: number; phase: string; thread_id?: string }
  | { type: 'turn.resumed'; thread_id?: string }
  | {
      type: 'turn.ended';
      turn_id: string;
      failed: boolean | null;
      hitl_paused?: boolean;
      thread_id?: string;
    }
  | {
      type: 'user';
      content: string;
      message_id?: string;
      thread_id?: string;
      attachments?: TurnAttachment[];
    }
  | { type: 'token'; content: string; thread_id?: string }
  | { type: 'reasoning'; content: string; thread_id?: string }
  | {
      type: 'tool_call_chunk';
      /** Tool call id; matches `tool_call_id` on the later tool_result. */
      id?: string;
      name: string;
      args: unknown;
      index: number;
      display_name?: string;
      thread_id?: string;
    }
  | {
      type: 'tool_result';
      // Live harness frames carry `messages: [ToolMessage]`; some senders
      // flatten the result into id/name/output.
      name?: string;
      id?: string;
      output?: unknown;
      artifact?: unknown;
      messages?: unknown[];
      display_name?: string;
      thread_id?: string;
    }
  | { type: 'state_update'; node: string; thread_id?: string }
  | {
      type: 'hitl_required';
      request: { pending_id: string; [key: string]: unknown };
      thread_id?: string;
    }
  | {
      type: 'done';
      duration_ms?: number;
      hitl_paused?: boolean;
      team_member_continuing?: boolean;
      thread_id?: string;
    }
  | { type: 'error'; message: string; error_code?: string; thread_id?: string }
  | { type: 'thread_title'; thread_id: string; title: string }
  | {
      type: 'attachment';
      kind?: string;
      url?: string;
      preview_url?: string;
      data?: string;
      filename?: string;
      path?: string;
      mime_type?: string;
      thread_id?: string;
    }
  | { type: 'pong' }
  | { type: 'turn_status'; thread_id: string; active: boolean }
  | {
      type: 'device_tool_call';
      call_id: string;
      name: string;
      input: unknown;
      thread_id?: string;
    }
  | {
      type: 'steer.ack';
      status: string;
      reason?: string;
      turn_id?: string;
      pending_id?: string;
      queue_length?: number;
    }
  | { type: string; [key: string]: unknown }; // forward-compat: unknown frames are ignored, never crash

// ---------------------------------------------------------------------------
// Knowledge bases, cron, proactive care
// ---------------------------------------------------------------------------

export interface KnowledgeBase {
  knowledge_base_id: string;
  name: string;
  description: string | null;
  shared: boolean;
  owner_username: string | null;
  icon_url: string | null;
}

/** One installed skill from `GET /api/agents/{id}/skills`. */
export interface SkillSummary {
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  /** builtin | package | workspace */
  kind: string;
  corrupt?: boolean;
  error?: string;
}

/** One connector instance from `GET /api/connector-instances`. */
export interface ConnectorInstanceSummary {
  instance_id: string;
  kind: string;
  display_name: string | null;
  description?: string | null;
  status: string;
  mcp_server_name?: string | null;
  shared?: boolean;
  owner_username?: string | null;
  owner_display_name?: string | null;
  can_manage?: boolean;
}

export interface KnowledgeDocument {
  /** Primary id; some payloads only send `document_id`. */
  id?: string;
  path: string;
  /** Basename; folders and files both carry this. */
  filename: string;
  /** True for folder rows; omit/false = file. */
  is_dir?: boolean;
  byte_size?: number;
  updated_at?: number | string | null;
  /** Alias of `id` on some payloads. */
  document_id?: string;
}

export type CronTrigger = string; // "cron:0 9 * * *" | "interval:3600" | "date:…" | "agently:…"

/**
 * How a cron job delivers: `text` posts the prompt as a plain reminder
 * (no model call); `agent` runs it as a real assistant turn. The server
 * defaults to `text`, so anything the app creates as an instruction must
 * say `agent` explicitly.
 */
export type CronTaskType = 'text' | 'agent';

export interface CronJob {
  id: string;
  agent_id?: string;
  name: string | null;
  trigger: CronTrigger;
  prompt: string;
  enabled: boolean;
  next_run?: string | null;
  task_type?: CronTaskType;
  /** Unix seconds of the last run; absent on older servers. */
  last_run_at?: number | null;
  last_status?: string | null;
  last_error?: string | null;
}

export interface ProactiveCareConfig {
  enabled: boolean;
  active_hours_start: string;
  active_hours_end: string;
  min_interval_hours: number;
  max_interval_hours: number;
}

export interface DashboardPush {
  type: 'dashboard_push';
  agent_id: string;
  thread_id: string | null;
  text: string;
  agent_name: string | null;
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

// ── Token usage (src/octop/api/routers/usage.py) ────────────────────────────

/** Time scope of a usage query. Dates are `YYYY-MM-DD`, months `YYYY-MM`. */
export type UsageWindow =
  | 'today'
  | 'yesterday'
  | 'last_7d'
  | 'last_30d'
  | 'all'
  | `day:${string}`
  | `month:${string}`
  | `range:${string}:${string}`;

export type UsageGranularity = 'total' | 'by_day' | 'by_agent' | 'by_model' | 'by_user';

export interface UsageCounters {
  input_tokens: number;
  uncached_input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  model_calls: number;
  turns: number;
}

/**
 * One slice of a summary. `key` is the day (`YYYY-MM-DD`), agent id, model
 * name (`(unknown)` when the ledger has none) or user id; `label` is the
 * display name where the server knows one (expert names, user names).
 */
export interface UsageBucket extends UsageCounters {
  key: string;
  label: string;
}

export interface UsageSummary extends UsageCounters {
  window: string;
  granularity: string;
  /** Unix seconds; `range_start` is 0 for the `all` window. */
  range_start: number;
  range_end: number;
  /** Whole percent of input tokens served from cache. */
  cache_hit_percent: number;
  avg_per_turn: number;
  /** `by_day` is newest first; the others are largest first. At most 100. */
  buckets: UsageBucket[];
}

export interface HealthStatus {
  ok: boolean;
  started_at?: string;
  db?: string;
  users_loaded?: number;
  agents_running?: number;
}

export interface Preferences {
  locale: string | null;
  preferred_model?: string | null;
  timezone?: string | null;
}

export interface UploadResult {
  workspace_path: string;
  url: string;
  /** Alias of `url` on newer servers. */
  access_url?: string;
  filename: string;
  media_type: string;
  path?: string;
}

// ---------------------------------------------------------------------------
// Voice (STT / TTS active config)
// ---------------------------------------------------------------------------

export type VoiceCapability = 'stt' | 'tts' | 'both';

export interface ActiveVoice {
  stt: string;
  tts: string;
  /** True when the active STT provider can stream over WebSocket. */
  stt_realtime?: boolean;
}

export interface VoiceProvider {
  id: number;
  name: string;
  kind: string;
  capability: VoiceCapability;
  enabled: boolean;
  note?: string | null;
}

export interface VoiceTranscribeResult {
  text: string;
  confidence?: number | null;
}
