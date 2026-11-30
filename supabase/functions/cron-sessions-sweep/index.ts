// Every minute (scheduled via pg_cron -> net.http_post), this function
// walks the plate_sessions state machine forward. Execution order matters:
//
//   1. registrationTransition — grace sessions that got a matching pass
//      become 'registered' first (so they don't get picked up by grace
//      expiry in the same run).
//   2. graceExpiry — grace sessions older than 15 min with no pass →
//      'expired' + violation + email.
//   3. overstayExpiry — registered sessions whose pass expired more than
//      OVERSTAY_GRACE_MINUTES ago → 'expired' + violation + email.
//   4. closeRegistered — registered sessions with exit_hinted_at set
//      (EXIT_HINT_BUFFER_MINUTES buffer) → close + 24h cooldown hold.
//      Silence-based slow-path removed 2026-05-12 — sessions only close
//      via camera-detected exit.
//   5. closeExpired — expired sessions whose violation is resolved or tow
//      confirmed → close + 24h cooldown hold.
//
// This function is idempotent: running it twice in the same second is
// harmless because each transition's SELECT filters by current state.
//
// Enforcement pause (spec 2026-11-16 Part 3): the pause table is read at the
// start of the tick, and again by dispatchPendingViolations when it picks its
// rows (a minute or more later; a pause that starts in between must stop the
// tow email). It is a filter on three enforcement steps only:
// bootDispatch, overstayExpiry and dispatchPendingViolations leave a paused
// property's rows exactly as they are, and the first tick after the pause
// ends handles them under the normal rules (enforce right away, nothing sent
// twice); rows a pause held are re-checked then (pause_hold.ts). graceExpiry
// keeps a paused apartment's grace visits where bootDispatch can act on them.
// Stand-downs, registrations, closes and the exit sweep run unchanged: they
// tell drivers NOT to act. The order is unchanged.
// If the pause read fails, see the comment at readPauses below.
//
// Go-live: nothing from before a property's go_live_date reaches its tow
// company. dispatchPendingViolations closes such a violation with no email
// (action_channel auto_before_go_live), and overstayExpiry writes an overstay
// whose pass ran out before go-live already closed. A property with no
// go_live_date is not gated here (_shared/go_live.ts says why).
//
// Unseen apartment overstays (owner decision 2026-11-30, overstay_policy.ts):
// at an apartment, overstayExpiry writes an overstay whose car no camera has
// seen for APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS already closed
// (auto_missed_stale), so nothing reaches the tow company, and closeExpired
// writes no 24 h hold after it. dispatchPendingViolations checks the same rule
// again when it picks a row (a pause or failed sends can hold it for hours).
// OCR twins (two open visits on one parking pass): only the visit seen most
// recently gets the overstay; the others are closed at their last sighting.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";
import { findStaleGroups, flushGroup } from "../camera-snapshot/weak_plate_reads.ts";
import { handleSystemPaused, heartbeat, redactError } from "./heartbeat.ts";
import { APARTMENT_GRACE_STALE_HOURS_DEFAULT, closeStaleApartmentResidents, graceDecision, holdGraceForPause, residentStaleHours } from "./grace_policy.ts";
import { BOOT_CHANNEL, BOOT_MAX_AGE_MINUTES_DEFAULT, BOOT_MAX_LATE_MINUTES_DEFAULT, GRACE_DISPATCH_MINUTES_DEFAULT, BOOT_STALE_HOURS_DEFAULT, bootDispatch, bootRegistrations, bootStandDowns, exitCameraProperties, parsePhoneList, parsePropertyIdList, type BootDeps } from "./boot_dispatch.ts";
import { EXIT_SWEEP_LOOKBACK_MINUTES_DEFAULT, EXIT_SWEEP_MIN_SCORE_DEFAULT, QUICK_EXIT_CONFIRM_MINUTES_DEFAULT, sweepQuickApartmentExits, sweepStrayApartmentExits } from "./exit_sweep.ts";
import { beforeGoLiveFields, closeCoveredViolation, closeStaleRenewalSession, coverCloseHealth, dismissBeforeGoLive, goLiveDateOf, overstayAction, overstayCandidates, passOverstayKind, pendingDecision, pendingDispatchCandidates, renewalHoldHealth, repointSession } from "./pause_hold.ts";
import { pauseHealth, readPauses, type PauseRead } from "../_shared/pause.ts";
import { apartmentOverstayMaxUnseenHours, closeExpiredSessions, dismissUnseenAtSend, fresherOpenTwin, ocrTwinViolation, overstayUnseen, propertyTypeOf, readOcrTwins, recordOverstayViolation } from "./overstay_policy.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// Tuning knobs (env-overridable).
const OVERSTAY_GRACE_MINUTES = Number(Deno.env.get("OVERSTAY_GRACE_MINUTES") ?? "5");
const EXIT_HINT_BUFFER_MINUTES = Number(Deno.env.get("EXIT_HINT_BUFFER_MINUTES") ?? "5");
const COOLDOWN_HOURS = Number(Deno.env.get("COOLDOWN_HOURS") ?? "24");
// Grace window — how long an unregistered plate has after entry to scan
// the QR and register. After this window with no match, the session is
// thrown away (closed_clean, no violation). The registered-only model
// means we never fire violations on unregistered plates — they're noise
// we discard.
const GRACE_EXPIRY_MINUTES = Number(Deno.env.get("GRACE_EXPIRY_MINUTES") ?? "15");
// Apartments only: an unregistered visit stays on the office's screen until
// the exit camera reads it leaving; this is the "nobody has seen it" cap.
const APARTMENT_GRACE_STALE_HOURS = Number(Deno.env.get("APARTMENT_GRACE_STALE_HOURS") ?? String(APARTMENT_GRACE_STALE_HOURS_DEFAULT));
// Apartments only: a resident visit nobody has seen for this long is closed at
// its last sighting (grace_policy.ts). Only the office screen reads it. OFF
// unless set (review fix 2026-11-30, grace_policy.ts residentStaleHours);
// APARTMENT_RESIDENT_STALE_HOURS_DEFAULT (48) is the suggested value.
const APARTMENT_RESIDENT_STALE_HOURS = residentStaleHours(Deno.env.get("APARTMENT_RESIDENT_STALE_HOURS"));
// Boot dispatch to LotLogic drivers at apartments (boot_dispatch.ts). Off
// until BOOT_DRIVER_PHONES names at least one number.
const BOOT_DRIVER_PHONES = parsePhoneList(Deno.env.get("BOOT_DRIVER_PHONES"));
// Per-property opt-in (comma-separated property ids). Unset or empty = no
// property dispatches, even with BOOT_DRIVER_PHONES set (boot_dispatch.ts).
const BOOT_PROPERTY_IDS = parsePropertyIdList(Deno.env.get("BOOT_PROPERTY_IDS"));
const GRACE_DISPATCH_MINUTES = Number(Deno.env.get("GRACE_DISPATCH_MINUTES") ?? String(GRACE_DISPATCH_MINUTES_DEFAULT));
const BOOT_STALE_HOURS = Number(Deno.env.get("BOOT_STALE_HOURS") ?? String(BOOT_STALE_HOURS_DEFAULT));
// A boot dispatch more than this many minutes past due is never sent (boot_dispatch.ts).
const BOOT_MAX_LATE_MINUTES = Number(Deno.env.get("BOOT_MAX_LATE_MINUTES") ?? String(BOOT_MAX_LATE_MINUTES_DEFAULT));
// A car that entered more than this many minutes ago is never dispatched,
// unless an enforcement pause held it (boot_dispatch.ts).
const BOOT_MAX_AGE_MINUTES = Number(Deno.env.get("BOOT_MAX_AGE_MINUTES") ?? String(BOOT_MAX_AGE_MINUTES_DEFAULT));
// Apartments: exit-camera reads that closed no visit get a second look
// against every open visit at the property (exit_sweep.ts).
const EXIT_SWEEP_LOOKBACK_MINUTES = Number(Deno.env.get("EXIT_SWEEP_LOOKBACK_MINUTES") ?? String(EXIT_SWEEP_LOOKBACK_MINUTES_DEFAULT));
const EXIT_SWEEP_MIN_SCORE = Number(Deno.env.get("EXIT_SWEEP_MIN_SCORE") ?? String(EXIT_SWEEP_MIN_SCORE_DEFAULT));
// Apartments: an unregistered visit whose exit read fell inside camera-snapshot's
// 90 s parking buffer closes at that read once it is this many minutes old and
// the plate has not been read since (exit_sweep.ts sweepQuickApartmentExits).
const QUICK_EXIT_CONFIRM_MINUTES = Number(Deno.env.get("QUICK_EXIT_CONFIRM_MINUTES") ?? String(QUICK_EXIT_CONFIRM_MINUTES_DEFAULT));
// Apartments: an overstay whose car no camera has seen for more than this many
// hours is recorded dismissed (auto_missed_stale) and never emailed to the tow
// company (owner decision 2026-11-30, overstay_policy.ts). Junk or unset = 6.
const APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS = apartmentOverstayMaxUnseenHours(Deno.env.get("APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS"));
const bootDeps = (): BootDeps => {
  const accountSid = Deno.env.get("TWILIO_ACCOUNT_SID") ?? "";
  const authToken = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";
  const from = Deno.env.get("TWILIO_FROM_NUMBER") ?? "";
  return {
    db, phones: BOOT_DRIVER_PHONES, dispatchMinutes: GRACE_DISPATCH_MINUTES, staleHours: BOOT_STALE_HOURS, maxLateMinutes: BOOT_MAX_LATE_MINUTES,
    propertyIds: BOOT_PROPERTY_IDS, maxAgeMinutes: BOOT_MAX_AGE_MINUTES,
    twilio: accountSid && authToken && from ? { accountSid, authToken, from } : null,
  };
};

