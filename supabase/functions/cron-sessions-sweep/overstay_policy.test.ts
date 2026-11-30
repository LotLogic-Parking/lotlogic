import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { pausesFromRows, type PauseRead } from "../_shared/pause.ts";
import { fakeDb, type Row } from "./fake_db.ts";
import { overstayAction, pendingDecision, pendingDispatchCandidates, type OverstaySession, type PendingViolation } from "./pause_hold.ts";
import {
  APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS_DEFAULT, STALE_CHANNEL, apartmentOverstayMaxUnseenHours, closeExpiredSessions, ocrTwinViolation,
  overstayUnseen, propertyTypeOf, recordOverstayViolation, skipsCooldownHold,
} from "./overstay_policy.ts";

// recordOverstayViolation stamps its own timestamps with the wall clock, so
// these tests work relative to it.
const NOW = new Date();
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const HOURS = APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS_DEFAULT;
const NO_PAUSE: PauseRead = { ok: true, missing: false, ...pausesFromRows([], NOW, 24) };
const PASS_END = ago(1); // the pass ran out an hour ago (past the 5 min overstay grace)

const session = (id: string, plate: string, o: { type?: string; lastSeen?: string | null; entered?: string; pass?: string } = {}): Row => ({
  id, property_id: "pa", plate_text: plate, normalized_plate: plate, entry_plate_event_id: `e-${id}`, visitor_pass_id: o.pass ?? "pass1",
  exit_hinted_at: null, state: "registered", exited_at: null, violation_id: null,
  entered_at: o.entered ?? ago(80), last_detected_at: o.lastSeen === undefined ? ago(72) : o.lastSeen,
  properties: { property_type: o.type ?? "apartment", go_live_date: null },
});
const tables = (sessions: Row[], extra: Record<string, Row[]> = {}): Record<string, Row[]> => ({
  plate_sessions: sessions,
  visitor_passes: [{ id: "pass1", property_id: "pa", plate_text: "MFY7201", back_plate: null, valid_from: ago(80), valid_until: PASS_END, cancelled_at: null, status: "expired" }],
  resident_plates: [], alpr_violations: [], plate_holds: [], enforcement_pauses: [], ...extra,
});

// The database's column defaults on a new violation (the fake has none).
const stampDefaults = (db: ReturnType<typeof fakeDb>, t: Record<string, Row[]>) => {
  for (const v of t.alpr_violations) { v.created_at ??= new Date().toISOString(); v.dispatch_attempts ??= 0; v.dispatched_at ??= null; }
  return db;
};

// overstayExpiry's per-visit steps after the pass check, in index.ts's order
// (pinned against the source below): overstayAction, OCR twins, go-live,
// unseen, fire.
async function sweepOne(db: ReturnType<typeof fakeDb>, t: Record<string, Row[]>, s: Row): Promise<string> {
  const os = s as unknown as OverstaySession;
  const action = await overstayAction(db, NO_PAUSE, os, PASS_END, new Date());
  if (action.kind !== "fire" && action.kind !== "before_go_live") return action.kind;
  const twin = await ocrTwinViolation(db, os, PASS_END);
  if (twin === "unknown") return "hold";
  if (twin !== null) return "twin";
  const base = { propertyId: os.property_id, plateText: os.plate_text, entryPlateEventId: os.entry_plate_event_id, sessionId: os.id, expectedState: "registered" as const, violationType: "overstay" };
  if (action.kind === "before_go_live") { await recordOverstayViolation(db, { ...base, beforeGoLive: action.goLiveDate }); stampDefaults(db, t); return "before_go_live"; }
  const unseen = overstayUnseen({ propertyType: propertyTypeOf(os), lastDetectedAt: os.last_detected_at, enteredAt: os.entered_at, now: new Date(), maxUnseenHours: HOURS });
  if (unseen) { await recordOverstayViolation(db, { ...base, staleUnseen: { unseen, maxUnseenHours: HOURS } }); stampDefaults(db, t); return "unseen"; }
  await recordOverstayViolation(db, base);
  stampDefaults(db, t);
  return "fired";
}

