// Backstop for apartment_close.ts rule A. camera-snapshot matches an exit
// read against every open visit at the property as it arrives; this sweep
// re-checks exit reads that still belong to no visit (a stray at the time, an
// ingest error, a read logged before that code shipped) for the last
// EXIT_SWEEP_LOOKBACK_MINUTES, so an exit read is never left behind.
// Apartments only; reads below EXIT_SWEEP_MIN_SCORE are not evidence.

import type { SupabaseClient } from "@supabase/supabase-js";
import { closeVisitOnExit, findLateExitVisit } from "../camera-snapshot/apartment_close.ts";
import { candidatePlates } from "../camera-snapshot/plate_identity.ts";
import { countsAsExitRead, isExitCamera } from "./boot_dispatch.ts";

export const EXIT_SWEEP_LOOKBACK_MINUTES_DEFAULT = 15;
export const EXIT_SWEEP_MIN_SCORE_DEFAULT = 0.8;
export const EXIT_SWEEP_MAX_PER_TICK = 50;

export type StrayExitRow = {
  id: string;
  camera_id: string;
  property_id: string;
  normalized_plate: string | null;
  plate_text: string | null;
  confidence: number | null;
  created_at: string;
  cands?: unknown;
};

export type ExitSweepDeps = {
  db: SupabaseClient;
  now?: Date;
  lookbackMinutes?: number;
  minScore?: number;
  find?: typeof findLateExitVisit;
  close?: typeof closeVisitOnExit;
};

/** The stray exit reads worth a second look: one per property and plate,
 *  oldest first, scored at or above the floor. */
