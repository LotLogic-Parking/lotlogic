// Keyed-boot rules for the portal (docs/keyed-boots.md). A keyed boot is an ordinary numbered boot opened with its key:
// placed and taken off by an agent's hands, never by command. Boots are not registered: the record is the placement.
// Pure: no database, so keyed.test.ts covers every rule.
import { HttpError } from "../_shared/boot.ts";

export const OPEN = ["locking", "active", "release_authorized"];

/** Any action on a car: the placement must still be on it. */
export function openCheck<T extends { status: string }>(dep: T | null): asserts dep is T {
  if (!dep || !OPEN.includes(dep.status)) throw new HttpError(409, "not_on_car", "This boot isn't on a car any more. Reload.");
}

/** Marking a boot removed: only once it is released (paid by card or cash, waived, or emergency). */
export function removeCheck<T extends { status: string; plate_text: string }>(dep: T | null): asserts dep is T {
  openCheck(dep);
  if (dep.status !== "release_authorized") {
    throw new HttpError(402, "not_released",
      `The boot on ${dep.plate_text} hasn't been paid. The motorist pays by card on the pay page or in cash, or dispatch can waive the fee.`);
  }
}

/** The number painted on the boot, if the agent typed one: optional, so the key can be matched. */
export function bootNumber(v: unknown): string | null {
  const n = typeof v === "string" ? v.trim().replace(/^(boot\s*)?(no\.?|#)\s*/i, "").replace(/\s+/g, " ").slice(0, 20) : "";
  return n || null;
}

/** The agent's attestation, stored with the placement. */
export function attestation(name: string, number: string | null, plate: string, state: string | null, at: Date): string {
  const when = at.toLocaleString("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  });
  return `I, ${name}, placed ${number ? `boot No. ${number}` : "a boot"} on the vehicle with plate ${plate}${state ? ` (${state})` : ""} on ${when}. ` +
    "The plate, photo and location I submitted are accurate.";
}
