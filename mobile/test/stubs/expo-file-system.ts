/**
 * Test stub: hostBridge imports expo-file-system for the multipart upload
 * path, which needs a real RN runtime. Permission/capability tests never
 * reach it; the successful-upload path is covered on-device.
 */
export class File {
  constructor(..._args: unknown[]) {}
  async write(_bytes: Uint8Array): Promise<void> {}
  delete(): void {}
}

export const Paths = { cache: "/tmp" };