// PRESENCE_EVIDENCE_MINUTES + MIN_DWELL_SECONDS removed 2026-04-29 in
// PR #161 — gate-only properties (Charlotte) can never satisfy the
// 2-cameras-or-5-min-span rule because cameras don't see parked trucks.
// graceExpiry now relies on exit_hinted_at as the only "they left"
// signal; the rest is "any read + 30 min grace = violation".

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// Global kill switch. Mirrors camera-snapshot's SYSTEM_PAUSED. When true,
// the sweep no-ops so we don't accidentally close sessions or fire
// violations while the camera ingest is paused.
const SYSTEM_PAUSED = (Deno.env.get("SYSTEM_PAUSED") ?? "false").toLowerCase() === "true";

// Wave 2.7 dead-man (heartbeat / redactError / handleSystemPaused): see
// ./heartbeat.ts — pulled out to its own module (M-5) so heartbeat.test.ts
// can import them without this file's module-scope createClient() call
// needing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY to be set.

Deno.serve(async (_req: Request) => {
  const started = Date.now();
  if (SYSTEM_PAUSED) return await handleSystemPaused(db);
  try {
    // One pause read for the whole tick, at one instant. A failed read is
    // never "not paused" (that would tow at a property the manager paused,
    // which cannot be undone) and never aborts the tick (stand-downs and
    // closes must still run). It holds apartment enforcement for this one
    // tick: nothing is dropped, the held rows go out on the next tick, truck
    // plazas (where no pause can exist) keep going, and the heartbeat records
    // the failure so a lasting one is seen. readPauses retries once first.
    const tickAt = new Date();
    const pauses = await readPauses(db, tickAt, { recentHours: APARTMENT_GRACE_STALE_HOURS });
    if (!pauses.ok) console.error(`pause_lookup_failed err=${pauses.error} holding apartment enforcement this tick`);
    else if (pauses.missing) console.error("pause_table_missing: enforcement_pauses not found; treating as no pauses (heartbeat fails until it is there)");
    else if (pauses.active.size > 0) console.log(`enforcement_paused properties=${[...pauses.active.keys()].join(",")}`);

    const promoted = await registrationTransition();
    const bootRegistered = await bootRegistrations(bootDeps());
    // Added 2026-11-30, before bootDispatch so a car seen leaving inside the
    // apartment parking buffer is closed before it can be texted. It tells
    // drivers not to act, so it runs whatever the pause state. Never throws.
    const quickExits = await sweepQuickApartmentExits({ db, now: tickAt, confirmMinutes: QUICK_EXIT_CONFIRM_MINUTES });
    // Review fix 2026-11-30: a boot failure is logged and fails the heartbeat
    // but cannot stop the tow-email and close steps after it.
    let bootError: string | null = null;
    const boot = await bootDispatch({ ...bootDeps(), now: tickAt, pauses }).catch((err: unknown) => {
      bootError = `boot_dispatch_failed: ${String((err as { message?: string })?.message ?? err)}`;
      console.error(bootError);
      return { dispatched: 0, failed: 1, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 };
    });
    const grace = await graceExpiry(pauses);
    const overstayExpired = await overstayExpiry(pauses);
    const passOverstay = await sweepUnexitedPassesForOverstay();
    const weakReads = await sweepWeakPlateReads();
    const exitSweep = await sweepStrayApartmentExits({ db, lookbackMinutes: EXIT_SWEEP_LOOKBACK_MINUTES, minScore: EXIT_SWEEP_MIN_SCORE });
    // Combined per-tick fan-out budget shared by dispatch + stand-downs so the
    // two loops can't, together, burst the platform rate limiter (audit C1).
    const fanoutBudget = { remaining: DISPATCH_FANOUT_MAX_PER_TICK };
    const dispatch = await dispatchPendingViolations(fanoutBudget);
    const standDowns = await sweepPendingStandDowns(fanoutBudget);
    const bootStandDown = await bootStandDowns(bootDeps());
    const closedRegistered = await closeRegistered();
    const closedResident = await closeResident();
    const closedResidentStale = await closeStaleResidents();
    const closedExpired = await closeExpired();

    // A failed pause read, or a held car with a parking pass whose violation
    // could not be closed (left as is, retried next tick), fails the heartbeat.
    const pauseError = pauseHealth(pauses, dispatch.pauses) ?? coverCloseHealth(dispatch.covered_close_failed)
      ?? renewalHoldHealth(overstayExpired.held) ?? bootError;
    await heartbeat(db, pauseError === null, pauseError === null ? null : redactError(pauseError));
    return json(200, {
      ok: true,
      // Per-property enforcement pause; distinct from the SYSTEM_PAUSED kill switch's `paused`.
      enforcement_paused_properties: pauses.ok ? pauses.active.size : null,
      pause_lookup_failed: !pauses.ok || !dispatch.pauses.ok,
      promoted,
      boot_dispatched: boot.dispatched,
      boot_dispatch_failed: boot.failed,
      boot_skipped_no_exit_camera: boot.skipped_no_exit_camera,
      boot_skipped_not_live: boot.skipped_not_live,
      boot_skipped_too_late: boot.skipped_too_late,
      boot_skipped_too_old: boot.skipped_too_old,
      boot_skipped_exit_read: boot.skipped_exit_read,
      boot_registered: bootRegistered,
      boot_stood_down: bootStandDown.stood_down,
      boot_stale: bootStandDown.stale,
      grace_thrown_away: grace.thrown_away,
      overstay_expired: overstayExpired.fired,
      overstay_held: overstayExpired.held,
      overstay_unseen_dismissed: overstayExpired.unseen_dismissed,
      overstay_ocr_twin_closed: overstayExpired.ocr_twin_closed,
      boot_dispatch_error: bootError !== null,
      pass_overstay_fired: passOverstay,
      weak_reads_flushed: weakReads,
      apartment_exits_swept: exitSweep.closed,
      apartment_quick_exits_closed: quickExits.closed,
      apartment_quick_exits_failed: quickExits.failed,
      dispatched: dispatch.dispatched,
      dispatch_rate_limited: dispatch.rate_limited,
      auto_no_tow_left_before_tow: dispatch.left_before_tow,
      covered_close_failed: dispatch.covered_close_failed,
      before_go_live_closed: dispatch.before_go_live,
      before_go_live_close_failed: dispatch.before_go_live_failed,
      unseen_closed_at_send: dispatch.unseen_closed,
      unseen_close_failed_at_send: dispatch.unseen_failed,
      stand_downs_sent: standDowns.sent,
      stand_downs_failed: standDowns.failed,
      closed_registered: closedRegistered,
      closed_resident: closedResident,
      closed_resident_stale: closedResidentStale,
      closed_expired: closedExpired,
      duration_ms: Date.now() - started,
    });
  } catch (err) {
    console.error("cron-sessions-sweep error:", err instanceof Error ? err.stack ?? err.message : err);
    await heartbeat(db, false, redactError(err));
    return json(500, { ok: false, error: String(err) });
  }
});

