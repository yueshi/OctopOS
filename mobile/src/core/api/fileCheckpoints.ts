import type { HttpClient } from "./http";

export interface TurnSummaryFile {
  path: string;
  added: number;
  removed: number;
  write_count: number;
  tool_names: string[];
}

export interface TurnSummary {
  files: TurnSummaryFile[];
  additions: number;
  deletions: number;
  reverted: boolean;
}

export interface RewindFilePreview {
  path: string;
  before: string | null;
  after: string | null;
  reason?: string | null;
  write_count?: number | null;
  tool_names?: string[] | null;
}

export interface RewindPreview {
  safe: RewindFilePreview[];
  unsafe: RewindFilePreview[];
  ignored: RewindFilePreview[];
  can_apply: boolean;
}

function base(agentId: string, threadId: string, messageId: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(
    threadId,
  )}/messages/${encodeURIComponent(messageId)}/files`;
}

/** Per-turn file checkpoints: summary, unified diff and rewind. */
export class FileCheckpointsApi {
  constructor(private readonly http: HttpClient) {}

  summary(agentId: string, threadId: string, messageId: string): Promise<TurnSummary> {
    return this.http.get(`${base(agentId, threadId, messageId)}/summary`);
  }

  diff(
    agentId: string,
    threadId: string,
    messageId: string,
    path: string,
  ): Promise<{ path: string; diff: string }> {
    return this.http.get(
      `${base(agentId, threadId, messageId)}/diff?path=${encodeURIComponent(path)}`,
    );
  }

  rewindPreview(
    agentId: string,
    threadId: string,
    messageId: string,
  ): Promise<RewindPreview> {
    return this.http.get(`${base(agentId, threadId, messageId)}/rewind/preview`);
  }

  rewindApply(
    agentId: string,
    threadId: string,
    messageId: string,
  ): Promise<{ applied: string[]; blocked: string[] }> {
    return this.http.post(`${base(agentId, threadId, messageId)}/rewind/apply`);
  }
}
