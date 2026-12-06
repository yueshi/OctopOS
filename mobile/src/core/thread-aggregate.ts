import { AgentsApi } from "./api/agents";
import { ThreadsApi } from "./api/threads";
import type { HttpClient } from "./api/http";
import type { AgentSummary, ThreadSummary } from "./api/types";
import { isAppChannelThread } from "../utils/thread-channel";

export interface AppThreadRow {
  agentId: string;
  agentName: string;
  agent: AgentSummary;
  thread: ThreadSummary;
}

/** Recent threads per expert for the conversation tab. */
export const CHAT_THREAD_LIMIT = 20;
/** The task center aggregates more history than the chat list shows. */
export const TASK_THREAD_LIMIT = 50;

/**
 * App-channel threads across every expert, newest first. A single expert
 * failing is skipped so one bad workspace cannot blank the list.
 */
export async function loadAppThreads(
  httpClient: HttpClient,
  limit: number = CHAT_THREAD_LIMIT,
): Promise<AppThreadRow[]> {
  const agents = await new AgentsApi(httpClient).list("mine");
  const groups = await Promise.all(
    agents.map(async (agent: AgentSummary) => {
      try {
        const threads = await new ThreadsApi(httpClient).list(
          agent.agent_id,
          limit,
        );
        return threads
          .filter(isAppChannelThread)
          .map((thread) => ({
            agentId: agent.agent_id,
            agentName: agent.name,
            agent,
            thread,
          }));
      } catch {
        return [] as AppThreadRow[];
      }
    }),
  );
  return groups
    .flat()
    .sort((a, b) =>
      String(
        b.thread.last_active ?? b.thread.created_at ?? "",
      ).localeCompare(String(a.thread.last_active ?? a.thread.created_at ?? "")),
    );
}