// What dispatchPendingViolations would email ten minutes from now (past the 5 min hold).
async function wouldEmail(db: ReturnType<typeof fakeDb>): Promise<string[]> {
  const later = new Date(Date.now() + 10 * 60_000);
  const { rows, pauses } = await pendingDispatchCandidates(db, { now: later, cutoffIso: new Date(later.getTime() - 5 * 60_000).toISOString(), maxAttempts: 3, limit: 50, recentHours: 24 });
  const out: string[] = [];
  for (const v of rows) if ((await pendingDecision(db, v as PendingViolation, pauses, later)).kind === "send") out.push(v.id);
  return out;
}

Deno.test("unseen: an apartment car last seen 3 days ago is recorded dismissed on auto_missed_stale, linked to its visit, never pending, no tow email", async () => {
  const s = session("s1", "MFY7201", { lastSeen: ago(72) });
  const t = tables([s]);
  const db = fakeDb(t);
  assertEquals(await sweepOne(db, t, s), "unseen");
  assertEquals(t.alpr_violations.length, 1);
  const v = t.alpr_violations[0];
  assertEquals([v.status, v.action_taken, v.action_channel, v.violation_type, v.session_id], ["dismissed", "no_tow", STALE_CHANNEL, "overstay", "s1"]);
  // Born closed: the stand-down slot is pre-claimed (nothing was sent), as for a pre-go-live overstay.
  assertEquals([typeof v.resolved_at, typeof v.left_before_tow_email_sent_at, v.dispatched_at], ["string", "string", null]);
  assertEquals(String(v.notes).includes("not sent to the tow company"), true);
  // Claimed and linked the same way as a pending overstay, so closeExpired closes it.
  assertEquals([s.state, s.violation_id], ["expired", v.id]);
  assertEquals(await wouldEmail(db), []);
  // A second sweep writes nothing more (the visit is no longer registered).
  assertEquals(await recordOverstayViolation(db, { propertyId: "pa", plateText: "MFY7201", entryPlateEventId: "e-s1", sessionId: "s1", expectedState: "registered", violationType: "overstay" }), false);
  assertEquals(t.alpr_violations.length, 1);
});

Deno.test("unseen: an apartment car seen 30 min ago keeps today's behaviour: pending overstay and a tow email", async () => {
  const s = session("s1", "MFY7201", { lastSeen: ago(0.5) });
  const t = tables([s]);
  const db = fakeDb(t);
  assertEquals(await sweepOne(db, t, s), "fired");
  const v = t.alpr_violations[0];
  assertEquals([v.status, v.action_channel ?? null, v.session_id], ["pending", null, "s1"]);
  assertEquals([s.state, s.violation_id], ["expired", v.id]);
  assertEquals(await wouldEmail(db), [v.id as string]);
});

Deno.test("unseen: with no sighting after entry, entered_at counts (coalesce(last_detected_at, entered_at))", () => {
  const old = overstayUnseen({ propertyType: "apartment", lastDetectedAt: null, enteredAt: ago(72), now: NOW, maxUnseenHours: 6 });
  assertEquals(old?.lastSeen, ago(72));
  assertEquals(overstayUnseen({ propertyType: "apartment", lastDetectedAt: null, enteredAt: ago(2), now: NOW, maxUnseenHours: 6 }), null);
  // last_detected_at wins over an old entry.
  assertEquals(overstayUnseen({ propertyType: "apartment", lastDetectedAt: ago(1), enteredAt: ago(72), now: NOW, maxUnseenHours: 6 }), null);
  // The limit itself is still inside the window; a PostgREST "+00" timestamp parses.
  assertEquals(overstayUnseen({ propertyType: "apartment", lastDetectedAt: ago(6), enteredAt: ago(72), now: NOW, maxUnseenHours: 6 }), null);
  assertEquals(overstayUnseen({ propertyType: "apartment", lastDetectedAt: "2026-11-27 10:00:00+00", enteredAt: null, now: new Date("2026-11-30T10:00:00Z"), maxUnseenHours: 6 })?.hours, 72);
  // An unreadable sighting keeps today's behaviour.
  assertEquals(overstayUnseen({ propertyType: "apartment", lastDetectedAt: "junk", enteredAt: null, now: NOW, maxUnseenHours: 6 }), null);
});

