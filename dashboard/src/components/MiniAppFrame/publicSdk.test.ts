import { beforeAll, describe, expect, it, vi } from "vitest";

import appSdkSource from "../../../../src/octop/infra/apps/app_sdk.js?raw";

beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

describe("shared SDK public mode", () => {
  it("returns an anonymous viewer and rejects writes locally", async () => {
    (window as unknown as Record<string, unknown>).__OCTOP_PUBLIC__ = true;
    try {
      new Function(appSdkSource)();
      const app = (
        window as unknown as {
          octopApp: {
            me: () => Promise<Record<string, unknown>>;
            appendRow: (row: object) => Promise<unknown>;
            device: { viewport: { width: number; height: number } };
          };
        }
      ).octopApp;
      await expect(app.me()).resolves.toMatchObject({
        permission: "view",
        authenticated: false,
        viewer: null,
        is_owner: false,
      });
      await expect(app.appendRow({ title: "x" })).rejects.toThrow(
        /read-only public link/,
      );
      expect(app.device.viewport.width).toBeGreaterThanOrEqual(0);
    } finally {
      delete (window as unknown as Record<string, unknown>).__OCTOP_PUBLIC__;
    }
  });
});
