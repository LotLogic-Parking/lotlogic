// The agent's removal note (owner, 2026-12-24): marking a boot removed requires the time it came off, how much was
// collected and whether a tow was dispatched, plus an optional free note. Kept on the placement's notes and on the
// "removed" event; boot_deployments.unlocked_at stays the server's clock.
import { HttpError } from "../_shared/boot.ts";

export const MAX_COLLECTED_CENTS = 500000;
const DAY_MS = 24 * 3600 * 1000;
const FUTURE_SLACK_MS = 5 * 60 * 1000;

export interface Removal { removedAt: string; collectedCents: number; towDispatched: boolean; note: string }

export function removalBody(body: Record<string, unknown>, now = Date.now()): Removal {
  const at = typeof body.removed_at === "string" ? Date.parse(body.removed_at) : NaN;
  if (!Number.isFinite(at)) throw new HttpError(400, "time_required", "Enter the time the boot came off.");
  if (at > now + FUTURE_SLACK_MS) throw new HttpError(400, "time_future", "That time is in the future. Check it.");
  if (at < now - DAY_MS) throw new HttpError(400, "time_old", "That time is more than a day ago. Check it.");
  const c = body.collected_cents;
  if (typeof c !== "number" || !Number.isInteger(c) || c < 0) {
    throw new HttpError(400, "collected_required", "Enter how much was collected ($0 if nothing).");
  }
  if (c > MAX_COLLECTED_CENTS) throw new HttpError(400, "collected_too_high", "That amount is too high. Check it.");
  if (typeof body.tow_dispatched !== "boolean") throw new HttpError(400, "tow_required", "Say whether a tow was dispatched.");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 1000) : "";
  return { removedAt: new Date(at).toISOString(), collectedCents: c, towDispatched: body.tow_dispatched, note };
}

/** One line for the placement's notes, in Eastern time. */
export function removalLine(r: Removal): string {
  const t = new Date(r.removedAt).toLocaleString("en-US", {
    timeZone: "America/New_York", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  return `Removed ${t} · collected $${(r.collectedCents / 100).toFixed(2)} · tow dispatched: ${r.towDispatched ? "yes" : "no"}` +
    (r.note ? ` · ${r.note}` : "");
}
