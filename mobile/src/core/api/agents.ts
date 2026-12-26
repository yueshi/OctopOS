import type { HttpClient } from './http';
import type { AgentStatus, AgentSummary, AgentWelcome, UploadResult } from './types';

export type AgentScope = 'mine' | 'all';

export class AgentsApi {
  constructor(private readonly http: HttpClient) {}

  list(scope: AgentScope = 'mine'): Promise<AgentSummary[]> {
    return this.http.get(`/api/agents?scope=${scope}`);
  }

  get(agentId: string): Promise<AgentSummary> {
    return this.http.get(`/api/agents/${agentId}`);
  }

  status(agentId: string): Promise<AgentStatus> {
    return this.http.get(`/api/agents/${agentId}/status`);
  }

  start(agentId: string): Promise<void> {
    return this.http.post(`/api/agents/${agentId}/start`);
  }

  stop(agentId: string): Promise<void> {
    return this.http.post(`/api/agents/${agentId}/stop`);
  }

  markRead(agentId: string): Promise<void> {
    return this.http.post(`/api/agents/${agentId}/read`);
  }

  /** Per-expert welcome payload: greeting, quick prompts, routine examples. */
  welcome(agentId: string): Promise<AgentWelcome> {
    return this.http.get(`/api/agents/${agentId}/chat/welcome`);
  }

  /**
   * Uploads a file into the agent workspace `inbound/` (multipart field `file`).
   * Pass a Blob from `localFilePart` — Expo fetch rejects RN `{ uri, name, type }`.
   */
  upload(
    agentId: string,
    file: Blob,
    options: { signal?: AbortSignal; timeoutMs?: number; filename?: string } = {},
  ): Promise<UploadResult> {
    const form = new FormData();
    form.append('file', file, options.filename);
    return this.http.postForm(`/api/agents/${agentId}/upload`, form, {
      signal: options.signal,
      // Large images on slow uplinks need more than the 60s default.
      timeoutMs: options.timeoutMs ?? 180_000,
    });
  }

  create(body: { name: string; description?: string }): Promise<AgentSummary> {
    return this.http.post('/api/agents', body);
  }

  /** DELETE without throwing — cleanup paths tolerate missing agents. */
  async deleteAgentQuietly(agentId: string): Promise<void> {
    try {
      await this.http.delete(`/api/agents/${agentId}`);
    } catch {
      // cleanup only
    }
  }
}
