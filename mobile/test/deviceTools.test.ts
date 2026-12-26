/**
 * Device tool catalog: only tools with handlers are offered to the agent.
 * Pure Node tests (no Expo/React Native imports).
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  createDeviceToolRegistry,
  dispatchDeviceTool,
  type DeviceToolName,
} from "../src/core/device-tools";

const handlers = {
  listEvents: async () => [
    {
      id: "e1",
      title: "Standup",
      start: 0,
      end: 1,
      allDay: false,
      location: null,
    },
  ],
  createEvent: async () => ({ id: "e2" }),
  deleteEvent: async () => ({ id: "e1" }),
  searchContacts: async () => [],
  dial: async () => ({ status: "opened" as const }),
  composeSms: async () => ({ status: "opened" as const }),
  composeMail: async () => ({ status: "opened" as const }),
};

test("device tools: only implemented handlers are offered", () => {
  const names = createDeviceToolRegistry(handlers).map((tool) => tool.name);
  const expectedNames: DeviceToolName[] = [
    "device_calendar_events",
    "device_calendar_create_event",
    "device_calendar_delete_event",
    "device_contacts_search",
    "device_phone_dial",
    "device_sms_compose",
    "device_mail_compose",
  ];
  for (const expected of expectedNames) {
    assert.ok(names.includes(expected), `${expected} missing`);
  }
  const absentNames: DeviceToolName[] = [
    "device_calendar_update_event",
    "device_phone_call",
    "device_sms_read",
    "device_sms_send",
  ];
  for (const absent of absentNames) {
    assert.ok(!names.includes(absent), `${absent} must not be offered`);
  }
});

test("device tools: dispatch validates input before executing", async () => {
  const tools = createDeviceToolRegistry(handlers);
  const ok = await dispatchDeviceTool(tools, "device_phone_dial", {
    number: "10086",
  });
  assert.equal(ok.ok, true);
  const invalid = await dispatchDeviceTool(tools, "device_phone_dial", {});
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.match(invalid.error, /number/);
  }
});
