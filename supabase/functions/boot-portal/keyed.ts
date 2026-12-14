// Keyed-boot rules for the portal (docs/keyed-boots.md). A keyed boot is an ordinary numbered boot opened with its key:
// placed and taken off by an agent's hands, never by command. Pure: no database, so keyed.test.ts covers every rule.
import { HttpError } from "../_shared/boot.ts";

/** Marking a boot removed: only once it is released (paid by card or cash, waived, or emergency). */
export function removeCheck<T extends { status: string; plate_text: string }>(dep: T | null): asserts dep is T {
  if (!dep) throw new HttpError(409, "not_on_car", "This boot isn't on a car.");
  if (dep.status !== "release_authorized") {
    throw new HttpError(402, "not_released",
      `This boot on ${dep.plate_text} hasn't been paid. The motorist pays by scanning the QR code or in cash, or dispatch can waive the fee.`);
  }
}

/** POST /boot-add's body: the name, which should be the number painted on the boot and its key. */
export function newBootLabel(body: Record<string, unknown>): string {
  const label = typeof body.label === "string" ? body.label.trim().replace(/\s+/g, " ").slice(0, 60) : "";
  if (label.length < 2) throw new HttpError(400, "label_required", "Name the boot by the number on it, e.g. Boot 07.");
  return label;
}
