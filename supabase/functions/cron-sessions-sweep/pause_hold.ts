// ── Enforcement pause: the two tow-path steps' candidate queries and checks ──
//
// overstayExpiry and dispatchPendingViolations (index.ts) take their
// candidates and per-row checks from here, so the pause filter is under test
// (index.ts creates a Supabase client at module scope and cannot be imported
// by a test). The state machine and its order stay in index.ts, unchanged.
//
// Rules (spec 2026-11-16 Part 3, plan Task 9):
//   • At a paused property the queries leave the rows out, in SQL and before
//     any limit, so they stay exactly as they were. An unknown pause state
//     leaves out every apartment for that read (excludePaused).
//   • The pending-dispatch candidates read the pause table themselves, at the
//     moment they are picked, not at the start of the tick: the tick reaches
//     this step a minute or more after it began, and a pause that starts in
//     between must stop the tow email.
//   • A row the pause held (heldThroughPause) is re-checked at the first tick
//     after the pause, because it may have waited up to 72 h: "go out at the
//     pause end if the car is still in violation then". A car now covered by
//     a live parking pass or resident plate is not towed, and a car an exit
//     already closed out is not towed. Rows the pause never held keep today's
//     rules exactly; these checks are a pause filter, not a new policy.

import type { SupabaseClient } from "@supabase/supabase-js";
import { excludePaused, heldThroughPause, readPauses, type PauseRead } from "../_shared/pause.ts";
import { beforeGoLive } from "../_shared/go_live.ts";
import { findCoveringPass } from "./boot_dispatch.ts";
import { leftSignal, type LeftSignal } from "./dispatch_guard.ts";
import { APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS_DEFAULT, overstayUnseen, propertyTypeOf, type Unseen } from "./overstay_policy.ts";

export type Cover = { kind: "pass" | "resident"; id: string };

const normPlate = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// The property's go_live_date rides along on both candidate reads. A plain
// join, so no row is dropped that was not dropped before; an inner join only
// when the pause state is unknown, where excludePaused filters on the
// property type (as it always has).
type PropertyEmbed = { property_type?: string | null; go_live_date?: string | null };
const propertyEmbed = (pauses: PauseRead) => `properties${pauses.ok ? "" : "!inner"}(property_type,go_live_date)`;
export const goLiveDateOf = (r: { properties?: PropertyEmbed | PropertyEmbed[] | null }): string | null =>
  (Array.isArray(r.properties) ? r.properties[0] : r.properties)?.go_live_date ?? null;

// ── overstayExpiry ─────────────────────────────────────────────────────────

export type OverstaySession = {
  id: string; property_id: string; plate_text: string; normalized_plate: string | null;
  entry_plate_event_id: string; visitor_pass_id: string | null; exit_hinted_at: string | null;
  /** Read for the re-entry check (staleRenewalSession) and its close; optional so older callers type-check. */
  entered_at?: string | null; last_detected_at?: string | null;
  properties?: PropertyEmbed | PropertyEmbed[] | null;
};

/** Registered, open sessions, less any at a paused property (all apartments when the pause state is unknown). */
export async function overstayCandidates(db: SupabaseClient, pauses: PauseRead): Promise<OverstaySession[]> {
  const select: string = `id, property_id, plate_text, normalized_plate, entry_plate_event_id, visitor_pass_id, exit_hinted_at, entered_at, last_detected_at, ${propertyEmbed(pauses)}`;
  const { data, error } = await excludePaused(
    db.from("plate_sessions").select(select).eq("state", "registered").is("exited_at", null),
    pauses, "properties.property_type");
  if (error) throw error;
  return (data ?? []) as unknown as OverstaySession[];
}

/**
 * A pass that ran out during a pause, on a car that renewed (or became a
 * resident plate) before the pause ended: the cover to re-point the session
 * at, instead of firing the overstay. Null for every pass the pause did not
 * hold, so overstays outside a pause fire exactly as before.
 */