async function registrationTransition(): Promise<number> {
  // Find grace sessions that now have a matching active visitor_pass.
  const { data: sessions, error } = await db
    .from("plate_sessions")
    .select("id, property_id, normalized_plate")
    .eq("state", "grace")
    .is("exited_at", null);
  if (error) throw error;
  if (!sessions || sessions.length === 0) return 0;

  let promoted = 0;
  const nowIso = new Date().toISOString();

  for (const s of sessions) {
    const { data: passes, error: pErr } = await db
      .from("visitor_passes")
      .select("id, plate_text, valid_from, valid_until, cancelled_at")
      .eq("property_id", s.property_id)
      .is("cancelled_at", null);
    if (pErr) throw pErr;

    const match = (passes ?? []).find((p: { plate_text?: string; valid_from?: string; valid_until?: string }) => {
      const norm = String(p.plate_text ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (norm !== s.normalized_plate) return false;
      if (p.valid_from && new Date(p.valid_from) > new Date()) return false;
      if (!p.valid_until || new Date(p.valid_until) <= new Date()) return false;
      return true;
    });
    if (!match) continue;

    const { error: uErr } = await db
      .from("plate_sessions")
      .update({ state: "registered", visitor_pass_id: match.id, updated_at: nowIso })
      .eq("id", s.id)
      .eq("state", "grace");
    if (uErr) throw uErr;
    promoted++;
  }
  return promoted;
}

// Grace expiry. Under the registered-only model: a plate that's been in
// `grace` for GRACE_EXPIRY_MINUTES without matching a pass/resident is
// thrown away — closed_clean, NO violation. The driver had their chance
// to scan the QR; we discard the data and never act on them. Used to
// fire a violation in the old apartment-style model; that branch is gone.
async function graceExpiry(pauses: PauseRead): Promise<{ thrown_away: number }> {
  const cutoff = new Date(Date.now() - GRACE_EXPIRY_MINUTES * 60 * 1000).toISOString();
  // Plaza visits are thrown away at the expiry minute; an apartment visit
  // stays open for the office (grace_policy.ts), so the property type rides
  // along and the decision is per row.
  const { data: sessions, error } = await db
    .from("plate_sessions")
    .select("id, property_id, last_detected_at, entered_at, properties(property_type)")
    .eq("state", "grace")
    .is("exited_at", null)
    .lt("entered_at", cutoff);
  if (error) throw error;
  if (!sessions || sessions.length === 0) return { thrown_away: 0 };

  let thrownAway = 0;
  const now = new Date();
  const nowIso = now.toISOString();
  type GraceSession = { id: string; property_id: string; last_detected_at: string | null; entered_at: string; properties?: { property_type?: string | null } | { property_type?: string | null }[] | null };
  const rows = sessions as GraceSession[];
  const typeOf = (s: GraceSession) => (Array.isArray(s.properties) ? s.properties[0] : s.properties)?.property_type ?? null;
  // Enforcement pause: only where bootDispatch could act on a grace visit
  // (drivers configured, the property opted in to BOOT_PROPERTY_IDS, and an
  // exit camera) is there anything to keep it for. Everywhere else the normal
  // stale rule runs, pause or not.
  const pausedApartments = [...new Set(rows.filter(s => typeOf(s) === "apartment" && (!pauses.ok || pauses.active.has(s.property_id) || pauses.recentlyEnded.has(s.property_id))).map(s => s.property_id))]
    .filter(pid => BOOT_PROPERTY_IDS.includes(String(pid).toLowerCase()));
  const bootable = BOOT_DRIVER_PHONES.length > 0 ? await exitCameraProperties(db, pausedApartments) : new Set<string>();
  for (const s of rows) {
    const propertyType = typeOf(s);
    // A paused apartment's grace visits stay open (all apartments' when the
    // pause state is unknown this tick), so the first tick after the pause
    // can still boot-dispatch them.
    if (holdGraceForPause({ propertyType, paused: !pauses.ok || pauses.active.has(s.property_id), bootable: bootable.has(s.property_id) })) continue;
    const decision = graceDecision({
      propertyType,
      enteredAt: s.entered_at,
      lastDetectedAt: s.last_detected_at,
      now,
      expiryMinutes: GRACE_EXPIRY_MINUTES,
      staleHours: APARTMENT_GRACE_STALE_HOURS,
      seenFloor: pauses.ok && bootable.has(s.property_id) ? pauses.recentlyEnded.get(s.property_id) ?? null : null,
    });
    if (decision === "keep") continue;
    // exited_at = last_detected_at when we have one, else entered_at —
    // never `now`, because `now` is when the cron fired, not when the
    // truck was actually here.
    const exitedAt = s.last_detected_at ?? s.entered_at;
    const upd = await db.from("plate_sessions")
      .update({ state: "closed_clean", exited_at: exitedAt, updated_at: nowIso })
      .eq("id", s.id)
      .eq("state", "grace");
    if (upd.error) throw upd.error;
    thrownAway++;
  }
  return { thrown_away: thrownAway };
}

// NEW — registered session + pass expired > OVERSTAY_GRACE_MINUTES ago =
// overstay violation. Skips sessions where an exit camera has already seen
// the truck heading out (exit_hinted_at). At Charlotte the cameras only
// cover entrances/exits — there's no interior coverage that could confuse
// a "still on lot" signal — so an exit hint is a hard "they left, no
// violation". closeRegistered will close the session clean on its next pass.
//
// Enforcement pause (pause_hold.ts): a paused property's sessions are left
// out of the query and stay `registered`; the first tick after the pause
// fires them. A pass that ran out during the pause on a car that renewed (or
// is now a resident plate) re-points the session instead: people renew while
// enforcement is paused, and the session still points at the old pass
// (contrarian P1-6). Passes the pause did not hold fire exactly as before.
async function overstayExpiry(pauses: PauseRead): Promise<{ fired: number; held: number; unseen_dismissed: number; ocr_twin_closed: number }> {
  const sessions = await overstayCandidates(db, pauses);
  if (sessions.length === 0) return { fired: 0, held: 0, unseen_dismissed: 0, ocr_twin_closed: 0 };

  let n = 0;
  // Overstays held because the renewal lookup failed; fed to the heartbeat so a lasting failure is seen.
  let held = 0;
  // Added 2026-11-30 (overstay_policy.ts): apartment overstays recorded
  // dismissed because no camera had seen the car for hours, and OCR twins.
  let unseenDismissed = 0;
  let ocrTwinClosed = 0;
  const graceCutoffMs = Date.now() - OVERSTAY_GRACE_MINUTES * 60 * 1000;
  for (const s of sessions) {
    if (!s.visitor_pass_id) continue;
    if (s.exit_hinted_at) {
      // Exit camera saw them leaving — no violation. closeRegistered fast
      // path will close the session at +EXIT_HINT_BUFFER_MINUTES.
      console.log(`overstay_skip session=${s.id} reason=exit_hinted_at exit_hinted_at=${s.exit_hinted_at}`);
      continue;
    }
    const { data: pass, error: pErr } = await db
      .from("visitor_passes")
      .select("valid_until")
      .eq("id", s.visitor_pass_id)
      .maybeSingle();
    // maybeSingle (not single): a deleted pass returns null, not a throw, so one
    // orphaned visitor_pass_id can't abort the whole sweep tick. The null case
    // is already handled below (skip the session).
    if (pErr) throw pErr;
    if (!pass?.valid_until) continue;
    if (new Date(pass.valid_until).getTime() >= graceCutoffMs) continue;

    // Pause cover first, then an exact-plate renewal (apartments), then go-live,
    // then fire (pause_hold.ts overstayAction).
    const action = await overstayAction(db, pauses, s, pass.valid_until, new Date());
    if (action.kind === "cover") {
      if (await repointSession(db, s.id, "registered", action.cover, new Date())) {
        console.log(`overstay_skip session=${s.id} reason=covered_after_pause_by_${action.cover.kind} id=${action.cover.id}`);
      }
      continue;
    }
    // Apartments: the car holds a newer parking pass (or resident plate) with
    // exactly this plate, e.g. a guest who renewed while parked. Re-point; no
    // overstay (pause_hold.ts apartmentRenewalCover). Added 2026-11-30.
    if (action.kind === "renewed") {
      if (await repointSession(db, s.id, "registered", action.cover, new Date())) {
        console.log(`overstay_skip session=${s.id} reason=renewed_${action.cover.kind} id=${action.cover.id}`);
      }
      continue;
    }
    // Review fix 2026-11-30: a renewal cover exists but the car came back as
    // another open visit, so this one is stale. Close it at its last sighting
    // (no hold, no pass cancel), never re-point it: two open visits on one
    // pass would mean a tow email for a car that left (pause_hold.ts).
    if (action.kind === "reentered") {
      if (await closeStaleRenewalSession(db, s, new Date())) {
        console.log(`overstay_skip session=${s.id} reason=reentered cover_${action.cover.kind}=${action.cover.id} closed_at_last_sighting`);
      }
      continue;
    }
    if (action.kind === "hold") {
      held++;
      console.warn(`overstay_hold session=${s.id} reason=${action.reason} (retried next tick)`);
      continue;
    }
    // Added 2026-11-30 (owner decision): OCR twins. One car read as MFY7201
    // and MFY201 holds two open visits on one parking pass and sent two
    // emails 1 s apart. One visit per pass carries the overstay: the one seen
    // most recently (ties: lowest id), so the unseen rule below is decided by
    // the car's newest sighting, not by row order. Review fixes 2026-11-30:
    //   • another visit on this pass already carries this pass's overstay:
    //     close this one at its last sighting (no hold, no pass cancel), so the
    //     misread plate holds no open visit, is not re-read every tick, and
    //     cannot fire later if the office deletes the other violation;
    //   • a fresher open twin with no violation yet: wait for it (next tick
    //     this visit is closed as above);
    //   • a failed read holds the overstay this tick (overstay_policy.ts).
    // Overlapping ticks: the ranking is the same in both and a just-claimed
    // twin (expired, violation not yet linked) still wins, so only one
    // writes. Left open: a sighting that moves between the two ticks' reads.
    const twins = await readOcrTwins(db, s, pass.valid_until);
    if (twins === "unknown") {
      held++;
      console.warn(`overstay_hold session=${s.id} reason=ocr_twin_lookup_failed (retried next tick)`);
      continue;
    }
    // Added 2026-11-30 (owner decision, "yes stop this to nstyle"): at an
    // apartment, a car no camera has seen for APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS
    // has probably left unseen (gate cameras never re-read a parked car; the
    // exit camera misses most exits). Its overstay is recorded already
    // dismissed (auto_missed_stale) below; no tow email. Truck plazas and cars
    // seen inside the window fire as before (overstay_policy.ts).
    const unseen = overstayUnseen({
      propertyType: propertyTypeOf(s), lastDetectedAt: s.last_detected_at, enteredAt: s.entered_at,
      now: new Date(), maxUnseenHours: APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS,
    });
    const twin = ocrTwinViolation(twins, unseen);
    if (twin !== null) {
      if (await closeStaleRenewalSession(db, s, new Date(), "ocr_twin")) {
        ocrTwinClosed++;
        console.log(`overstay_skip session=${s.id} reason=ocr_twin pass=${s.visitor_pass_id} violation=${twin} closed_at_last_sighting`);
      }
      continue;
    }
    const fresher = fresherOpenTwin(twins, s);
    if (fresher) {
      console.log(`overstay_wait session=${s.id} reason=ocr_twin_fresher pass=${s.visitor_pass_id} twin=${fresher.id}`);
      continue;
    }
    if (action.kind === "before_go_live") {
      await createViolationAndDispatch(s.property_id, s.plate_text, s.entry_plate_event_id, s.id, "registered", "overstay", { beforeGoLive: action.goLiveDate });
      console.log(`overstay_before_go_live session=${s.id} go_live_date=${action.goLiveDate} valid_until=${pass.valid_until}`);
      continue;
    }
    // Unseen apartment car (see above): record the overstay already dismissed
    // (auto_missed_stale), linked to the visit; no tow email.
    if (unseen) {
      if (await createViolationAndDispatch(s.property_id, s.plate_text, s.entry_plate_event_id, s.id, "registered", "overstay", { staleUnseen: { unseen, maxUnseenHours: APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS } })) unseenDismissed++;
      console.log(`overstay_unseen session=${s.id} last_seen=${unseen.lastSeen} hours=${unseen.hours.toFixed(1)} recorded dismissed (auto_missed_stale), not sent`);
      continue;
    }

    await createViolationAndDispatch(s.property_id, s.plate_text, s.entry_plate_event_id, s.id, "registered", "overstay");
    n++;
  }
  return { fired: n, held, unseen_dismissed: unseenDismissed, ocr_twin_closed: ocrTwinClosed };
}

// Close registered sessions when an exit camera sighting fires. Silence-
// based fallbacks were removed 2026-05-12 — under the registered-only
// ignore-unregistered policy, sessions ONLY close via a camera-detected
// exit (dedup→exit in camera-snapshot, or exit_hinted_at on multi-camera
// properties). A pass expiring without a corresponding exit fires an
// overstay violation in overstayExpiry; we never auto-close on silence.
async function closeRegistered(): Promise<number> {
  const nowMs = Date.now();
  const { data: sessions, error } = await db
    .from("plate_sessions")
    .select("id, property_id, normalized_plate, exit_hinted_at, visitor_pass_id")
    .eq("state", "registered")
    .is("exited_at", null)
    .not("exit_hinted_at", "is", null);
  if (error) throw error;
  if (!sessions || sessions.length === 0) return 0;

  let closed = 0;
  for (const s of sessions) {
    // exit_hinted_at IS NOT NULL is enforced by the SQL filter above.
    if (nowMs - new Date(s.exit_hinted_at!).getTime() <= EXIT_HINT_BUFFER_MINUTES * 60 * 1000) continue;

    const exitedAt = s.exit_hinted_at!;
    const sUpd = await db.from("plate_sessions")
      .update({
        state: "closed_clean",
        exited_at: exitedAt,
        updated_at: new Date().toISOString(),
      })
      .eq("id", s.id);
    if (sUpd.error) throw sUpd.error;

    // 24h cooldown hold from the exit time.
    const holdUntil = new Date(new Date(exitedAt).getTime() + COOLDOWN_HOURS * 60 * 60 * 1000);
    const hIns = await db.from("plate_holds").insert({
      property_id: s.property_id,
      normalized_plate: s.normalized_plate,
      source_session_id: s.id,
      held_at: new Date().toISOString(),
      hold_until: holdUntil.toISOString(),
      reason: "post_visit_cooldown",
    });
    // Throw on insert failure — session already closed; silent failure here
    // would leave the truck free to return immediately with no cooldown.
    if (hIns.error) throw hIns.error;

    console.log(`close_registered session=${s.id} exited_at=${exitedAt}`);
    closed++;
  }
  return closed;
}

// NEW — close resident sessions (permanent allowlisted plates) when
// silence-gap set exit_hinted_at 5+ min ago. Residents come and go
// freely; their one open session represents "currently on property."
// At properties without an orientation='exit' camera, applyExitOutcome
// never fires, so resident sessions would otherwise accumulate forever.
// No cooldown hold inserted — residents aren't subject to the 24h
// between-visits policy (that's a visitor-only guardrail).
async function closeResident(): Promise<number> {
  const nowMs = Date.now();
  const { data: sessions, error } = await db
    .from("plate_sessions")
    .select("id, last_detected_at, exit_hinted_at")
    .eq("state", "resident")
    .is("exited_at", null)
    .not("exit_hinted_at", "is", null);
  if (error) throw error;
  if (!sessions || sessions.length === 0) return 0;

  let closed = 0;
  for (const s of sessions) {
    // SQL filter above already guarantees exit_hinted_at IS NOT NULL.
    const hintMs = new Date(s.exit_hinted_at!).getTime();
    if (nowMs - hintMs <= EXIT_HINT_BUFFER_MINUTES * 60 * 1000) continue;

    const exitedAt = s.exit_hinted_at;
    const sUpd = await db.from("plate_sessions")
      .update({
        state: "closed_clean",
        exited_at: exitedAt,
        updated_at: new Date().toISOString(),
      })
      .eq("id", s.id);
    if (sUpd.error) throw sUpd.error;

    console.log(`close_resident session=${s.id} exited_at=${exitedAt}`);
    closed++;
  }
  return closed;
}

// Added 2026-11-30 — apartment resident visits nobody has seen for
// APARTMENT_RESIDENT_STALE_HOURS (no exit hint, so closeResident never fires)
// close at their last sighting, so the office screen stops showing the car as
// here. Residents are never enforced; no hold. See grace_policy.ts.
async function closeStaleResidents(): Promise<number> {
  if (APARTMENT_RESIDENT_STALE_HOURS === null) return 0;
  return await closeStaleApartmentResidents(db, { now: new Date(), staleHours: APARTMENT_RESIDENT_STALE_HOURS });
}

// NEW — close expired (violation-active) sessions when the violation is
// resolved (tow confirmed OR manually resolved/dismissed). Creates a 24h
// cooldown hold — abuse patterns apply here too — except after a boot
// dispatch or an overstay recorded on auto_missed_stale (added 2026-11-30).
// The body lives in overstay_policy.ts closeExpiredSessions so it is under test.
async function closeExpired(): Promise<number> {
  return await closeExpiredSessions(db, { cooldownHours: COOLDOWN_HOURS });
}

// Post-violation hold: time we wait between creating a violation row and
// dispatching the partner email. If exit_hinted_at gets set on the session
// during this window (the truck pulled out shortly after the 30-min grace
// expired), we cancel the dispatch and mark the violation as
// left_before_tow_at — Frank never gets paged for a truck that already
// left. This is the practical fix for "still getting violations on cars
// that are leaving" reported on 2026-04-29.
const DISPATCH_HOLD_MINUTES = Number(Deno.env.get("DISPATCH_HOLD_MINUTES") ?? "5");

// Overstay recency cutoff. A pass that expired longer ago than this is too
// stale to tow — the truck is almost certainly long gone, so dispatching now
// would be a false tow. Stale overstays are still RECORDED (status='dismissed',
// action_taken='no_tow') so they appear in the No-Tow log, but never
// dispatched. Default 6h; tune via env. (Added 2026-05-29 with the C2 fix that
// stopped the soft-expire status flip from silently dropping overstays.)
const OVERSTAY_MAX_AGE_HOURS = Number(Deno.env.get("OVERSTAY_MAX_AGE_HOURS") ?? "6");

// Truck-plaza proactive overstay sweep. Under the registration-as-entrance
// model (handled by truck_plaza_exit.ts in camera-snapshot), an exit camera
// stamps visitor_passes.exited_at + overstay_violation_id when it sees a
// registered vehicle leave. If valid_until passes WITHOUT a camera-detected
// exit, this sweep fires the violation proactively so the partner email
// goes out without waiting for the eventual exit read.
//
// Matches: visitor_passes where valid_until < now, exited_at IS NULL,
// overstay_violation_id IS NULL, status IN ('active','expired'). Per-property
// guard: only properties whose property_type='truck_plaza' use this model.
//
// status IN ('active','expired') — NOT '=active' (fixed 2026-05-29, bug C2):
// pass_expiry.py (every 5 min; check-violations used to as well, removed 2026-11) soft-expires passes
// active→expired with no truck_plaza guard. The old `.eq("status","active")`
// meant whichever ran first hid the pass from this sweep forever and the
// overstay tow was silently lost. We key liveness off exited_at/
// overstay_violation_id (durable) instead of status. 'cancelled'/'revoked'/
// 'towed' are still excluded by the allowlist — never tow an operator-killed
// or already-towed pass.
//
// Recency split: only passes that expired within OVERSTAY_MAX_AGE_HOURS get a
// dispatchable (status='pending') overstay. Older expiries are recorded as
// dismissed/no_tow ("missed overstay") so they show in the No-Tow log but
// never page the partner for a truck that left long ago.
async function sweepUnexitedPassesForOverstay(): Promise<number> {
  const now = new Date();
  const nowIso = now.toISOString();
  const staleCutoffIso = new Date(now.getTime() - OVERSTAY_MAX_AGE_HOURS * 3600 * 1000).toISOString();
  // Join via property_type filter — only truck_plaza properties participate.
  const { data: passes, error } = await db
    .from("visitor_passes")
    .select("id, property_id, plate_text, valid_until, registration_source, entry_seen_at, properties!inner(property_type,go_live_date)")
    .is("exited_at", null)
    .is("overstay_violation_id", null)
    .in("status", ["active", "expired"])
    .lt("valid_until", nowIso)
    .eq("properties.property_type", "truck_plaza")
    .limit(200);
  if (error) throw error;
  if (!passes || passes.length === 0) return 0;

  let fired = 0;
  for (const p of passes) {
    // App-booked NO-SHOW: the pass was created before arrival (mobile app),
    // and no camera ever recorded an entry — there is no truck on the lot to
    // tow. QR passes can't hit this (registration happens on-lot); for them
    // a missing exit still means "presumed present". Skip entirely: the pass
    // just expires via pass_expiry, no violation, no dispatch.
    const src = (p as { registration_source?: string | null }).registration_source;
    const entrySeen = (p as { entry_seen_at?: string | null }).entry_seen_at;
    if (src === "app" && !entrySeen) {
      console.log(`overstay_sweep: app pass ${p.id} expired with no recorded arrival (no-show) — skipping violation/dispatch`);
      continue;
    }
    const goLiveDate = goLiveDateOf(p as { properties?: { go_live_date?: string | null } | { go_live_date?: string | null }[] | null });
    const kind = passOverstayKind(goLiveDate, String((p as { valid_until: string }).valid_until), staleCutoffIso);
    const stale = kind !== "pending";
    // Insert the violation. plate_event_id is null — there's no read; this
    // is a time-based fire. The eventual exit read in truck_plaza_exit will
    // backfill the actual exit camera + event ids onto the pass row.
    // Recent → dispatchable 'pending'. Stale → 'dismissed'/'no_tow', logged
    // only, never dispatched (vehicle presumed gone).
    const row: Record<string, unknown> = kind === "before_go_live"
      ? {
          property_id: p.property_id,
          plate_text: p.plate_text,
          status: "dismissed",
          action_taken: "no_tow",
          action_channel: "auto_before_go_live",
          violation_type: "overstay",
          notes: `Pass ran out before the property's go-live date (${goLiveDate}) without a camera-detected exit. Recorded only; not sent to the tow company. cron-sessions-sweep.`,
        }
      : stale
      ? {
          property_id: p.property_id,
          plate_text: p.plate_text,
          status: "dismissed",
          action_taken: "no_tow",
          action_channel: "auto_missed_stale",
          violation_type: "overstay",
          notes: `Pass valid_until passed >${OVERSTAY_MAX_AGE_HOURS}h ago without camera-detected exit. Logged as missed overstay; NOT dispatched (vehicle presumed gone). cron-sessions-sweep.`,
        }
      : {
          property_id: p.property_id,
          plate_text: p.plate_text,
          status: "pending",
          violation_type: "overstay",
          notes: `Pass valid_until passed without camera-detected exit. Fired by cron-sessions-sweep.`,
        };
    const vIns = await db.from("alpr_violations").insert(row).select("id").single();
    if (vIns.error) {
      console.warn(`overstay_sweep: violation insert failed pass=${p.id}: ${vIns.error.message}`);
      continue;
    }
    // Claim the pass via conditional update so a near-simultaneous camera
    // exit can't double-insert. If the camera beat us to it, overstay_violation_id
    // is now non-null and our update no-ops; rollback the violation row.
    const claim = await db.from("visitor_passes")
      .update({ overstay_violation_id: vIns.data.id })
      .eq("id", p.id)
      .is("overstay_violation_id", null)
      .is("exited_at", null)
      .select("id");
    if (claim.error) {
      console.warn(`overstay_sweep: claim failed pass=${p.id}: ${claim.error.message}`);
      await db.from("alpr_violations").delete().eq("id", vIns.data.id);
      continue;
    }
    if (!claim.data || claim.data.length === 0) {
      // Lost the race — camera-snapshot stamped overstay_violation_id on
      // this same pass between our SELECT and UPDATE. Drop our duplicate.
      await db.from("alpr_violations").delete().eq("id", vIns.data.id);
      continue;
    }
    if (kind === "before_go_live") {
      console.log(`overstay_sweep: pass=${p.id} plate=${p.plate_text} ran out before go-live (${goLiveDate}) — recorded, NOT dispatched`);
    } else if (stale) {
      // Recorded as dismissed/no_tow; not dispatched. overstay_violation_id is
      // now stamped on the pass so this stale row is never reconsidered.
      console.warn(`overstay_sweep: pass=${p.id} plate=${p.plate_text} expired >${OVERSTAY_MAX_AGE_HOURS}h ago — logged missed overstay, NOT dispatched`);
    } else {
      fired++;
    }
  }
  return fired;
}

// SC211 burst-flush safety net. truck_plaza_exit.ts does an opportunistic
// flush whenever a new SC211 frame arrives, but for the last burst of
// the night (no follow-up frame) we need a time-driven backstop. Every
// minute we look for weak_plate_reads groups whose newest read is older
// than the burst window and run flushGroup on each — picks the best
// frame, PR-OCRs it, runs the tow + active-pass match, records exit /
// overstay / sighting just like the camera-snapshot inline path.
const PR_TOKEN = Deno.env.get("PLATE_RECOGNIZER_TOKEN") ?? "";
const PR_SDK_URL = Deno.env.get("PR_SDK_URL") ?? "";
const PR_API_URL = PR_SDK_URL || "https://api.platerecognizer.com/v1/plate-reader/";

// Hard cap on groups flushed per cron tick. Each flush makes a synchronous
// PR call (up to 8s) — without this, a recovery scenario with N stale
// groups can wall-clock the edge-function invocation (Supabase limit 150s).
// Excess groups roll over to the next cron tick.
const WEAK_FLUSH_MAX_PER_TICK = Number(Deno.env.get("WEAK_FLUSH_MAX_PER_TICK") ?? "10");

async function sweepWeakPlateReads(): Promise<number> {
  if (!PR_TOKEN) {
    // No PR token configured — can't second-opinion the best frame.
    // Skip rather than do a sidecar-only flush from here (we'd risk
    // marking exits off raw weak reads). The opportunistic path in
    // camera-snapshot does its own flush so this is a true backstop.
    // WARN so an accidental token rotation doesn't silently strand
    // every SC211 burst forever.
    console.warn("sweepWeakPlateReads: PLATE_RECOGNIZER_TOKEN not set; skipping SC211 flush this tick");
    return 0;
  }
  const now = new Date();
  const stale = await findStaleGroups(db, now);
  if (stale.length === 0) return 0;
  if (stale.length > WEAK_FLUSH_MAX_PER_TICK) {
    console.warn(`sweepWeakPlateReads: ${stale.length} stale groups; processing first ${WEAK_FLUSH_MAX_PER_TICK} this tick, rest deferred to next cron`);
  }
  let flushed = 0;
  for (const g of stale.slice(0, WEAK_FLUSH_MAX_PER_TICK)) {
    try {
      const r = await flushGroup({
        db,
        propertyId: g.property_id,
        groupKey: g.group_key,
        now,
        prToken: PR_TOKEN,
        prApiUrl: PR_API_URL,
      });
      if (r.outcome !== "no_op") flushed++;
    } catch (err) {
      console.warn(`sweepWeakPlateReads: flushGroup ${g.property_id}/${g.group_key} failed: ${String(err)}`);
    }
  }
  return flushed;
}

// After this many *non-rate-limit* failed dispatch attempts, the violation is
// moved out of the pending queue (status='dispatch_failed') so the cron stops
// retrying it every minute forever (e.g. when the property's tow_company_id is
// missing → permanent 409). Rate-limit failures do NOT count toward this cap
// (see failDispatch / isRateLimit) — they are transient platform backpressure,
// not a dead row, and burning 3 attempts on them is exactly what stranded 120
// real overstays in dispatch_failed (audit C1).
const MAX_DISPATCH_ATTEMPTS = 3;

// Throttle the dispatch + stand-down fan-out. dispatchPendingViolations and
// sweepPendingStandDowns each used to fire up to 50 nested edge-function
// invocations per tick, sequentially with no delay — ~100 combined. That trips
// the Supabase per-trace platform rate limiter ("Rate limit exceeded for
// trace … Retry after …ms"), which is what dropped the 120 overstays (audit
// C1). Cap the COMBINED dispatch+stand-down sends per tick and space them out;
// excess rolls over to the next minute's tick (the cron runs every 60s).
const DISPATCH_FANOUT_MAX_PER_TICK = Number(Deno.env.get("DISPATCH_FANOUT_MAX_PER_TICK") ?? "8");
const DISPATCH_FANOUT_DELAY_MS = Number(Deno.env.get("DISPATCH_FANOUT_DELAY_MS") ?? "300");

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// A dispatch failure is a (transient) rate-limit if the platform said so. These
// must NOT count toward MAX_DISPATCH_ATTEMPTS and must NOT flip the row to
// dispatch_failed — leave it pending so the next throttled tick retries it.
function isRateLimit(status: number, errMsg: string): boolean {
  if (status === 429) return true;
  return /rate.?limit/i.test(errMsg) || /retry.?after/i.test(errMsg);
}

async function dispatchPendingViolations(budget: { remaining: number }): Promise<{ dispatched: number; left_before_tow: number; rate_limited: number; covered_close_failed: number; before_go_live: number; before_go_live_failed: number; unseen_closed: number; unseen_failed: number; pauses: PauseRead }> {
  const cutoff = new Date(Date.now() - DISPATCH_HOLD_MINUTES * 60 * 1000).toISOString();
  // Queue signal is dispatched_at IS NULL — NOT sms_sent_at IS NULL (audit C1).
  // failDispatch used to stamp a sentinel sms_sent_at on cap-hit, so a
  // dispatch_failed row matched neither "sms_sent_at IS NULL" nor
  // "dispatch_attempts < 3" and was excluded from the queue forever. A row is
  // genuinely un-dispatched iff dispatched_at IS NULL (tow-dispatch-email only
  // stamps dispatched_at on a real send claim). We still exclude already-failed
  // rows via the status filter so the operator-review queue isn't re-attempted.
  //
  // Enforcement pause (pause_hold.ts): the candidates re-read the pause table
  // now, not at the start of the tick, and a paused property's rows are
  // filtered out in SQL before the limit (50 held rows at one paused property
  // must not block every other property's dispatch for 72 h). They stay
  // pending and untouched (no dispatch_attempts burned) and go out on the
  // first tick after the pause ends if the car is still in violation then.
  const { rows: pending, pauses } = await pendingDispatchCandidates(db, {
    now: new Date(), cutoffIso: cutoff, maxAttempts: MAX_DISPATCH_ATTEMPTS, limit: 50, recentHours: APARTMENT_GRACE_STALE_HOURS,
  });
  if (pending.length === 0) return { dispatched: 0, left_before_tow: 0, rate_limited: 0, covered_close_failed: 0, before_go_live: 0, before_go_live_failed: 0, unseen_closed: 0, unseen_failed: 0, pauses };

  let dispatched = 0;
  let leftBeforeTow = 0;
  let rateLimited = 0;
  let coveredCloseFailed = 0;
  let beforeGoLiveClosed = 0;
  let beforeGoLiveFailed = 0;
  let unseenClosed = 0;
  let unseenFailed = 0;
  const internalToken = Deno.env.get("INTERNAL_TOKEN") ?? "";

  for (const v of pending) {
    // Two parallel "vehicle already left" signals — both suppress dispatch:
    //   1. session_id → plate_sessions.exit_hinted_at  (legacy apartment pipeline)
    //   2. session-less → visitor_passes.exited_at via overstay_violation_id
    //      (truck-plaza overstays inserted by sweepUnexitedPassesForOverstay
    //       have session_id IS NULL. Without this lookup, dispatch fires
    //       for trucks that the camera stamped as exited during the 5-min
    //       DISPATCH_HOLD window. Per the truck-plaza pass lifecycle
    //       memory: "if we see him leave after we send a dispatch, we
    //       cancel it" — same applies BEFORE dispatch sends.)
    // A row an enforcement pause held also checks the session's exit, the
    // apartment exit's left_before_tow_at, and a parking pass that now covers
    // the car (pause_hold.ts pendingDecision).
    // Review fix 2026-11-30: also an apartment car no camera has seen for
    // APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS by now (a row a pause or failed
    // sends held for hours): closed on auto_missed_stale, never sent.
    const decision = await pendingDecision(db, v, pauses, new Date(), { maxUnseenHours: APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS });
    if (decision.kind === "skip") continue;
    if (decision.kind === "unseen") {
      // Local DB write only, no send: does not consume the send budget.
      const r = await dismissUnseenAtSend(db, v, decision.unseen, APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS, new Date());
      if (r === "closed") unseenClosed++;
      else if (r === "failed") unseenFailed++;
      continue;
    }
    if (decision.kind === "before_go_live") {
      // Local DB write only, no send: does not consume the send budget.
      const r = await dismissBeforeGoLive(db, v, decision.goLiveDate, new Date());
      if (r === "closed") beforeGoLiveClosed++;
      else if (r === "failed") beforeGoLiveFailed++;
      continue;
    }
    if (decision.kind === "covered") {
      // Local DB writes only, no send: does not consume the send budget.
      // Never falls through to the send: a failed close is retried next tick.
      if (await closeCoveredViolation(db, v, decision, new Date()) === "failed") coveredCloseFailed++;
      continue;
    }
    if (decision.kind === "left") {
      const left = decision.left;
      const exitSignal = left.at;
      // Truck was seen heading out during the post-violation hold —
      // they left before Frank would have rolled. Suppress the dispatch
      // and stamp the audit flag. NO email fires here (dispatch never
      // went out, so there's nothing to stand down). This is a local DB
      // write (no edge fan-out), so it does NOT consume the send budget.
      const upd = await db
        .from("alpr_violations")
        .update({
          left_before_tow_at: v.left_before_tow_at ?? new Date().toISOString(),
          sms_sent_at: new Date().toISOString(), // legacy sentinel; status='dismissed' is the real queue exclusion now
          status: "dismissed",
          action_taken: "no_tow",
          action_channel: "auto_left_before_tow",
          action_at: new Date().toISOString(),
          resolved_at: new Date().toISOString(),
          // Pre-claim the stand-down slot so the stand-down sweep skips
          // this row — nothing was dispatched, nothing to undispatch.
          left_before_tow_email_sent_at: new Date().toISOString(),
        })
        .eq("id", v.id)
        .is("dispatched_at", null);
      if (upd.error) console.warn(`auto-no-tow update failed for ${v.id}: ${upd.error.message}`);
      else {
        console.log(`auto_no_tow violation=${v.id} session=${v.session_id ?? "null"} signal=${left.signal} at=${exitSignal}`);
        leftBeforeTow++;
      }
      continue;
    }

    // THROTTLE: each real send is one nested edge invocation. Stop once the
    // combined per-tick budget is spent — remaining pending rows are picked up
    // next tick. Without this cap the fan-out trips the platform rate limiter
    // (audit C1).
    if (budget.remaining <= 0) {
      console.log(`dispatchPending: per-tick fan-out budget exhausted; ${pending.length} candidates this tick, remainder deferred to next cron`);
      break;
    }

    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/tow-dispatch-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${internalToken}` },
        body: JSON.stringify({ violation_id: v.id }),
      });
      budget.remaining--;
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const errMsg = `${res.status}: ${body.slice(0, 200)}`;
        if (isRateLimit(res.status, errMsg)) {
          // Transient platform backpressure — do NOT count it toward the cap
          // and do NOT flip to dispatch_failed. Leave the row pending
          // (dispatched_at stays NULL); the next throttled tick retries it.
          rateLimited++;
          console.warn(`tow-dispatch-email rate-limited for ${v.id} (left pending, not counted): ${errMsg}`);
        } else {
          console.warn(`tow-dispatch-email failed for ${v.id}: ${errMsg}`);
          await failDispatch(v.id, v.dispatch_attempts ?? 0, errMsg);
        }
      } else {
        dispatched++;
      }
    } catch (err) {
      budget.remaining--;
      const errMsg = String(err).slice(0, 200);
      if (isRateLimit(0, errMsg)) {
        rateLimited++;
        console.warn(`tow-dispatch-email rate-limited (fetch) for ${v.id} (left pending, not counted): ${errMsg}`);
      } else {
        console.warn(`tow-dispatch-email fetch failed for ${v.id}: ${errMsg}`);
        await failDispatch(v.id, v.dispatch_attempts ?? 0, errMsg);
      }
    }
    // Space out the fan-out so we don't burst the platform limiter.
    if (budget.remaining > 0 && DISPATCH_FANOUT_DELAY_MS > 0) await sleep(DISPATCH_FANOUT_DELAY_MS);
  }

  return { dispatched, left_before_tow: leftBeforeTow, rate_limited: rateLimited, covered_close_failed: coveredCloseFailed, before_go_live: beforeGoLiveClosed, before_go_live_failed: beforeGoLiveFailed, unseen_closed: unseenClosed, unseen_failed: unseenFailed, pauses };
}

// Increment dispatch_attempts; on cap-hit, stamp a sentinel sms_sent_at
// Stand-down sweep — retries until claim.
//
// When the camera sees a truck exit AFTER a dispatch email already fired,
// truck_plaza_exit.ts marks the violation status='dismissed' +
// left_before_tow_at=now, and fires `notifyLeftBeforeTow` as fire-and-forget
// to tow-dispatch-email. If that one-shot fetch failed (Resend 5xx,
// cold-start timeout, network blip), NMLD never gets the stand-down and
// rolls a truck on a ghost. This sweep is the safety net.
//
// Selects any violation where:
//   - dispatched_at IS NOT NULL        (a tow email ACTUALLY went out)
//   - left_before_tow_at IS NOT NULL   (camera-confirmed exit)
//   - left_before_tow_email_sent_at IS NULL  (stand-down email not yet acked)
// Fires tow-dispatch-email with notification_kind=left_before_tow. The
// edge function atomically claims left_before_tow_email_sent_at on success.
// On failure, the column stays NULL and next tick retries.
//
// Gate is dispatched_at IS NOT NULL — NOT sms_sent_at IS NOT NULL (audit M3).
// failDispatch and the auto-no-tow suppression both stamp sms_sent_at WITHOUT
// ever sending a tow email. Keying the stand-down on that sentinel told the
// partner to "STAND DOWN" on a tow that was never dispatched — a phantom
// stand-down (manifested live). dispatched_at is set ONLY by tow-dispatch-email
// on a real send claim, so it's the true "a dispatch went out" signal.
async function sweepPendingStandDowns(budget: { remaining: number }): Promise<{ sent: number; failed: number }> {
  const { data: pending, error } = await db
    .from("alpr_violations")
    .select("id")
    .not("dispatched_at", "is", null)
    .not("left_before_tow_at", "is", null)
    .is("left_before_tow_email_sent_at", null)
    // A boot dispatch went to LotLogic's drivers, not the tow partner; its
    // stand-down is bootStandDowns' (boot_dispatch.ts). NULL action_channel
    // rows must stay in, hence the OR rather than a bare neq.
    .or(`action_channel.is.null,action_channel.neq.${BOOT_CHANNEL}`)
    .limit(50);
  if (error) {
    console.warn(`sweepPendingStandDowns select failed: ${error.message}`);
    return { sent: 0, failed: 0 };
  }
  if (!pending || pending.length === 0) return { sent: 0, failed: 0 };

  let sent = 0;
  let failed = 0;
  const internalToken = Deno.env.get("INTERNAL_TOKEN") ?? "";
  for (const v of pending) {
    // Shares the combined per-tick fan-out budget with dispatchPendingViolations
    // (audit C1) — stand-down sends are nested edge invocations too.
    if (budget.remaining <= 0) {
      console.log(`sweepPendingStandDowns: per-tick fan-out budget exhausted; remainder deferred to next cron`);
      break;
    }
    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/tow-dispatch-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${internalToken}` },
        body: JSON.stringify({ violation_id: v.id, notification_kind: "left_before_tow" }),
      });
      budget.remaining--;
      if (res.ok) {
        sent++;
        console.log(`stand_down_sent violation=${v.id}`);
      } else {
        failed++;
        const body = await res.text().catch(() => "");
        console.warn(`stand_down_send failed violation=${v.id} status=${res.status} body=${body.slice(0, 200)}`);
      }
    } catch (err) {
      budget.remaining--;
      failed++;
      console.warn(`stand_down_send threw violation=${v.id} err=${String(err).slice(0, 200)}`);
    }
    if (budget.remaining > 0 && DISPATCH_FANOUT_DELAY_MS > 0) await sleep(DISPATCH_FANOUT_DELAY_MS);
  }
  return { sent, failed };
}

