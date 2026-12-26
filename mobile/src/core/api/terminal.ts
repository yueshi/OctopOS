import type { HttpClient } from "./http";

/** GET /api/agents/{id}/terminal/context — admin only. */
export interface TerminalContext {
  os: string;
  distro: string;
  shell: string;
  hostname: string;
  username: string;
  workspace_dir: string;
  agent_id: string;
  agent_name: string;
  terminal_supported: boolean;
  terminal_unsupported_reason: string | null;
}

export class TerminalApi {
  constructor(private readonly http: HttpClient) {}

  context(agentId: string): Promise<TerminalContext> {
    return this.http.get(
      `/api/agents/${encodeURIComponent(agentId)}/terminal/context`,
    );
  }
}
