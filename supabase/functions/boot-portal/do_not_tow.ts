// A strip mall's do-not-tow list (public.property_do_not_tow; lotlogic-backend
// migration 20261215160000_property_strip_mall.sql). Owner, 2026-12-15: "the
// strip malls will only have a do not tow list no passes". LotLogic's admins
// alone edit it; an agent can't boot a listed plate there.
//
// Its own module so it is under test: index.ts runs Deno.serve when loaded and
// cannot be imported by a test. The reads come in as `DntReads`, so a test
// hands in plain functions.
//
//   • The boot check runs only at a strip mall (properties.is_strip_mall). A
//     failed read refuses (503 do_not_tow_check_failed): a boot that might be
//     on the list never goes ahead unchecked.
//   • Plates are compared normalized: upper case, letters and digits only, the
//     same as lock() stores them.

import { HttpError } from "../_shared/boot.ts";

export const DNT_PLATE_MAX = 12;
export const DNT_NOTE_MAX = 200;

/** "abc-123 " → "ABC123"; null when nothing usable is left (under 2 characters). */
export function dntPlate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const p = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, DNT_PLATE_MAX);
  return p.length >= 2 ? p : null;
}

/** The note, trimmed and capped, or null. */
export function dntNote(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, DNT_NOTE_MAX) : null;
}

export type DntReads = {
  /** properties.is_strip_mall; null when the read failed. */
  stripMall: (propertyId: string) => Promise<boolean | null>;
  /** Whether the plate is on the property's list; null when the read failed. */
  listed: (propertyId: string, plate: string) => Promise<boolean | null>;
};

export const DO_NOT_TOW_MESSAGE = (plate: string) =>
  `${plate} is on this property's do-not-tow list. Don't boot it.`;

/** lock()'s check: 409 do_not_tow for a listed plate at a strip mall; 503 when it can't tell. */
export async function refuseIfDoNotTow(reads: DntReads, propertyId: string | null, plate: string): Promise<void> {
  if (!propertyId) return;
  const mall = await reads.stripMall(propertyId);
  if (mall === null) throw new HttpError(503, "do_not_tow_check_failed", "Could not check the do-not-tow list. Try again.");
  if (!mall) return;
  const hit = await reads.listed(propertyId, plate);
  if (hit === null) throw new HttpError(503, "do_not_tow_check_failed", "Could not check the do-not-tow list. Try again.");
  if (hit) throw new HttpError(409, "do_not_tow", DO_NOT_TOW_MESSAGE(plate));
}
