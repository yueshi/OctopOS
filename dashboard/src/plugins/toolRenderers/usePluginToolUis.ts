import { useEffect, useRef } from "react";
import { pluginsApi } from "../../api/modules/plugins";
// Import the sources directly: going through the folder barrel (./index)
// makes this module and the barrel mutually dependent, which Rollup turns
// into a circular chunk with an unsafe execution order.
import { ensureBuiltinToolRenderers } from "./ensureBuiltins";
import { setPluginUiToolContext } from "./host";
import { loadInstalledPluginUis } from "./loader";
import { updateToolPluginIndex } from "./toolPluginIndex";

/**
 * Load builtin + installed plugin UI modules once per app session, and keep
 * the tool→plugin index fresh for chat renderer resolution.
 */
export function usePluginToolUis(opts: {
  agentId?: string | null;
  threadId?: string | null;
  enabled?: boolean;
}): void {
  const { agentId = null, threadId = null, enabled = true } = opts;
  const loading = useRef(false);

  useEffect(() => {
    ensureBuiltinToolRenderers();
  }, []);

  useEffect(() => {
    setPluginUiToolContext({ agentId, threadId });
  }, [agentId, threadId]);

  useEffect(() => {
    if (!enabled || loading.current) return;
    let cancelled = false;
    loading.current = true;
    (async () => {
      try {
        const plugins = await pluginsApi.list();
        if (cancelled) return;
        updateToolPluginIndex(plugins);
        await loadInstalledPluginUis(plugins);
      } catch (err) {
        console.warn("[plugin-ui] list/load failed:", err);
      } finally {
        loading.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);
}
