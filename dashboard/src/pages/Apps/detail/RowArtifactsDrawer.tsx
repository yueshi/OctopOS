import { Drawer } from "antd";
import { useTranslation } from "react-i18next";

import { useIsMobile } from "../../../hooks/useIsMobile";
import AppArtifactsPanel from "./AppArtifactsPanel";

interface Props {
  open: boolean;
  onClose: () => void;
  appId: string;
  tableKey: string;
  rowId: string;
  canManage: boolean;
  canPublish: boolean;
}

export default function RowArtifactsDrawer({
  open,
  onClose,
  appId,
  tableKey,
  rowId,
  canManage,
  canPublish,
}: Props) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  return (
    <Drawer
      title={t("apps.artifactsRowTitle", "Row artifacts")}
      open={open}
      onClose={onClose}
      width={isMobile ? "100%" : 760}
      destroyOnHidden
    >
      <AppArtifactsPanel
        appId={appId}
        tableKey={tableKey}
        rowId={rowId}
        canManage={canManage}
        canPublish={canPublish}
      />
    </Drawer>
  );
}