export async function heldOverstayCover(db: SupabaseClient, pauses: PauseRead, s: OverstaySession, passValidUntil: string, now: Date): Promise<Cover | null> {
  if (!heldThroughPause(pauses, s.property_id, passValidUntil)) return null;
  return await findCoveringPass(db, s.property_id, s.normalized_plate || normPlate(s.plate_text), now);
}

/**
 * Apartments, any time (not only after a pause; Norman Lofts, 2026-11-30): a
 * live parking pass or approved resident plate at the property whose plate is
 * EXACTLY the session's, front or back, normalized. A guest who renews gets a
 * new pass row while the car stays parked, gate cameras never re-read a parked
 * car, and the session still points at the old pass, so without this the old
 * pass's end emails the tow company about a car that holds a valid pass.
 *
 * Exact only, never the entry's fuzzy rule: another car one confusable
 * character off must never suppress an overstay (pinned in pause_hold.test.ts).
 * The session's own pass is skipped. "unknown" when a read failed: the caller
 * holds the overstay for this tick instead of firing on a guess.
 */
export async function apartmentRenewalCover(db: SupabaseClient, s: OverstaySession, now: Date): Promise<Cover | null | "unknown"> {
  const type = (Array.isArray(s.properties) ? s.properties[0] : s.properties)?.property_type ?? null;
  if (type !== "apartment") return null;
  const plate = s.normalized_plate || normPlate(s.plate_text);
  if (!plate) return null;
  const exact = (p: unknown) => !!p && normPlate(p) === plate;
  const passes = await db.from("visitor_passes")
    .select("id,plate_text,back_plate,valid_from,valid_until,cancelled_at,status")
    .eq("property_id", s.property_id).is("cancelled_at", null).in("status", ["active", "approved"]);
  if (passes.error) { console.warn(`renewal_cover pass read failed session=${s.id}: ${passes.error.message}`); return "unknown"; }
  const pass = ((passes.data ?? []) as Array<{ id: string; plate_text?: string | null; back_plate?: string | null; valid_from?: string | null; valid_until?: string | null }>).find(p => {
    if (p.id === s.visitor_pass_id) return false;
    if (!exact(p.plate_text) && !exact(p.back_plate)) return false;
    if (p.valid_from && new Date(p.valid_from) > now) return false;
    return !!p.valid_until && new Date(p.valid_until) > now;
  });
  if (pass) return { kind: "pass", id: pass.id };
  const res = await db.from("resident_plates").select("id,plate_text,back_plate,status,active")
    .eq("property_id", s.property_id).eq("active", true);
  if (res.error) { console.warn(`renewal_cover resident read failed session=${s.id}: ${res.error.message}`); return "unknown"; }
  const resident = ((res.data ?? []) as Array<{ id: string; plate_text?: string | null; back_plate?: string | null; status?: string | null }>)
    .find(r => (r.status ?? "approved") === "approved" && (exact(r.plate_text) || exact(r.back_plate)));
  return resident ? { kind: "resident", id: resident.id } : null;
}

