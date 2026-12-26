import type { HttpClient } from './http';
import type { SkillSummary } from './types';

/** Per-agent skills (`SKILL.md` library). Read-only on mobile. */
export class SkillsApi {
  constructor(private readonly http: HttpClient) {}

  list(agentId: string): Promise<SkillSummary[]> {
    return this.http.get(`/api/agents/${agentId}/skills`);
  }
}
