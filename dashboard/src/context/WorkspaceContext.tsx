import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";
import { workspacesApi, type Workspace } from "../api/modules/workspaces";

const STORAGE_KEY = "octop:workspace";

interface WorkspaceContextValue {
  workspaces: Workspace[];
  currentWorkspaceId: string | null;
  currentWorkspace: Workspace | null;
  loading: boolean;
  error: string | null;
  selectWorkspace: (workspaceId: string) => void;
  refresh: () => Promise<void>;
}

const defaultValue: WorkspaceContextValue = {
  workspaces: [],
  currentWorkspaceId: null,
  currentWorkspace: null,
  loading: false,
  error: null,
  selectWorkspace: () => undefined,
  refresh: async () => undefined,
};

const WorkspaceContext = createContext<WorkspaceContextValue>(defaultValue);

function loadStoredWorkspaceId(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeWorkspaceId(workspaceId: string | null): void {
  try {
    if (workspaceId) localStorage.setItem(STORAGE_KEY, workspaceId);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

function pickInitialWorkspace(
  workspaces: Workspace[],
  storedId: string | null,
): Workspace | null {
  if (storedId) {
    const stored = workspaces.find((w) => w.workspace_id === storedId);
    if (stored) return stored;
  }
  return workspaces.find((w) => w.kind === "personal") ?? workspaces[0] ?? null;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState<string | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await workspacesApi.list();
      setWorkspaces(rows);
      setError(null);
      setCurrentWorkspaceId((previous) => {
        const stored = previous ?? loadStoredWorkspaceId();
        const chosen = pickInitialWorkspace(rows, stored);
        const nextId = chosen?.workspace_id ?? null;
        if (nextId !== stored) storeWorkspaceId(nextId);
        return nextId;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selectWorkspace = useCallback((workspaceId: string) => {
    storeWorkspaceId(workspaceId);
    setCurrentWorkspaceId(workspaceId);
  }, []);

  const currentWorkspace = useMemo(
    () => workspaces.find((w) => w.workspace_id === currentWorkspaceId) ?? null,
    [workspaces, currentWorkspaceId],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      workspaces,
      currentWorkspaceId,
      currentWorkspace,
      loading,
      error,
      selectWorkspace,
      refresh,
    }),
    [
      workspaces,
      currentWorkspaceId,
      currentWorkspace,
      loading,
      error,
      selectWorkspace,
      refresh,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  return useContext(WorkspaceContext);
}
