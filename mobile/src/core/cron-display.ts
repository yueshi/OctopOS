/**
 * Human-readable cron trigger text. Unknown shapes fall back to the raw
 * expression so a future server trigger never renders blank.
 */

const WEEKDAYS = "日一二三四五六";

export function describeTrigger(trigger: string): string {
  const [kind, ...rest] = trigger.split(":");
  const value = rest.join(":");
  switch (kind) {
    case "cron":
      return describeCronExpression(value) ?? `按计划 ${value || trigger}`;
    case "interval":
      return describeInterval(Number(value));
    case "date":
      return `定时 ${formatUnixDate(parseDate(value)) ?? value}`;
    case "agently":
      return "由事件触发";
    default:
      return trigger;
  }
}

function isDigits(value: string): boolean {
  return /^\d+$/.test(value);
}

function describeCronExpression(expression: string): string | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length < 5) {
    return null;
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const pad = (value: string) => value.padStart(2, "0");
  const time =
    isDigits(minute) && isDigits(hour) ? `${pad(hour)}:${pad(minute)}` : null;

  if (time) {
    if (dayOfMonth === "*" && month === "*" && dayOfWeek === "*") {
      return `每天 ${time}`;
    }
    if (dayOfMonth === "*" && month === "*" && /^\d$/.test(dayOfWeek)) {
      return `每周${WEEKDAYS[Number(dayOfWeek)]} ${time}`;
    }
    if (isDigits(dayOfMonth) && month === "*" && dayOfWeek === "*") {
      return `每月 ${dayOfMonth} 日 ${time}`;
    }
  }
  if (/^\*\/\d+$/.test(minute) && hour === "*") {
    return `每 ${minute.split("/")[1]} 分钟`;
  }
  return null;
}

function describeInterval(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "按间隔";
  }
  if (seconds % 3600 === 0) {
    return `每 ${seconds / 3600} 小时`;
  }
  if (seconds % 60 === 0) {
    return `每 ${seconds / 60} 分钟`;
  }
  return `每 ${seconds} 秒`;
}

function parseDate(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Unix seconds → local `YYYY-MM-DD HH:mm`; null for missing/invalid. */
export function formatUnixDate(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) {
    return null;
  }
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `last_run_at` is Unix seconds; tolerate ISO strings from older payloads. */
export function formatLastRun(ts: number | string | null | undefined): string | null {
  if (typeof ts === "number") {
    return ts > 0 ? formatUnixDate(ts * 1000) : null;
  }
  if (typeof ts === "string") {
    return formatUnixDate(parseDate(ts));
  }
  return null;
}