// On cap-hit, status='dispatch_failed' so the row stops being re-tried (the
// dispatch queue filters status != 'dispatch_failed') and shows up in the
// operator dashboard for manual review. Called ONLY for non-rate-limit
// failures (audit C1) — rate-limit failures leave the row pending. Note: we no
// longer rely on sms_sent_at as the queue sentinel (it conflated "sent" with
// "gave up" and stranded the dispatch_failed rows out of any requeue — audit
// C1); the status filter + dispatched_at IS NULL is the real gate. We still
// stamp sms_sent_at for backward-compat with any consumer that reads it, but it
// is NOT load-bearing for queueing.
async function failDispatch(violationId: string, currentAttempts: number, errMsg: string): Promise<void> {
  const newCount = currentAttempts + 1;
  if (newCount >= MAX_DISPATCH_ATTEMPTS) {
    const nowIso = new Date().toISOString();
    await db.from("alpr_violations")
      .update({
        dispatch_attempts: newCount,
        last_dispatch_error: errMsg,
        sms_sent_at: nowIso,  // legacy compat only; status='dispatch_failed' is the queue exclusion
        status: "dispatch_failed",
      })
      .eq("id", violationId);
    console.error(`dispatch_capped violation=${violationId} attempts=${newCount} err=${errMsg}`);
  } else {
    await db.from("alpr_violations")
      .update({ dispatch_attempts: newCount, last_dispatch_error: errMsg })
      .eq("id", violationId);
  }
}

async function createViolationAndDispatch(
  propertyId: string,
  plateText: string,
  entryPlateEventId: string,
  sessionId: string,
  expectedState: "grace" | "registered",
  violationType: string,
  opts: { beforeGoLive?: string; staleUnseen?: { unseen: { lastSeen: string; hours: number }; maxUnseenHours: number } } = {},
): Promise<boolean> {
  // Claim the session (conditional on its state), insert the violation, link
  // it (violation_id). No email here: dispatchPendingViolations sends pending
  // rows after DISPATCH_HOLD_MINUTES. Body in overstay_policy.ts
  // recordOverstayViolation, so it is under test. True when this call claimed.
  return await recordOverstayViolation(db, { propertyId, plateText, entryPlateEventId, sessionId, expectedState, violationType, ...opts });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
