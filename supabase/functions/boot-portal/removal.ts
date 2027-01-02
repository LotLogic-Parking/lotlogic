// The agent's removal note (owner, 2026-12-24): marking a boot removed requires the time it came off, how much was
// collected and whether a tow was dispatched, plus an optional free note. Kept on the placement's notes and on the
// "removed" event; boot_deployments.unlocked_at stays the server's clock.
import { HttpError } from "../_shared/boot.ts";

export const MAX_COLLECTED_CENTS = 500000;
const DAY_MS = 24 * 3600 * 1000;
const FUTURE_SLACK_MS = 5 * 60 * 1000;

export interface Removal { removedAt: string; collectedCents: number; towDispatched: boolean; towed: boolean | null; note: string }

/** towWasDispatched: a tow_dispatched event exists for the boot. Then the agent says whether the car was towed instead
 * (owner, 2026-12-24: taking off a boot marked for tow texts the tow company a cancellation, unless it was towed). */
export function removalBody(body: Record<string, unknown>, now = Date.now(), towWasDispatched = false): Removal {
  const at = typeof body.removed_at === "string" ? Date.parse(body.removed_at) : NaN;
  if (!Number.isFinite(at)) throw new HttpError(400, "time_required", "Enter the time the boot came off.");
  if (at > now + FUTURE_SLACK_MS) throw new HttpError(400, "time_future", "That time is in the future. Check it.");
  if (at < now - DAY_MS) throw new HttpError(400, "time_old", "That time is more than a day ago. Check it.");
  const c = body.collected_cents;
  if (typeof c !== "number" || !Number.isInteger(c) || c < 0) {
    throw new HttpError(400, "collected_required", "Enter how much was collected ($0 if nothing).");
  }
  if (c > MAX_COLLECTED_CENTS) throw new HttpError(400, "collected_too_high", "That amount is too high. Check it.");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 1000) : "";
  const removedAt = new Date(at).toISOString();
  if (towWasDispatched) {
    if (typeof body.towed !== "boolean") throw new HttpError(400, "towed_required", "Say whether the car was towed.");
    return { removedAt, collectedCents: c, towDispatched: true, towed: body.towed, note };
  }
  if (typeof body.tow_dispatched !== "boolean") throw new HttpError(400, "tow_required", "Say whether a tow was dispatched.");
  return { removedAt, collectedCents: c, towDispatched: body.tow_dispatched, towed: null, note };
}

/** One line for the placement's notes, in Eastern time. */
export function removalLine(r: Removal): string {
  const t = new Date(r.removedAt).toLocaleString("en-US", {
    timeZone: "America/New_York", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  return `Removed ${t} · collected $${(r.collectedCents / 100).toFixed(2)} · tow dispatched: ${r.towDispatched ? "yes" : "no"}` +
    (r.towed === null ? "" : ` · towed: ${r.towed ? "yes" : "no"}`) + (r.note ? ` · ${r.note}` : "");
}

// ---------------------------------------------------------------- Boot off (owner, 2027-01-02)
// "we dont need them to sign afterwards, and i want it to be simpler for reporting collected, cash or card after only":
// on a boot still on the car and unpaid, the agent says how the motorist paid (card, run on LotLogic's Square app
// directly, or cash) and how much, with the removal note, and the boot is released and taken off in one step.
export type PayMethod = "card" | "cash";
export interface BootOff extends Removal { method: PayMethod }

export function bootOffBody(body: Record<string, unknown>, now = Date.now(), towWasDispatched = false): BootOff {
  const method = body.method;
  if (method !== "card" && method !== "cash") throw new HttpError(400, "method_required", "Say how they paid: card or cash.");
  const c = body.collected_cents;
  if (typeof c !== "number" || !Number.isInteger(c) || c <= 0) {
    throw new HttpError(400, "collected_required", "Enter how much they paid.");
  }
  return { ...removalBody(body, now, towWasDispatched), method };
}

/** The placement's notes line: how they paid, then the removal. */
export function bootOffLine(b: BootOff): string {
  return `Paid ${b.method} (reported by the agent) · ${removalLine(b)}`;
}
