import * as Calendar from "expo-calendar/legacy";
import * as Contacts from "expo-contacts/legacy";
import * as SMS from "expo-sms";
import { Linking } from "react-native";

import {
  createDeviceToolRegistry,
  type ComposeMailInput,
  type ComposeSmsInput,
  type CreateEventInput,
  type DeleteEventInput,
  type DeviceActionResult,
  type DeviceCalendarEvent,
  type DeviceContact,
  type DeviceTool,
  type DialInput,
  type ListEventsInput,
  type SearchContactsInput,
} from "../core/device-tools";

async function ensureCalendar(): Promise<void> {
  const permission = await Calendar.requestCalendarPermissionsAsync();
  if (!permission.granted) {
    throw new Error("需要日历权限");
  }
}

async function calendars(): Promise<Calendar.Calendar[]> {
  return await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
}

async function listEvents(input: ListEventsInput): Promise<DeviceCalendarEvent[]> {
  await ensureCalendar();
  const rows = await calendars();
  if (rows.length === 0) {
    return [];
  }
  const days = input.days && input.days > 0 ? input.days : 7;
  const start = new Date();
  const end = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const events = await Calendar.getEventsAsync(
    rows.map((row) => row.id),
    start,
    end,
  );
  return events.slice(0, 100).map((event) => ({
    id: String(event.id),
    title: event.title || "",
    start: new Date(event.startDate as string | Date).getTime(),
    end: new Date(event.endDate as string | Date).getTime(),
    allDay: Boolean(event.allDay),
    location: event.location ?? null,
  }));
}

async function createEvent(input: CreateEventInput): Promise<{ id: string }> {
  await ensureCalendar();
  const rows = await calendars();
  const target = rows.find((row) => row.allowsModifications !== false);
  if (!target) {
    throw new Error("没有可写入的日历");
  }
  const start = new Date(input.start);
  if (Number.isNaN(start.getTime())) {
    throw new Error("start 不是有效时间");
  }
  const end = input.end ? new Date(input.end) : new Date(start.getTime() + 60 * 60 * 1000);
  if (Number.isNaN(end.getTime())) {
    throw new Error("end 不是有效时间");
  }
  const id = await Calendar.createEventAsync(target.id, {
    title: input.title,
    startDate: start,
    endDate: end,
    allDay: input.allDay ?? false,
    ...(input.location ? { location: input.location } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
  });
  return { id: String(id) };
}

async function deleteEvent(input: DeleteEventInput): Promise<{ id: string }> {
  await ensureCalendar();
  await Calendar.deleteEventAsync(input.id);
  return { id: input.id };
}

async function searchContacts(input: SearchContactsInput): Promise<DeviceContact[]> {
  const permission = await Contacts.requestPermissionsAsync();
  if (!permission.granted) {
    throw new Error("需要通讯录权限");
  }
  const response = await Contacts.getContactsAsync({
    fields: [Contacts.Fields.PhoneNumbers, Contacts.Fields.Emails],
    pageSize: 300,
  });
  const query = (input.query ?? "").trim().toLowerCase();
  const limit = input.limit && input.limit > 0 ? Math.min(input.limit, 50) : 20;
  return response.data
    .filter((contact) => !query || (contact.name ?? "").toLowerCase().includes(query))
    .slice(0, limit)
    .map((contact) => ({
      id: String(contact.id),
      name: contact.name ?? "",
      phones: (contact.phoneNumbers ?? [])
        .map((phone) => phone.number ?? "")
        .filter((number) => number.length > 0),
      emails: (contact.emails ?? [])
        .map((email) => email.email ?? "")
        .filter((address) => address.length > 0),
    }));
}

async function dial(input: DialInput): Promise<DeviceActionResult> {
  const url = `tel:${encodeURIComponent(input.number)}`;
  try {
    if (!(await Linking.canOpenURL(url))) {
      return { status: "unsupported" };
    }
    await Linking.openURL(url);
    return { status: "opened" };
  } catch {
    return { status: "unsupported" };
  }
}

async function composeSms(input: ComposeSmsInput): Promise<DeviceActionResult> {
  try {
    if (!(await SMS.isAvailableAsync())) {
      return { status: "unsupported" };
    }
    const { result } = await SMS.sendSMSAsync([input.number], input.body ?? "");
    return { status: result === "cancelled" ? "cancelled" : "opened" };
  } catch {
    return { status: "unsupported" };
  }
}

async function composeMail(input: ComposeMailInput): Promise<DeviceActionResult> {
  const params = new URLSearchParams();
  if (input.subject) {
    params.set("subject", input.subject);
  }
  if (input.body) {
    params.set("body", input.body);
  }
  const query = params.toString();
  const url = `mailto:${encodeURIComponent(input.to)}${query ? `?${query}` : ""}`;
  try {
    if (!(await Linking.canOpenURL(url))) {
      return { status: "unsupported" };
    }
    await Linking.openURL(url);
    return { status: "opened" };
  } catch {
    return { status: "unsupported" };
  }
}

let cached: DeviceTool[] | null = null;

/**
 * Device tools this build can run. Tools without a handler (direct call/SMS
 * send/SMS read/calendar update) are dropped from the registry and therefore
 * never offered to the model.
 */
export function getDeviceTools(): DeviceTool[] {
  if (!cached) {
    cached = createDeviceToolRegistry({
      listEvents,
      createEvent,
      deleteEvent,
      searchContacts,
      dial,
      composeSms,
      composeMail,
    });
  }
  return cached;
}
