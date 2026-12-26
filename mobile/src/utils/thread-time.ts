/** Format a thread's last_active/created_at without assuming seconds vs ISO. */
export function threadTime(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      return "";
    }
    return new Date(value * 1000).toLocaleDateString();
  }
  const text = String(value).trim();
  if (!text || text === "0") {
    return "";
  }
  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleDateString();
  }
  return text.slice(0, 16);
}
