import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import { Button, Spin } from "antd";
import PageShell from "../../layouts/PageShell";
import { useWorkspace } from "../../context/WorkspaceContext";
import { workspaceInvitesApi } from "../../api/modules/workspaceInvites";
import { apiErrorMessage } from "../../utils/apiError";

export default function WorkspaceInvitePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { token = "" } = useParams();
  const { refresh, selectWorkspace } = useWorkspace();
  const [state, setState] = useState<"loading" | "accepted" | "failed">(
    "loading",
  );
  const [workspaceName, setWorkspaceName] = useState("");
  const [error, setError] = useState("");

  const accept = useCallback(async () => {
    if (!token) {
      setState("failed");
      setError(t("workspaceInvite.failed"));
      return;
    }
    try {
      const accepted = await workspaceInvitesApi.accept(token);
      setWorkspaceName(accepted.name);
      selectWorkspace(accepted.workspace_id);
      await refresh();
      setState("accepted");
    } catch (err) {
      setState("failed");
      setError(apiErrorMessage(err, t("workspaceInvite.failed"), t));
    }
  }, [refresh, selectWorkspace, t, token]);

  useEffect(() => {
    void accept();
  }, [accept]);

  return (
    <PageShell title={t("workspaces.title")}>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 16,
          alignItems: "flex-start",
          padding: 24,
        }}
      >
        {state === "loading" ? (
          <>
            <Spin />
            <div>{t("workspaceInvite.accepting")}</div>
          </>
        ) : null}
        {state === "accepted" ? (
          <>
            <div>
              {t("workspaceInvite.accepted", {
                name: workspaceName || t("workspaces.personalSpace"),
              })}
            </div>
            <Button type="primary" onClick={() => navigate("/workspaces")}>
              {t("workspaceInvite.goToWorkspace")}
            </Button>
          </>
        ) : null}
        {state === "failed" ? (
          <>
            <div>{error}</div>
            <Button onClick={() => navigate("/workspaces")}>
              {t("workspaceInvite.goToWorkspace")}
            </Button>
          </>
        ) : null}
      </div>
    </PageShell>
  );
}
