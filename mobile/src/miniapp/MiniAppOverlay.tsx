import { Modal, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { color } from "../theme";
import { WebViewHost } from "./WebViewHost";
import type { MiniAppLaunch } from "./types";

/**
 * WeChat-style in-conversation MiniApp surface: a full-screen sheet over the
 * chat. The chat screen stays mounted underneath, so closing the sheet returns
 * to the exact scroll position, draft and panel state.
 */
export function MiniAppOverlay({
  launch,
  onClose,
}: {
  launch: MiniAppLaunch | null;
  onClose: () => void;
}) {
  return (
    <Modal
      visible={launch !== null}
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
        {launch ? (
          <WebViewHost
            key={launch.app_id}
            appId={launch.app_id}
            appName={launch.name}
            initialApp={launch}
            onClose={onClose}
          />
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
});