Deno.test("unseen: truck plazas are unchanged, a car last seen 3 days ago still gets a pending overstay and a tow email", async () => {
  assertEquals(overstayUnseen({ propertyType: "truck_plaza", lastDetectedAt: ago(72), enteredAt: ago(80), now: NOW, maxUnseenHours: 6 }), null);
  assertEquals(overstayUnseen({ propertyType: null, lastDetectedAt: ago(72), enteredAt: ago(80), now: NOW, maxUnseenHours: 6 }), null);
  const s = session("s1", "TRK100", { type: "truck_plaza", lastSeen: ago(72) });
  const t = tables([s]);
  const db = fakeDb(t);
  assertEquals(await sweepOne(db, t, s), "fired");
  assertEquals(t.alpr_violations[0].status, "pending");
  assertEquals((await wouldEmail(db)).length, 1);
});

Deno.test("env: APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS junk or unset falls back to 6; a positive number is used", () => {
  for (const junk of [undefined, null, "", "  ", "abc", "-1", "0", "NaN", "Infinity", "6h"]) {
    assertEquals(apartmentOverstayMaxUnseenHours(junk), 6, String(junk));
  }
  assertEquals(apartmentOverstayMaxUnseenHours("12"), 12);
  assertEquals(apartmentOverstayMaxUnseenHours("1.5"), 1.5);
});

Deno.test("OCR twins: two open visits on one parking pass (MFY7201 / MFY201) give exactly one overstay, in either order", async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const twins = [session("s1", "MFY7201", { lastSeen: ago(0.5) }), session("s2", "MFY201", { lastSeen: ago(0.4) })];
    const t = tables(twins);
    const db = fakeDb(t);
    const results = [];
    for (const i of order) results.push(await sweepOne(db, t, twins[i]));
    assertEquals(results, ["fired", "twin"], order.join(">"));
    assertEquals(t.alpr_violations.length, 1, order.join(">"));
    assertEquals((await wouldEmail(db)).length, 1, order.join(">"));
    // The twin is left as it was (registered, no violation).
    const skipped = twins[order[1]];
    assertEquals([skipped.state, skipped.violation_id], ["registered", null]);
  }
});

Deno.test("OCR twins: still one after the first twin's violation is resolved and its visit closed", async () => {
  const twins = [session("s1", "MFY7201", { lastSeen: ago(0.5) }), session("s2", "MFY201", { lastSeen: ago(0.4) })];
  const t = tables(twins);
  const db = fakeDb(t);
  assertEquals(await sweepOne(db, t, twins[0]), "fired");
  Object.assign(t.alpr_violations[0], { status: "resolved", tow_confirmed_at: new Date().toISOString() });
  assertEquals(await closeExpiredSessions(db, { cooldownHours: 24 }), 1);
  assertEquals(twins[0].state, "closed_post_violation");
  assertEquals(await sweepOne(db, t, twins[1]), "twin");
  assertEquals(t.alpr_violations.length, 1);
});

Deno.test("OCR twins: an unseen apartment pair is recorded once too", async () => {
  const twins = [session("s1", "MFY7201"), session("s2", "MFY201")];
  const t = tables(twins);
  const db = fakeDb(t);
  assertEquals([await sweepOne(db, t, twins[0]), await sweepOne(db, t, twins[1])], ["unseen", "twin"]);
  assertEquals(t.alpr_violations.length, 1);
});

Deno.test("OCR twins: a violation from before this pass's end (another pass's, re-pointed) is not a twin; a failed read holds", async () => {
  const s1 = session("s1", "MFY7201", { lastSeen: ago(0.5) });
  const s2 = { ...session("s2", "MFY7201", { lastSeen: ago(0.5) }), violation_id: "old" };
  const t = tables([s1, s2], { alpr_violations: [{ id: "old", status: "dismissed", action_channel: "auto_registered", created_at: ago(30) }] });
  const db = fakeDb(t);
  assertEquals(await ocrTwinViolation(db, s1 as unknown as OverstaySession, PASS_END), null);
  // Another pass entirely is never a twin.
  const t2 = tables([s1, { ...session("s3", "MFY7201", { pass: "pass9" }), violation_id: "v9" }], { alpr_violations: [{ id: "v9", created_at: new Date().toISOString() }] });
  assertEquals(await ocrTwinViolation(fakeDb(t2), s1 as unknown as OverstaySession, PASS_END), null);
  const failing = fakeDb(tables([s1, s2]), { failReads: ["plate_sessions"] });
  assertEquals(await ocrTwinViolation(failing, s1 as unknown as OverstaySession, PASS_END), "unknown");
});

