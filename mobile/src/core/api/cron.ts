import type { HttpClient } from './http';
import type { CronJob, CronTaskType, CronTrigger } from './types';

export interface CronJobDraft {
  name?: string;
  trigger: CronTrigger;
  prompt: string;
  enabled: boolean;
  /** Defaults to `text` server-side; the builder sends `agent` so routines
   * run as real assistant turns instead of posting the prompt verbatim. */
  task_type?: CronTaskType;
}

export class CronApi {
  constructor(private readonly http: HttpClient) {}

  settings(): Promise<{ timezone: string }> {
    return this.http.get('/api/cron/settings');
  }

  list(agentId: string): Promise<CronJob[]> {
    return this.http.get(`/api/agents/${agentId}/cron`);
  }

  create(agentId: string, draft: CronJobDraft): Promise<CronJob> {
    return this.http.post(`/api/agents/${agentId}/cron`, draft);
  }

  update(agentId: string, cronId: string, patch: Partial<CronJobDraft>): Promise<CronJob> {
    return this.http.patch(`/api/agents/${agentId}/cron/${cronId}`, patch);
  }

  remove(agentId: string, cronId: string): Promise<void> {
    return this.http.delete(`/api/agents/${agentId}/cron/${cronId}`);
  }

  runNow(agentId: string, cronId: string): Promise<void> {
    return this.http.post(`/api/agents/${agentId}/cron/${cronId}/run-now`);
  }
}
