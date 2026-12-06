import { describe, expect, it } from "vitest";

import { parseAppEventFrame } from "./appEventFrame";

describe("parseAppEventFrame", () => {
  it("parses a valid app_event frame", () => {
    expect(
      parseAppEventFrame({
        type: "app_event",
        app_id: "app_1",
        event_id: "evt_1",
        event_type: "order.created",
        summary: "new order",
      }),
    ).toEqual({
      type: "app_event",
      app_id: "app_1",
      event_id: "evt_1",
      event_type: "order.created",
      summary: "new order",
    });
  });

  it("ignores other frame types", () => {
    expect(
      parseAppEventFrame({
        type: "dashboard_push",
        app_id: "app_1",
        event_id: "evt_1",
        event_type: "order.created",
      }),
    ).toBeNull();
  });

  it("rejects frames without app/event identity", () => {
    expect(
      parseAppEventFrame({
        type: "app_event",
        app_id: "",
        event_id: "evt_1",
        event_type: "order.created",
      }),
    ).toBeNull();
    expect(
      parseAppEventFrame({
        type: "app_event",
        app_id: "app_1",
        event_id: "",
        event_type: "order.created",
      }),
    ).toBeNull();
    expect(
      parseAppEventFrame({
        type: "app_event",
        app_id: "app_1",
        event_id: "evt_1",
        event_type: "",
      }),
    ).toBeNull();
  });

  it("rejects non-objects", () => {
    expect(parseAppEventFrame(null)).toBeNull();
    expect(parseAppEventFrame("app_event")).toBeNull();
  });
});
