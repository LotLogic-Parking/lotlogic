// Eastern wall-clock times for boot texts and boot approval emails.

/** "3:42 PM" in Eastern time; missing or unreadable -> "?". */
export function clockET(iso: string | null | undefined): string {
  if (!iso) return "?";
  try {
    return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  } catch {
    return "?";
  }
}

const dayET = (t: Date) => t.toLocaleDateString("en-US", { timeZone: "America/New_York" });

/** "7:00 PM" when `iso` falls on the same Eastern day as `now`, else "Fri 7:00 PM" (a car held by a pause can be days old). */
export function clockETFrom(iso: string | null | undefined, now: Date): string {
  if (!iso) return "?";
  const t = new Date(iso);
  if (!Number.isFinite(t.getTime())) return "?";
  if (dayET(t) === dayET(now)) return clockET(iso);
  const day = t.toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short" });
  return `${day} ${clockET(iso)}`;
}
