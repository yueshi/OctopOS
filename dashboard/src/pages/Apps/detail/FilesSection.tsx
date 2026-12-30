import { Spin, Typography } from "antd";
import { Image as ImageIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AppFile } from "../../../api/modules/apps";
import { fileTreeIcon } from "../../../utils/fileTreeIcon";
import { formatBytes } from "../../../utils/formatBytes";
import { useIsMobile } from "../../../hooks/useIsMobile";
import { InfoSection } from "./shared";

const { Text } = Typography;

/** Assets keep no file extension, so resolve their icon by folder. */
function fileIcon(file: AppFile) {
  if (file.name.startsWith("assets/")) {
    return <ImageIcon size={14} color="#8b5cf6" aria-hidden />;
  }
  return fileTreeIcon(file.path, 14);
}

/** App files list shared by the settings tab and the read-only info drawer. */
export default function FilesSection({
  files,
  loading,
}: {
  files: AppFile[];
  loading: boolean;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();

  return (
    <InfoSection title={t("apps.filesTitle")} hint={t("apps.filesHint")}>
      {loading ? (
        <div style={{ padding: 24, textAlign: "center" }}>
          <Spin />
        </div>
      ) : (
        <>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t("apps.filesCount", { count: files.length })}
          </Text>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: isMobile
                ? "1fr"
                : "repeat(2, minmax(0, 1fr))",
              gap: 8,
              marginTop: 8,
              maxHeight: 300,
              overflowY: "auto",
            }}
          >
            {files.map((file) => (
              <div
                key={file.name}
                title={file.path}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  minWidth: 0,
                  padding: "7px 10px",
                  border: "1px solid rgba(5, 5, 5, 0.06)",
                  borderRadius: 8,
                  background: "#fafafa",
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    flexShrink: 0,
                  }}
                >
                  {fileIcon(file)}
                </span>
                <Text
                  ellipsis
                  style={{ fontSize: 13, minWidth: 0, flex: "1 1 auto" }}
                >
                  {file.name}
                </Text>
                <Text
                  type="secondary"
                  style={{
                    fontSize: 12,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  {formatBytes(file.size)}
                </Text>
              </div>
            ))}
          </div>
        </>
      )}
    </InfoSection>
  );
}