const isoMs = (iso: string | null | undefined) => (iso ? Date.parse(String(iso).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")) : NaN);

/**
 * Review fix (2026-11-30): before re-pointing a session at a renewal cover,
 * is the session stale because the car came back? Most exits at Norman are
 * missed, so a guest whose car left unseen on pass A (session S1), returned,
 * and registered pass B has a second open visit S2. Re-pointing S1 to B would
 * leave two open sessions on B; the camera side closes (and cancels the pass
 * on) only one, and the other would email the tow company about a car that
 * left, or both would fire for one plate.
 *
 * True when another open session at the property already holds the cover
 * pass, or has exactly this plate and a later entry. "unknown" when the read
 * failed: the caller holds the overstay this tick.
 */
export async function staleRenewalSession(db: SupabaseClient, s: OverstaySession, cover: Cover): Promise<boolean | "unknown"> {
  const plate = s.normalized_plate || normPlate(s.plate_text);
  const terms = [`normalized_plate.eq.${plate}`];
  if (cover.kind === "pass") terms.push(`visitor_pass_id.eq.${cover.id}`);
  const { data, error } = await db.from("plate_sessions")
    .select("id,visitor_pass_id,normalized_plate,entered_at")
    .eq("property_id", s.property_id)
    .is("exited_at", null)
    .neq("id", s.id)
    .or(terms.join(","))
    .limit(50);
  if (error) { console.warn(`renewal_reentry read failed session=${s.id}: ${(error as { message?: string }).message ?? String(error)}`); return "unknown"; }
  const mine = isoMs(s.entered_at);
  return ((data ?? []) as Array<{ id: string; visitor_pass_id: string | null; normalized_plate: string | null; entered_at: string | null }>).some(o => {
    if (o.id === s.id) return false;
    if (cover.kind === "pass" && o.visitor_pass_id === cover.id) return true;
    if (o.normalized_plate !== plate || !Number.isFinite(mine)) return false;
    const theirs = isoMs(o.entered_at);
    return Number.isFinite(theirs) && theirs > mine;
  });
}

/**
 * Close a stale renewal session (staleRenewalSession) at its last sighting,
 * as camera-snapshot closeLeftUnseen does: closed_clean, no exit event, no
 * pass cancellation, no hold. Guarded on state registered and still open.
 * Also closes an OCR twin (overstay_policy.ts); `why` only labels the log.
 */
export async function closeStaleRenewalSession(db: SupabaseClient, s: OverstaySession, now: Date, why = "renewal_reentry"): Promise<boolean> {
  const exitedAt = s.last_detected_at ?? s.entered_at ?? now.toISOString();
  const { data, error } = await db.from("plate_sessions")
    .update({ state: "closed_clean", exited_at: exitedAt, updated_at: now.toISOString() })
    .eq("id", s.id)
    .eq("state", "registered")
    .is("exited_at", null)
    .select("id");
  if (error) { console.warn(`${why} close failed session=${s.id}: ${error.message}`); return false; }
  return !!data && data.length > 0;
}

/**
 * What overstayExpiry does with a registered session whose pass ran out:
 *   • "cover": a pause held it and the car renewed (or is a resident plate)
 *     before the pause ended: re-point the session, no overstay. First, so a
 *     renewed car keeps its visit and a later overstay on the new pass is
 *     still caught.
 *   • "renewed" (apartments, added 2026-11-30): a live pass or resident plate
 *     with exactly the session's plate exists (apartmentRenewalCover):
 *     re-point the session, no overstay. "hold" when that lookup failed: no
 *     overstay this tick, retried next tick.
 *   • "reentered" (review fix, 2026-11-30): a renewal cover exists, but the
 *     car came back as another open visit (staleRenewalSession). This visit
 *     is stale: close it at its last sighting, no overstay, no re-point.
 *   • "before_go_live": the pass ran out before the property's go-live:
 *     write the overstay already closed, never sent. Keyed on the pass's end,
 *     not on today, so a pause that held it past go-live midnight cannot turn
 *     it into a tow email.
 *   • "fire": as before.
 */
export type OverstayAction = { kind: "cover"; cover: Cover } | { kind: "renewed"; cover: Cover } | { kind: "reentered"; cover: Cover } | { kind: "hold"; reason: string } | { kind: "before_go_live"; goLiveDate: string } | { kind: "fire" };

export async function overstayAction(db: SupabaseClient, pauses: PauseRead, s: OverstaySession, passValidUntil: string, now: Date): Promise<OverstayAction> {
  const cover = await heldOverstayCover(db, pauses, s, passValidUntil, now);
  if (cover) return { kind: "cover", cover };
  const renewal = await apartmentRenewalCover(db, s, now);
  if (renewal === "unknown") return { kind: "hold", reason: "renewal_lookup_failed" };
  if (renewal) {
    const stale = await staleRenewalSession(db, s, renewal);
    if (stale === "unknown") return { kind: "hold", reason: "renewal_lookup_failed" };
    return stale ? { kind: "reentered", cover: renewal } : { kind: "renewed", cover: renewal };
  }
  const goLiveDate = goLiveDateOf(s);
  if (goLiveDate !== null && beforeGoLive(goLiveDate, passValidUntil)) return { kind: "before_go_live", goLiveDate };
  return { kind: "fire" };
}

/**
 * Truck-plaza pass overstay (sweepUnexitedPassesForOverstay): how to record a
 * pass that ran out with no exit read. Before go-live (keyed on the pass's
 * end, as overstayExpiry is) beats stale: both are recorded closed, never sent.
 */
export function passOverstayKind(goLiveDate: string | null, validUntil: string, staleCutoffIso: string): "before_go_live" | "stale" | "pending" {
  if (goLiveDate !== null && beforeGoLive(goLiveDate, validUntil)) return "before_go_live";
  return String(validUntil) < staleCutoffIso ? "stale" : "pending";
}

/**
 * Point a session at its cover: a pass keeps it (or puts it back) in
 * `registered`; a resident plate makes it `resident`. Conditional on the
 * state it was read in, so a concurrent step that moved it wins.
 */
export async function repointSession(db: SupabaseClient, sessionId: string, fromState: "registered" | "expired", cover: Cover, now: Date): Promise<boolean> {
  const nowIso = now.toISOString();
  const { data, error } = await db.from("plate_sessions")
    .update(cover.kind === "pass"
      ? { state: "registered", visitor_pass_id: cover.id, updated_at: nowIso }
      : { state: "resident", resident_plate_id: cover.id, updated_at: nowIso })
    .eq("id", sessionId)
    .eq("state", fromState)
    .select("id");
  if (error) { console.warn(`pause_repoint failed session=${sessionId}: ${error.message}`); return false; }
  return !!data && data.length > 0;
}

// ── dispatchPendingViolations ──────────────────────────────────────────────

export type PendingViolation = {
  id: string; session_id: string | null; property_id: string; violation_type: string; created_at: string;
  dispatch_attempts: number | null; left_before_tow_at: string | null;
  properties?: PropertyEmbed | PropertyEmbed[] | null;
};

/**
 * Un-dispatched violations past the hold, less any at a property paused
 * right now. Reads the pause table itself, at `now`; returns that read too,
 * so the per-row checks and the heartbeat use the same one.
 */
export async function pendingDispatchCandidates(db: SupabaseClient, o: {
  now: Date; cutoffIso: string; maxAttempts: number; limit: number; recentHours: number;
}): Promise<{ rows: PendingViolation[]; pauses: PauseRead }> {
  const pauses = await readPauses(db, o.now, { recentHours: o.recentHours });
  if (!pauses.ok) console.error(`pause_lookup_failed (dispatch) err=${pauses.error} holding apartment tow emails this tick`);
  const select: string = `id, session_id, property_id, violation_type, created_at, dispatch_attempts, left_before_tow_at, ${propertyEmbed(pauses)}`;
  const { data, error } = await excludePaused(
    db.from("alpr_violations")
      .select(select)
      .is("dispatched_at", null)
      .neq("status", "dispatch_failed")
      .neq("status", "dismissed")
      .lt("dispatch_attempts", o.maxAttempts)
      .lt("created_at", o.cutoffIso),
    pauses, "properties.property_type")
    .limit(o.limit);
  if (error) throw error;
  return { rows: (data ?? []) as unknown as PendingViolation[], pauses };
}

export type PendingDecision =
  | { kind: "skip"; reason: string }
  | { kind: "left"; left: LeftSignal }
  | { kind: "covered"; cover: Cover; sessionId: string }
  | { kind: "before_go_live"; goLiveDate: string }
  | { kind: "unseen"; unseen: Unseen }
  | { kind: "send" };

/**
 * What to do with one pending violation. "Already left" signals, as before:
 * the session's exit hint, and the linked truck-plaza pass's exit. For a row
 * the pause held (created before the pause ended), also: the session closed
 * by an exit, the violation stamped left_before_tow_at by an apartment exit,
 * and a live parking pass or resident plate that now covers the car.
 *
 * Last, in place of "send": a violation created before its property's
 * go-live date never goes to the tow company (dismissBeforeGoLive closes it,
 * no email). It is closed rather than left pending so it cannot go out after
 * go-live, and so it does not keep a place in the 50-row queue. It comes
 * after the left / covered checks, which send nothing either: a covered car's
 * session must still be re-pointed at its new pass.
 *
 * Then (review fix 2026-11-30): at an apartment, a car no camera has seen for
 * more than maxUnseenHours (the session's coalesce(last_detected_at,
 * entered_at), as overstayExpiry checks it) is not emailed either
 * (dismissUnseenAtSend closes it on auto_missed_stale). overstayExpiry checks
 * this when it writes the overstay, but a row can wait much longer before it
 * is sent: up to 72 h behind an enforcement pause, or across failed dispatch
 * attempts. Every row, held or not, is checked at send time.
 */
export async function pendingDecision(db: SupabaseClient, v: PendingViolation, pauses: PauseRead, now: Date, o: { maxUnseenHours?: number } = {}): Promise<PendingDecision> {
  const held = !!heldThroughPause(pauses, v.property_id, v.created_at);
  let sess: { exit_hinted_at: string | null; exited_at: string | null; normalized_plate: string | null; plate_text: string | null; state: string | null; last_detected_at?: string | null; entered_at?: string | null } | null = null;
  if (v.session_id) {
    const { data, error } = await db.from("plate_sessions")
      .select("exit_hinted_at, exited_at, normalized_plate, plate_text, state, last_detected_at, entered_at")
      .eq("id", v.session_id)
      .maybeSingle();
    if (error) { console.warn("dispatchPending session fetch failed:", error.message); return { kind: "skip", reason: "session_fetch_failed" }; }
    sess = data ?? null;
  }
  const sessionExitHinted = sess?.exit_hinted_at ?? null;
  let passExitedAt: string | null = null;
  if (!sessionExitHinted) {
    const { data: linkedPass } = await db.from("visitor_passes")
      .select("exited_at")
      .eq("overstay_violation_id", v.id)
      .maybeSingle();
    passExitedAt = (linkedPass as { exited_at?: string | null } | null)?.exited_at ?? null;
  }
  const left = leftSignal({
    sessionExitHintedAt: sessionExitHinted,
    passExitedAt,
    sessionExitedAt: held ? sess?.exited_at ?? null : null,
    violationLeftAt: held ? v.left_before_tow_at ?? null : null,
  });
  if (left) return { kind: "left", left };
  if (held && v.session_id && sess && sess.state === "expired") {
    const cover = await findCoveringPass(db, v.property_id, sess.normalized_plate || normPlate(sess.plate_text), now);
    if (cover) return { kind: "covered", cover, sessionId: v.session_id };
  }
  const goLiveDate = goLiveDateOf(v);
  if (goLiveDate !== null && beforeGoLive(goLiveDate, v.created_at)) return { kind: "before_go_live", goLiveDate };
  if (sess) {
    const unseen = overstayUnseen({
      propertyType: propertyTypeOf(v), lastDetectedAt: sess.last_detected_at ?? null, enteredAt: sess.entered_at ?? null,
      now, maxUnseenHours: o.maxUnseenHours ?? APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS_DEFAULT,
    });
    if (unseen) return { kind: "unseen", unseen };
  }
  return { kind: "send" };
}

/**
 * A held violation whose car is now covered: the violation is closed with no
 * tow and nothing sent (it was never dispatched, so there is nothing to stand
 * down), and only then does the session go back to registered / resident.
 *
 * The order matters. The "covered" decision reads the session in `expired`;
 * a session re-pointed first, under a violation whose dismiss then failed,
 * would read `registered` on the next tick, the decision would be "send", and
 * the tow email would go out for a car with a parking pass. So a failed
 * dismiss leaves everything as it was ("failed", counted into the heartbeat)
 * and the next tick decides "covered" again. "not_pending": the row was
 * dispatched by someone else in between; it is left alone, and so is the
 * session.
 */
export type CloseResult = "closed" | "not_pending" | "failed";

export async function closeCoveredViolation(db: SupabaseClient, v: PendingViolation, d: { cover: Cover; sessionId: string }, now: Date): Promise<CloseResult> {
  const nowIso = now.toISOString();
  const upd = await db.from("alpr_violations")
    .update({
      status: "dismissed",
      action_taken: "no_tow",
      action_channel: "auto_registered",
      action_at: nowIso,
      resolved_at: nowIso,
      sms_sent_at: nowIso, // legacy sentinel, as the auto-no-tow path sets it
      left_before_tow_email_sent_at: nowIso, // pre-claims the stand-down slot: nothing to stand down
      notes: `Held by an enforcement pause; covered by a ${d.cover.kind === "pass" ? "parking pass" : "resident plate"} when it ended. cron-sessions-sweep.`,
    })
    .eq("id", v.id)
    .is("dispatched_at", null)
    .select("id");
  if (upd.error) { console.error(`covered_close_failed violation=${v.id}: ${upd.error.message} (left as is; retried next tick)`); return "failed"; }
  if (!upd.data || upd.data.length === 0) return "not_pending";
  // The violation is closed, so no tow can follow whatever happens here. A
  // failed re-point leaves the session expired under a dismissed violation,
  // which closeExpired closes like any other.
  await repointSession(db, d.sessionId, "expired", d.cover, now);
  console.log(`auto_registered violation=${v.id} session=${d.sessionId} cover=${d.cover.kind} id=${d.cover.id}`);
  return "closed";
}

/**
 * The fields that close a violation from before go-live: dismissed, no tow,
 * nothing sent (so nothing to stand down). Shared by the dispatch queue and
 * by overstayExpiry, which writes an overstay from before go-live already
 * closed. The violation's own notes are kept.
 */
export function beforeGoLiveFields(now: Date): Record<string, string> {
  const nowIso = now.toISOString();
  return {
    status: "dismissed",
    action_taken: "no_tow",
    action_channel: "auto_before_go_live",
    action_at: nowIso,
    resolved_at: nowIso,
    sms_sent_at: nowIso, // legacy sentinel, as the auto-no-tow path sets it
    left_before_tow_email_sent_at: nowIso, // pre-claims the stand-down slot: nothing to stand down
  };
}

/**
 * Close a pending violation from before its property's go-live: no tow email,
 * ever. Conditional on dispatched_at still null, so a row someone else sent in
 * between is left alone. "failed" leaves it pending; the next tick decides
 * "before_go_live" again (the decision needs no other read).
 */
export async function dismissBeforeGoLive(db: SupabaseClient, v: PendingViolation, goLiveDate: string, now: Date): Promise<CloseResult> {
  const upd = await db.from("alpr_violations")
    .update(beforeGoLiveFields(now))
    .eq("id", v.id)
    .is("dispatched_at", null)
    .select("id");
  if (upd.error) { console.error(`before_go_live_close_failed violation=${v.id}: ${upd.error.message} (left as is; retried next tick)`); return "failed"; }
  if (!upd.data || upd.data.length === 0) return "not_pending";
  console.log(`auto_before_go_live violation=${v.id} property=${v.property_id} go_live_date=${goLiveDate} created_at=${v.created_at}`);
  return "closed";
}

/** Heartbeat error for overstays held because the renewal lookup failed this tick: null when none were. */
export function renewalHoldHealth(held: number): string | null {
  return held > 0 ? `renewal_lookup_failed n=${held}: apartment overstays held (no tow email) because the parking-pass lookup failed; retrying next tick` : null;
}

/** Heartbeat error for the covered-car closes this tick: null when none failed. */
export function coverCloseHealth(failed: number): string | null {
  return failed > 0 ? `covered_close_failed: ${failed} held violations with a parking pass could not be closed; retrying next tick` : null;
}