export function pickStrayExits(rows: StrayExitRow[], minScore: number): StrayExitRow[] {
  const seen = new Set<string>();
  const out: StrayExitRow[] = [];
  for (const r of rows) {
    if (!r.normalized_plate || typeof r.confidence !== "number" || r.confidence < minScore) continue;
    const key = `${r.property_id}:${r.normalized_plate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out.slice(0, EXIT_SWEEP_MAX_PER_TICK);
}

export async function sweepStrayApartmentExits(deps: ExitSweepDeps): Promise<{ examined: number; closed: number }> {
  const now = deps.now ?? new Date();
  const lookback = deps.lookbackMinutes ?? EXIT_SWEEP_LOOKBACK_MINUTES_DEFAULT;
  const minScore = deps.minScore ?? EXIT_SWEEP_MIN_SCORE_DEFAULT;
  const find = deps.find ?? findLateExitVisit;
  const close = deps.close ?? closeVisitOnExit;
  const since = new Date(now.getTime() - lookback * 60_000).toISOString();

  const q = await deps.db.from("plate_events")
    .select("id,camera_id,property_id,normalized_plate,plate_text,confidence,created_at,cands:raw_data->_pr_response->results->0->candidates,properties!inner(property_type)")
    .is("session_id", null)
    .eq("event_type", "exit")
    .eq("properties.property_type", "apartment")
    .gte("created_at", since)
    .gte("confidence", minScore)
    .order("created_at", { ascending: true })
    .limit(200);
  if (q.error) throw q.error;
  const rows = pickStrayExits((q.data ?? []) as unknown as StrayExitRow[], minScore);

  let closed = 0;
  for (const r of rows) {
    try {
      const readAt = new Date(r.created_at);
      const late = await find(deps.db, r.property_id, r.normalized_plate!, readAt, r.confidence, candidatePlates({ candidates: r.cands }, r.normalized_plate!));
      if (!late) continue;
      const kind = await close(deps.db, late.visit, r.camera_id, r.id, readAt);
      const upd = await deps.db.from("plate_events")
        .update({
          session_id: late.visit.id,
          match_reason: `exit sweep (${late.reason}): read "${r.plate_text}" closes visit ${late.visit.plate_text}`,
          matched_at: now.toISOString(),
        })
        .eq("id", r.id);
      if (upd.error) throw upd.error;
      closed++;
      console.log(`exit sweep (${late.reason}): session=${late.visit.id} visit_plate=${late.visit.normalized_plate} read=${r.normalized_plate} at ${r.created_at} -> ${kind}`);
    } catch (err) {
      console.warn(`exit sweep: event ${r.id} failed: ${String(err)}`);
    }
  }
  return { examined: rows.length, closed };
}

// ── Quick apartment exits (Norman Lofts, 2026-11-30) ─────────────────────
//
// camera-snapshot's apartment parking buffer (index.ts, PARKING_BUFFER_MINUTES
// = 1.5 for apartments) records an exit read that comes less than 90 s after
// entry on the visit (session_id set, event_type 'exit') but does not close
// it: such a read is often the front plate of a car stopped at the keypad on
// its way in (Gabe, 2026-11-12). Nothing looks at those reads again, so a car
// that really did turn round and leave stays open in grace, and bootDispatch
// would text a driver for an empty space at minute 10.
//
// This sweep runs before bootDispatch each tick. It closes an open,
// unregistered grace visit at its buffered exit read once that read is
// QUICK_EXIT_CONFIRM_MINUTES old and no camera at the property has read the
// visit's exact plate since (nor bumped its last_detected_at). A keypad car
// that came in is read again by the entry camera and stays open.
//
// Grace only, no parking pass, no violation, no exit hint: closing a
// registered visit early cancels its pass and writes a hold (sessions.ts
// applyExitOutcome), which could end in booting a paying guest. A grace visit
// closes plain closed_clean, no hold. The worst case is a missed boot, never
// a wrong one. Selected by visit, not by read age, so a missed tick never
// strands a read.

export const QUICK_EXIT_CONFIRM_MINUTES_DEFAULT = 10;
/** camera-snapshot's apartment parking buffer: 1.5 min. */
export const QUICK_EXIT_WINDOW_SECONDS = 90;
const QUICK_EXIT_MAX_VISITS = 500;
const QUICK_EXIT_ID_CHUNK = 100;

export type QuickExitVisit = {
  id: string; property_id: string; normalized_plate: string | null; entered_at: string; last_detected_at: string | null;
};
export type QuickExitRead = { id: string; camera_id: string | null; session_id: string | null; created_at: string; event_type?: string | null };

const ms = (iso: string | null | undefined) => (iso ? Date.parse(String(iso).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")) : NaN);

/**
 * The visit's buffered exit read: an exit-camera read attached to the visit,
 * less than 90 s after its entry. The last one when there are several (one
 * pass of the car past the camera), so the burst is not "seen again". A
 * 'paired_read' counts only PAIRED_EXIT_MIN_SECONDS (20 s) or more after
 * entry (boot_dispatch.ts countsAsExitRead; review fix 2026-11-30), so
 * bootDispatch and this sweep agree on which visits were seen leaving.
 */
export function quickExitRead(visit: QuickExitVisit, reads: QuickExitRead[], exitCameras: Set<string>): QuickExitRead | null {
  const entered = ms(visit.entered_at);
  if (!Number.isFinite(entered)) return null;
  let best: QuickExitRead | null = null;
  for (const r of reads) {
    if (r.session_id !== visit.id || !r.camera_id || !exitCameras.has(r.camera_id)) continue;
    const at = ms(r.created_at);
    if (!Number.isFinite(at) || at < entered || at - entered >= QUICK_EXIT_WINDOW_SECONDS * 1000) continue;
    if (!countsAsExitRead(r, entered, exitCameras)) continue;
    if (!best || at > ms(best.created_at)) best = r;
  }
  return best;
}

/**
 * Close at the buffered read once it is confirmMinutes old, unless the car was
 * seen after it: a read of its exact plate by any camera at the property, or a
 * last_detected_at after it.
 */
export function quickExitDecision(i: { readAt: string; lastDetectedAt: string | null; seenAfter: boolean; now: Date; confirmMinutes: number }): "close" | "wait" | "seen_again" {
  const read = ms(i.readAt);
  if (!Number.isFinite(read)) return "wait";
  const last = ms(i.lastDetectedAt);
  if (i.seenAfter || (Number.isFinite(last) && last > read)) return "seen_again";
  return i.now.getTime() - read >= i.confirmMinutes * 60_000 ? "close" : "wait";
}

export type QuickExitDeps = { db: SupabaseClient; now?: Date; confirmMinutes?: number };

/** Never throws: a failure is logged and counted, so the steps after it (bootDispatch, stand-downs, closes) still run. */
export async function sweepQuickApartmentExits(deps: QuickExitDeps): Promise<{ examined: number; closed: number; failed: number }> {
  const out = { examined: 0, closed: 0, failed: 0 };
  const now = deps.now ?? new Date();
  const confirmMinutes = Number.isFinite(deps.confirmMinutes) ? deps.confirmMinutes! : QUICK_EXIT_CONFIRM_MINUTES_DEFAULT;
  const { db } = deps;
  try {
    const v = await db.from("plate_sessions")
      .select("id,property_id,normalized_plate,entered_at,last_detected_at,properties!inner(property_type)")
      .eq("state", "grace")
      .is("exited_at", null)
      .is("visitor_pass_id", null)
      .is("violation_id", null)
      .is("exit_hinted_at", null)
      .eq("properties.property_type", "apartment")
      // Newest first: the visits bootDispatch is about to act on entered in
      // the last few minutes, and must not be crowded out by a backlog.
      .order("entered_at", { ascending: false })
      .limit(QUICK_EXIT_MAX_VISITS);
    if (v.error) throw v.error;
    const visits = (v.data ?? []) as unknown as QuickExitVisit[];
    if (visits.length === 0) return out;

    const reads: QuickExitRead[] = [];
    for (let i = 0; i < visits.length; i += QUICK_EXIT_ID_CHUNK) {
      const e = await db.from("plate_events")
        .select("id,camera_id,session_id,created_at,event_type")
        .in("event_type", ["exit", "paired_read"])
        .in("session_id", visits.slice(i, i + QUICK_EXIT_ID_CHUNK).map(s => s.id));
      if (e.error) throw e.error;
      reads.push(...((e.data ?? []) as QuickExitRead[]));
    }
    if (reads.length === 0) return out;

    const cameraIds = [...new Set(reads.map(r => r.camera_id).filter((c): c is string => !!c))];
    const exitCameras = new Set<string>();
    if (cameraIds.length > 0) {
      const c = await db.from("alpr_cameras").select("id,orientation,exit_order").in("id", cameraIds);
      if (c.error) throw c.error;
      for (const cam of (c.data ?? []) as Array<{ id: string; orientation: string | null; exit_order: number | null }>) {
        if (isExitCamera(cam)) exitCameras.add(cam.id);
      }
    }

    for (const visit of visits) {
      const read = quickExitRead(visit, reads, exitCameras);
      // No exact plate to look for = cannot tell whether it was seen again: leave it open.
      if (!read || !visit.normalized_plate) continue;
      out.examined++;
      try {
        const early = quickExitDecision({ readAt: read.created_at, lastDetectedAt: visit.last_detected_at, seenAfter: false, now, confirmMinutes });
        if (early !== "close") continue;
        const later = await db.from("plate_events")
          .select("id")
          .eq("property_id", visit.property_id)
          .eq("normalized_plate", visit.normalized_plate)
          .gt("created_at", read.created_at)
          .limit(1);
        if (later.error) throw later.error;
        const decision = quickExitDecision({ readAt: read.created_at, lastDetectedAt: visit.last_detected_at, seenAfter: (later.data ?? []).length > 0, now, confirmMinutes });
        if (decision !== "close") continue;
        const upd = await db.from("plate_sessions")
          .update({
            state: "closed_clean",
            exited_at: read.created_at,
            exit_camera_id: read.camera_id,
            exit_plate_event_id: read.id,
            updated_at: now.toISOString(),
          })
          .eq("id", visit.id)
          .eq("state", "grace")
          .is("exited_at", null)
          .is("visitor_pass_id", null)
          .is("violation_id", null)
          .select("id");
        if (upd.error) throw upd.error;
        if (!upd.data || upd.data.length === 0) continue;
        out.closed++;
        console.log(`quick_exit_closed session=${visit.id} plate=${visit.normalized_plate} entered=${visit.entered_at} exit_read=${read.id} at ${read.created_at}`);
      } catch (err) {
        out.failed++;
        console.warn(`quick exit: session ${visit.id} failed: ${String((err as { message?: string })?.message ?? err)}`);
      }
    }
  } catch (err) {
    out.failed++;
    console.error(`quick exit sweep failed: ${String((err as { message?: string })?.message ?? err)}`);
  }
  return out;
}
