import { Descriptions, Typography } from "antd";
import { useTranslation } from "react-i18next";

import type { AppDetail, AppFile } from "../../../api/modules/apps";
import { formatServerDateTime } from "../../../utils/formatMessageTime";
import { useServerTimezone } from "../../../hooks/useServerTimezone";
import { useIsMobile } from "../../../hooks/useIsMobile";
import CapabilitiesSection from "./CapabilitiesSection";
import FilesSection from "./FilesSection";
import IngressSection from "./IngressSection";
import ServicesSection from "./ServicesSection";
import WebhooksSection from "./WebhooksSection";

const { Text } = Typography;

interface Props {
  detail: AppDetail;
  permissionText: string;
  canManage: boolean;
  capabilityDraft: string[];
  savingCapabilities: boolean;
  onCapabilityDraftChange: (next: string[]) => void;
  onSaveCapabilities: () => void;
  files: AppFile[];
  filesLoading: boolean;
}

/**
 * App-level settings for editors: basic info, page capabilities, external
 * services, events (ingress + webhooks) and files. Table-level settings live
 * in the Data tab's table settings popover.
 */
export default function AppSettingsTab({
  detail,
  permissionText,
  canManage,
  capabilityDraft,
  savingCapabilities,
  onCapabilityDraftChange,
  onSaveCapabilities,
  files,
  filesLoading,
}: Props) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const isMobile = useIsMobile();

  const anchors = [
    { id: "basic", label: t("apps.settingsBasic", "Basic info") },
    {
      id: "capabilities",
      label: t("apps.capabilities.title", "Page capabilities"),
    },
    { id: "services", label: t("apps.services.title", "External services") },
    { id: "events", label: t("apps.settingsEvents", "Events") },
    { id: "files", label: t("apps.filesTitle", "Files") },
  ];
  const scrollTo = (id: string) => {
    document
      .getElementById(`settings-${id}`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div style={{ display: "flex", gap: 24, alignItems: "flex-start" }}>
      {!isMobile && (
        <nav
          aria-label={t("apps.settingsTab", "Settings")}
          style={{
            width: 140,
            flex: "none",
            position: "sticky",
            top: 0,
            paddingTop: 24,
          }}
        >
          {anchors.map((anchor) => (
            <button
              key={anchor.id}
              type="button"
              onClick={() => scrollTo(anchor.id)}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                border: "none",
                background: "transparent",
                cursor: "pointer",
                padding: "4px 0",
                color: "var(--fn-text-secondary)",
                fontSize: 13,
              }}
            >
              {anchor.label}
            </button>
          ))}
        </nav>
      )}
      <div style={{ flex: 1, minWidth: 0, paddingBottom: 24 }}>
        <div id="settings-basic" style={{ scrollMarginTop: 8 }}>
          <section style={{ marginTop: 24 }}>
            <Text strong>{t("apps.settingsBasic", "Basic info")}</Text>
            <div style={{ marginTop: 10 }}>
              <Descriptions
                column={1}
                size="small"
                bordered
                labelStyle={{ width: 120, whiteSpace: "nowrap" }}
              >
                <Descriptions.Item label={t("apps.createdByLabel")}>
                  {detail.owner_username || "—"}
                </Descriptions.Item>
                <Descriptions.Item label={t("apps.agentLabel")}>
                  {detail.agent_name || detail.agent_id}
                </Descriptions.Item>
                <Descriptions.Item label={t("apps.permissionLabel")}>
                  {permissionText}
                </Descriptions.Item>
                <Descriptions.Item label={t("apps.rowsLabel")}>
                  {t("apps.rows", { count: detail.row_count })}
                </Descriptions.Item>
                <Descriptions.Item label={t("apps.createdAt")}>
                  {formatServerDateTime(detail.created_at, timeZone)}
                </Descriptions.Item>
                <Descriptions.Item label={t("apps.updatedAt")}>
                  {formatServerDateTime(detail.updated_at, timeZone)}
                </Descriptions.Item>
                <Descriptions.Item label={t("apps.appId")}>
                  <Text code copyable={{ text: detail.app_id }}>
                    {detail.app_id}
                  </Text>
                </Descriptions.Item>
              </Descriptions>
            </div>
          </section>
        </div>
        <div id="settings-capabilities" style={{ scrollMarginTop: 8 }}>
          <CapabilitiesSection
            canManage={canManage}
            draft={capabilityDraft}
            saving={savingCapabilities}
            onChange={onCapabilityDraftChange}
            onSave={onSaveCapabilities}
          />
        </div>
        <div id="settings-services" style={{ scrollMarginTop: 8 }}>
          <ServicesSection
            appId={detail.app_id}
            open
            canManage={canManage}
          />
        </div>
        <div id="settings-events" style={{ scrollMarginTop: 8 }}>
          <IngressSection appId={detail.app_id} open canManage={canManage} />
          <WebhooksSection appId={detail.app_id} open canManage={canManage} />
        </div>
        <div id="settings-files" style={{ scrollMarginTop: 8 }}>
          <FilesSection files={files} loading={filesLoading} />
        </div>
      </div>
    </div>
  );
}