Deno.test("closeExpired: after an auto_missed_stale overstay the visit closes and no plate_holds row is written; other dismissals keep the 24 h hold", async () => {
  const s = session("s1", "MFY7201", { lastSeen: ago(72) });
  const t = tables([s]);
  const db = fakeDb(t);
  assertEquals(await sweepOne(db, t, s), "unseen");
  assertEquals(await closeExpiredSessions(db, { cooldownHours: 24 }), 1);
  assertEquals([s.state, s.exited_at], ["closed_clean", ago(72)]);
  assertEquals(t.plate_holds, []);

  // Unchanged: a dismissed overstay on any other channel still gets its hold; a boot dispatch still does not.
  const other = (id: string): Row => ({ ...session(id, `P${id}`, { lastSeen: ago(1) }), state: "expired", violation_id: `v-${id}` });
  const t2 = tables([other("a"), other("b")], {
    alpr_violations: [
      { id: "v-a", status: "dismissed", tow_confirmed_at: null, action_channel: "auto_left_before_tow" },
      { id: "v-b", status: "dismissed", tow_confirmed_at: null, action_channel: "boot_sms" },
    ],
  });
  assertEquals(await closeExpiredSessions(fakeDb(t2), { cooldownHours: 24 }), 2);
  assertEquals(t2.plate_holds.map(h => [h.source_session_id, h.reason]), [["a", "post_visit_cooldown"]]);
  assertEquals([skipsCooldownHold(STALE_CHANNEL), skipsCooldownHold("boot_sms"), skipsCooldownHold("auto_left_before_tow"), skipsCooldownHold(null)], [true, true, false, false]);
});

Deno.test("closeExpired: an unresolved (pending) overstay keeps its visit open, as before", async () => {
  const s = session("s1", "MFY7201", { lastSeen: ago(0.5) });
  const t = tables([s]);
  const db = fakeDb(t);
  await sweepOne(db, t, s);
  assertEquals(await closeExpiredSessions(db, { cooldownHours: 24 }), 0);
  assertEquals([s.state, t.plate_holds.length], ["expired", 0]);
});

Deno.test("wiring: overstayExpiry checks OCR twins after the hold and before any violation is written, and writes unseen apartment overstays born closed before the fire", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const body = src.slice(src.indexOf("async function overstayExpiry("), src.indexOf("async function closeRegistered("));
  const hold = body.indexOf('action.kind === "hold"');
  const twin = body.indexOf("await ocrTwinViolation(db, s, pass.valid_until)");
  const goLive = body.indexOf('action.kind === "before_go_live"');
  const firstWrite = body.indexOf("createViolationAndDispatch(");
  assertEquals(hold > 0 && hold < twin && twin < goLive && twin < firstWrite, true);
  assertEquals(/twin === "unknown"\) \{\s*held\+\+;/.test(body), true);
  const unseen = body.indexOf("const unseen = overstayUnseen(");
  const staleWrite = body.indexOf("staleUnseen: { unseen, maxUnseenHours: APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS }");
  const fire = body.lastIndexOf('createViolationAndDispatch(s.property_id, s.plate_text, s.entry_plate_event_id, s.id, "registered", "overstay");');
  assertEquals(goLive < unseen && unseen < staleWrite && staleWrite < fire, true);
  assertEquals(src.includes('apartmentOverstayMaxUnseenHours(Deno.env.get("APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS"))'), true);
  assertEquals(/async function closeExpired\(\): Promise<number> \{\s*return await closeExpiredSessions\(db, \{ cooldownHours: COOLDOWN_HOURS \}\);/.test(src), true);
  assertEquals(/return await recordOverstayViolation\(db, \{ propertyId, plateText, entryPlateEventId, sessionId, expectedState, violationType, \.\.\.opts \}\);/.test(src), true);
});
