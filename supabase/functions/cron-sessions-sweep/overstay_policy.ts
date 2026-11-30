// ── Apartment overstays nobody has seen for hours (owner decision 2026-11-30) ──
//
// Gabe, 2026-11-30: "yes stop this to nstyle". At apartments the gate cameras
// never re-read a parked car and the exit camera misses most exits, so a
// guest's parking pass running out with no exit read usually means a car that
// left unseen. Three overstay emails on 11-27/11-28 sent N Style for cars that
// had already gone.
//
// So, at an apartment, an overstay whose car no camera has seen for more than
// APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS (default 6; coalesce(last_detected_at,
// entered_at)) is still recorded, linked to its visit the same way, but born
// closed: status 'dismissed', action_taken 'no_tow', action_channel
// 'auto_missed_stale' (the channel the truck-plaza pass sweep already uses for
// a stale overstay). The dispatch queue skips dismissed rows, so no tow email
// goes out; closeExpired closes the visit and writes no 24 h hold, so the
// guest can register again. A car seen inside the window keeps today's
// behaviour (pending + email). Truck plazas are unchanged.
//
// Also here (same incident): OCR twins. One car read twice at the gate
// (MFY7201 / MFY201) can hold two open visits on one parking pass; each fired
// its own overstay, two emails 1 s apart. An overstay is not written for a
// visit when another visit on the same parking pass already carries an
// overstay for this pass's end.
//
// createViolationAndDispatch and closeExpired (index.ts) do their DB work
// here (recordOverstayViolation, closeExpiredSessions), moved unchanged apart
// from the additions above, so it is under test: index.ts creates a Supabase
// client at module scope and cannot be imported by a test.

import type { SupabaseClient } from "@supabase/supabase-js";
import { BOOT_CHANNEL } from "./boot_dispatch.ts";
import { beforeGoLiveFields, type OverstaySession } from "./pause_hold.ts";

export const STALE_CHANNEL = "auto_missed_stale";
export const APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS_DEFAULT = 6;

/** APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS: a positive number of hours; unset or junk falls back to 6. */
export function apartmentOverstayMaxUnseenHours(raw: string | undefined | null): number {
  if (raw == null || String(raw).trim() === "") return APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS_DEFAULT;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS_DEFAULT;
}

