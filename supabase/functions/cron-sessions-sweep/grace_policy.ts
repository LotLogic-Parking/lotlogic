// ── What the sweep does to a `grace` visit that never registered ────────
//
// Truck plaza: at GRACE_EXPIRY_MINUTES the visit is thrown away
// (closed_clean, no violation) — the plaza's own rule since 2026-04.
//
// Apartment (Gabe, 2026-11-12: "keep it on screen, red"): the visit stays
// open so the office sees the car under Visitors here as "Not registered"
// until the exit camera reads it leaving, or, once BOOT_DRIVER_PHONES is
// set, until bootDispatch moves it to `expired` at the dispatch minute.
// Only a visit nobody has seen for STALE_HOURS is closed, so a car the exit
// camera missed does not sit on the screen for ever.
//
// Enforcement pause (2026-11-17): while a property is paused the sweep keeps
// its apartment grace visits (index.ts), where bootDispatch could act on them
// (holdGraceForPause). After the pause, `seenFloor` is the pause's end, so
// the stale clock starts no earlier than that: gate cameras do not re-read
// parked cars, and without the floor a car that arrived early in a long pause
// would be closed clean before bootDispatch ever saw it. A property bootDispatch
// can never act on (no exit camera, no drivers) keeps the normal stale rule.

import type { SupabaseClient } from "@supabase/supabase-js";

export const APARTMENT_GRACE_STALE_HOURS_DEFAULT = 24;

export type GraceDecision = "close" | "keep";

export function graceDecision(input: {
  propertyType: string | null | undefined;
  enteredAt: string;
  lastDetectedAt: string | null | undefined;
  now: Date;
  expiryMinutes: number;
  staleHours?: number;
  seenFloor?: string | null;
}): GraceDecision {
  const nowMs = input.now.getTime();
  const entered = Date.parse(input.enteredAt);
  if (!Number.isFinite(entered)) return "keep";
  if (input.propertyType !== "apartment") {
    return nowMs - entered >= input.expiryMinutes * 60_000 ? "close" : "keep";
  }
  const last = input.lastDetectedAt ? Date.parse(input.lastDetectedAt) : NaN;
  const floor = input.seenFloor ? Date.parse(input.seenFloor) : NaN;
  const seen = Math.max(entered, Number.isFinite(last) ? last : entered, Number.isFinite(floor) ? floor : entered);
  const staleMs = (input.staleHours ?? APARTMENT_GRACE_STALE_HOURS_DEFAULT) * 3_600_000;
  return nowMs - seen >= staleMs ? "close" : "keep";
}

/**
 * Keep a grace visit open through an enforcement pause? Only at an apartment
 * that is paused (or whose pause state is unknown this tick) and where
 * bootDispatch could dispatch it afterwards: drivers configured and an exit
 * camera. Anywhere else nothing would act on the kept visit, and it would
 * only sit on the office screen after the car had gone.
 */
export function holdGraceForPause(i: { propertyType: string | null; paused: boolean; bootable: boolean }): boolean {
  return i.propertyType === "apartment" && i.paused && i.bootable;
}

// ── Resident visits nobody has seen (Norman Lofts, 2026-11-30) ───────────
//
// A resident visit closes only on an exit hint (index.ts closeResident) or an
// exit read. At a gate whose exit camera misses most cars, it stays open for
// days and the office screen shows the car as here. Residents are never
// enforced (boot and overstay read grace and registered visits; plate
// verdicts read resident_plates), so this only fixes the screen. Apartments
// only; a visit with an exit hint is left to closeResident. 48 h by default,
// not 24, because residents park for days. Closed at the last sighting,
// never at now.

export const APARTMENT_RESIDENT_STALE_HOURS_DEFAULT = 48;

/**
 * Review fix (2026-11-30): this step is OFF unless APARTMENT_RESIDENT_STALE_HOURS
 * is set to a positive number. Closing a resident visit that is still parked
 * removes the exact match camera-snapshot's rule A needs when that car later
 * drives out, and the read can then close a similar-plate guest visit
 * (closed_early: pass cancelled, 24 h hold) or stand down a real boot. Turn it
 * on only once findLateExitVisit ignores a read whose exact plate is an
 * approved resident plate. null = off.
 */
export function residentStaleHours(raw: string | undefined | null): number | null {
  if (raw == null || String(raw).trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function residentStaleDecision(i: {
  propertyType: string | null | undefined;
  enteredAt: string;
  lastDetectedAt: string | null | undefined;
  exitHintedAt: string | null | undefined;
  now: Date;
  staleHours?: number;
}): "close" | "keep" {
  if (i.propertyType !== "apartment" || i.exitHintedAt) return "keep";
  const entered = Date.parse(i.enteredAt);
  const last = i.lastDetectedAt ? Date.parse(i.lastDetectedAt) : NaN;
  const seen = Number.isFinite(last) ? last : entered;
  if (!Number.isFinite(seen)) return "keep";
  const hours = Number.isFinite(i.staleHours) ? i.staleHours! : APARTMENT_RESIDENT_STALE_HOURS_DEFAULT;
  return i.now.getTime() - seen >= hours * 3_600_000 ? "close" : "keep";
}

type ResidentRow = {
  id: string; entered_at: string; last_detected_at: string | null; exit_hinted_at: string | null;
  properties?: { property_type?: string | null } | { property_type?: string | null }[] | null;
};

/**
 * The step behind index.ts closeStaleResidents: open apartment resident
 * visits unseen for staleHours are closed closed_clean at the last sighting
 * (last_detected_at, else entered_at). No hold. Guarded on state resident.
 */
export async function closeStaleApartmentResidents(db: SupabaseClient, o: { now: Date; staleHours: number }): Promise<number> {
  const hours = Number.isFinite(o.staleHours) ? o.staleHours : APARTMENT_RESIDENT_STALE_HOURS_DEFAULT;
  // coalesce(last_detected_at, entered_at) >= entered_at, so entered_at past the cutoff is necessary.
  const cutoff = new Date(o.now.getTime() - hours * 3_600_000).toISOString();
  const { data, error } = await db.from("plate_sessions")
    .select("id,entered_at,last_detected_at,exit_hinted_at,properties!inner(property_type)")
    .eq("state", "resident")
    .is("exited_at", null)
    .is("exit_hinted_at", null)
    .eq("properties.property_type", "apartment")
    .lt("entered_at", cutoff)
    // Longest unseen first, so visits seen recently ('keep') cannot fill the 500 rows.
    .order("last_detected_at", { ascending: true, nullsFirst: true })
    .limit(500);
  if (error) throw error;
  let closed = 0;
  for (const s of (data ?? []) as unknown as ResidentRow[]) {
    const propertyType = (Array.isArray(s.properties) ? s.properties[0] : s.properties)?.property_type ?? null;
    if (residentStaleDecision({ propertyType, enteredAt: s.entered_at, lastDetectedAt: s.last_detected_at, exitHintedAt: s.exit_hinted_at, now: o.now, staleHours: hours }) !== "close") continue;
    const exitedAt = s.last_detected_at ?? s.entered_at;
    const upd = await db.from("plate_sessions")
      .update({ state: "closed_clean", exited_at: exitedAt, updated_at: o.now.toISOString() })
      .eq("id", s.id)
      .eq("state", "resident")
      .is("exited_at", null)
      .select("id");
    if (upd.error) throw upd.error;
    if (!upd.data || upd.data.length === 0) continue;
    console.log(`close_resident_stale session=${s.id} exited_at=${exitedAt}`);
    closed++;
  }
  return closed;
}
