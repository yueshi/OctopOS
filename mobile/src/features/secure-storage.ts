import * as SecureStore from "expo-secure-store";

export const StorageKeys = {
  baseUrl: "octop.baseUrl",
  accessToken: "octop.accessToken",
} as const;

export const storage = {
  get(key: string): Promise<string | null> {
    return SecureStore.getItemAsync(key);
  },
  set(key: string, value: string): Promise<void> {
    return SecureStore.setItemAsync(key, value);
  },
  delete(key: string): Promise<void> {
    return SecureStore.deleteItemAsync(key);
  },
};