const isoMs = (iso: string | null | undefined) => (iso ? Date.parse(String(iso).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00")) : NaN);

export type Unseen = { lastSeen: string; hours: number };

/**
 * Pure. An apartment visit whose last sighting (last_detected_at, else
 * entered_at) is more than maxUnseenHours before now: the overstay is written
 * dismissed / auto_missed_stale and never emailed. Null (today's behaviour:
 * pending + email) for every other property type, a visit seen inside the
 * window, or a sighting that cannot be read.
 */
export function overstayUnseen(i: {
  propertyType: string | null | undefined;
  lastDetectedAt: string | null | undefined;
  enteredAt: string | null | undefined;
  now: Date;
  maxUnseenHours: number;
}): Unseen | null {
  if (i.propertyType !== "apartment") return null;
  const lastSeen = i.lastDetectedAt ?? i.enteredAt ?? null;
  const seenMs = isoMs(lastSeen);
  if (lastSeen === null || !Number.isFinite(seenMs)) return null;
  const hours = (i.now.getTime() - seenMs) / 3_600_000;
  return hours > i.maxUnseenHours ? { lastSeen, hours } : null;
}

export const propertyTypeOf = (s: { properties?: OverstaySession["properties"] }): string | null =>
  (Array.isArray(s.properties) ? s.properties[0] : s.properties)?.property_type ?? null;

/**
 * The fields of an overstay born closed because no camera has seen the car
 * for hours: as beforeGoLiveFields (nothing sent, so the stand-down slot is
 * pre-claimed), on the auto_missed_stale channel.
 */
export function staleOverstayFields(now: Date, unseen: Unseen, maxUnseenHours: number): Record<string, string> {
  const nowIso = now.toISOString();
  return {
    status: "dismissed",
    action_taken: "no_tow",
    action_channel: STALE_CHANNEL,
    action_at: nowIso,
    resolved_at: nowIso,
    sms_sent_at: nowIso, // legacy sentinel, as the auto-no-tow path sets it
    left_before_tow_email_sent_at: nowIso, // pre-claims the stand-down slot: nothing to stand down
    notes: `Parking pass ran out, but no camera had seen the car for ${Math.floor(unseen.hours)} h (last seen ${unseen.lastSeen}; limit ${maxUnseenHours} h). Gate cameras do not re-read a parked car and most exits are missed, so it has probably left. Recorded only; not sent to the tow company. cron-sessions-sweep.`,
  };
}

/**
 * OCR twins: another visit on the same parking pass that already carries an
 * overstay for this pass's end (a violation created at or after valid_until).
 * Its violation id, or null. Closed visits count too: once the first twin's
 * violation is resolved and its visit closed, the second must still not fire.
 * A violation from before valid_until (a pass extended in place, or a visit
 * re-pointed at this pass with an older violation) is not this overstay.
 * "unknown" when a read failed: the caller holds the overstay this tick.
 */
export async function ocrTwinViolation(db: SupabaseClient, s: OverstaySession, passValidUntil: string): Promise<string | null | "unknown"> {
  if (!s.visitor_pass_id) return null;
  const sess = await db.from("plate_sessions")
    .select("id, violation_id")
    .eq("visitor_pass_id", s.visitor_pass_id)
    .neq("id", s.id)
    .not("violation_id", "is", null)
    .limit(20);
  if (sess.error) { console.warn(`ocr_twin session read failed session=${s.id}: ${sess.error.message}`); return "unknown"; }
  const ids = ((sess.data ?? []) as Array<{ id: string; violation_id: string | null }>).map(r => r.violation_id).filter((v): v is string => !!v);
  if (ids.length === 0) return null;
  const vio = await db.from("alpr_violations").select("id, created_at").in("id", ids);
  if (vio.error) { console.warn(`ocr_twin violation read failed session=${s.id}: ${vio.error.message}`); return "unknown"; }
  const endMs = isoMs(passValidUntil);
  const twin = ((vio.data ?? []) as Array<{ id: string; created_at: string | null }>).find(v => {
    const at = isoMs(v.created_at);
    return !Number.isFinite(endMs) || (Number.isFinite(at) && at >= endMs);
  });
  return twin ? twin.id : null;
}

/**
 * createViolationAndDispatch's DB work (index.ts), unchanged but for the
 * staleUnseen option. Claims the visit (registered/grace → expired), writes
 * the violation and links it to the visit (violation_id) so closeExpired
 * closes it. True when this call claimed the visit.
 */
export async function recordOverstayViolation(db: SupabaseClient, a: {
  propertyId: string;
  plateText: string;
  entryPlateEventId: string;
  sessionId: string;
  expectedState: "grace" | "registered";
  violationType: string;
  beforeGoLive?: string;
  staleUnseen?: { unseen: Unseen; maxUnseenHours: number };
}): Promise<boolean> {
  // Guard against a concurrent cron tick having already transitioned this
  // session. Try to claim the transition first via a conditional UPDATE;
  // only if the claim succeeds do we insert the violation + dispatch email.
  // This prevents the race where graceExpiry/overstayExpiry both pick up
  // the same session during a slow SendGrid roundtrip (2-5s) and produce
  // duplicate violations + duplicate partner emails.
  const claim = await db
    .from("plate_sessions")
    .update({ state: "expired", updated_at: new Date().toISOString() })
    .eq("id", a.sessionId)
    .eq("state", a.expectedState)
    .is("exited_at", null)
    .select("id");
  if (claim.error) throw claim.error;
  if (!claim.data || claim.data.length === 0) {
    console.log(`createViolationAndDispatch: session ${a.sessionId} no longer in state=${a.expectedState}, skipping (another cron tick won the race)`);
    return false;
  }

  const vIns = await db
    .from("alpr_violations")
    .insert({
      property_id: a.propertyId,
      plate_event_id: a.entryPlateEventId,
      plate_text: a.plateText,
      status: "pending",
      // Thread the real type (audit L1). The sole live caller is overstayExpiry
      // (a registered pass that expired), so hardcoding 'alpr_unmatched' made
      // the dispatch email render "Unregistered vehicle / no pass on file" while
      // the body showed the actual expired pass — self-contradictory. The
      // grace-expiry path no longer fires violations (it discards), so there is
      // no genuine unregistered caller here today.
      violation_type: a.violationType,
      session_id: a.sessionId,
      // From before the property's go-live: written already closed, so the
      // dispatch queue never sees it; closeExpired then closes the session.
      ...(a.beforeGoLive ? {
        ...beforeGoLiveFields(new Date()),
        notes: `Parking pass ran out before the property's go-live date (${a.beforeGoLive}). Recorded only; not sent to the tow company. cron-sessions-sweep.`,
      } : {}),
      // Apartment car no camera has seen for hours (added 2026-11-30): written
      // already closed on auto_missed_stale, never emailed; closeExpired
      // closes the session with no 24 h hold.
      ...(!a.beforeGoLive && a.staleUnseen ? staleOverstayFields(new Date(), a.staleUnseen.unseen, a.staleUnseen.maxUnseenHours) : {}),
    })
    .select("id")
    .single();
  if (vIns.error) throw vIns.error;
  const violationId = vIns.data.id;

  const sUpd = await db
    .from("plate_sessions")
    .update({ violation_id: violationId, updated_at: new Date().toISOString() })
    .eq("id", a.sessionId);
  if (sUpd.error) throw sUpd.error;

  // Do NOT dispatch the email here — dispatchPendingViolations runs every
  // minute and will dispatch this violation after DISPATCH_HOLD_MINUTES,
  // giving the depth-pair / silence-gap a chance to set exit_hinted_at if
  // the truck is in the middle of pulling out. If that happens, the
  // dispatch is auto-cancelled with left_before_tow_at instead.
  return true;
}

/**
 * closeExpired writes no 24 h hold after these: a boot dispatch (a visitor
 * who left before the driver arrived must be able to register that evening,
 * review 2026-11-11), and an overstay recorded because no camera had seen the
 * car for hours (it probably left; the guest must be able to register again).
 */
export function skipsCooldownHold(actionChannel: string | null | undefined): boolean {
  return actionChannel === BOOT_CHANNEL || actionChannel === STALE_CHANNEL;
}

/** closeExpired's work (index.ts), unchanged but for skipsCooldownHold. */
export async function closeExpiredSessions(db: SupabaseClient, o: { cooldownHours: number }): Promise<number> {
  const { data: sessions, error } = await db
    .from("plate_sessions")
    .select("id, property_id, normalized_plate, last_detected_at, violation_id")
    .eq("state", "expired")
    .is("exited_at", null);
  if (error) throw error;
  if (!sessions || sessions.length === 0) return 0;

  let closed = 0;
  for (const s of sessions as Array<{ id: string; property_id: string; normalized_plate: string; last_detected_at: string | null; violation_id: string | null }>) {
    let towConfirmed = false;
    // A boot dispatch that ended (booted, stood down, or stale), or an overstay
    // recorded on auto_missed_stale, gets no 24 h hold (skipsCooldownHold).
    let noHold = false;
    if (s.violation_id) {
      const { data: v, error: vErr } = await db
        .from("alpr_violations")
        .select("status, tow_confirmed_at, action_channel")
        .eq("id", s.violation_id)
        .maybeSingle();
      // maybeSingle (not single): a deleted violation returns null, not a throw,
      // so the orphan-close branch below actually runs (with single() it threw
      // and aborted the tick, making that branch dead code).
      if (vErr) throw vErr;
      if (!v) {
        // Violation row referenced by this session has been deleted from
        // the dashboard. Fall through to close the session as orphan
        // (treat same as no violation_id).
      } else {
        const resolved = v.tow_confirmed_at != null ||
          (v.status && ["resolved", "dismissed", "no_tow"].includes(v.status));
        if (!resolved) continue;
        towConfirmed = v.tow_confirmed_at != null;
        noHold = skipsCooldownHold(v.action_channel);
      }
    }
    // If we get here the session is either:
    //   (a) violation resolved (action_taken set or tow confirmed), or
    //   (b) violation_id IS NULL (operator deleted the violation from
    //       the dashboard, ON DELETE SET NULL nulled the back-ref), or
    //   (c) violation row vanished mid-flight.
    // All three should close the session — leaving expired+exited_at=null
    // forever just clutters the state machine.

    // Same null-fallback as closeRegistered. last_detected_at can be null
    // on older sessions (pre-migration-018 inserts) — if we pass null into
    // new Date() we get epoch (1970), which creates an already-expired
    // 24h hold that doesn't actually block anything.
    const exitedAt = s.last_detected_at ?? new Date().toISOString();
    const sUpd = await db.from("plate_sessions")
      .update({
        state: towConfirmed ? "closed_post_violation" : "closed_clean",
        exited_at: exitedAt,
        updated_at: new Date().toISOString(),
      })
      .eq("id", s.id)
      .eq("state", "expired");
    if (sUpd.error) throw sUpd.error;

    if (noHold) { closed++; continue; }
    const holdUntil = new Date(new Date(exitedAt).getTime() + o.cooldownHours * 60 * 60 * 1000);
    const hIns = await db.from("plate_holds").insert({
      property_id: s.property_id,
      normalized_plate: s.normalized_plate,
      source_session_id: s.id,
      held_at: new Date().toISOString(),
      hold_until: holdUntil.toISOString(),
      reason: "post_visit_cooldown",
    });
    // Throw, don't warn — a silent insert failure means the session was
    // closed with NO cooldown enforcement, which is worse than failing loud.
    if (hIns.error) throw hIns.error;

    closed++;
  }
  return closed;
}
