import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { pausesFromRows, type PauseRead } from "../_shared/pause.ts";
import { fakeDb, type Row } from "./fake_db.ts";
import { closeStaleRenewalSession, overstayAction, pendingDecision, pendingDispatchCandidates, type OverstaySession, type PendingViolation } from "./pause_hold.ts";
import {
  APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS_DEFAULT, STALE_CHANNEL, apartmentOverstayMaxUnseenHours, closeExpiredSessions, dismissUnseenAtSend, fresherOpenTwin,
  ocrTwinViolation, overstayUnseen, propertyTypeOf, readOcrTwins, recordOverstayViolation, skipsCooldownHold,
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

// The database's column defaults on a new violation (the fake has none), and
// the properties embed the dispatch queue reads (from the violation's visit).
const stampDefaults = (db: ReturnType<typeof fakeDb>, t: Record<string, Row[]>) => {
  for (const v of t.alpr_violations) {
    v.created_at ??= new Date().toISOString(); v.dispatch_attempts ??= 0; v.dispatched_at ??= null;
    v.properties ??= (t.plate_sessions.find(s => s.id === v.session_id)?.properties as Row | undefined) ?? null;
  }
  return db;
};

// overstayExpiry's per-visit steps after the pass check, in index.ts's order
// (pinned against the source below): overstayAction, OCR twins (read, then
// close a twin / wait for a fresher one), go-live, unseen, fire.
async function sweepOne(db: ReturnType<typeof fakeDb>, t: Record<string, Row[]>, s: Row): Promise<string> {
  const os = s as unknown as OverstaySession;
  const action = await overstayAction(db, NO_PAUSE, os, PASS_END, new Date());
  if (action.kind !== "fire" && action.kind !== "before_go_live") return action.kind;
  const twins = await readOcrTwins(db, os, PASS_END);
  if (twins === "unknown") return "hold";
  const unseen = overstayUnseen({ propertyType: propertyTypeOf(os), lastDetectedAt: os.last_detected_at, enteredAt: os.entered_at, now: new Date(), maxUnseenHours: HOURS });
  if (ocrTwinViolation(twins, unseen) !== null) return (await closeStaleRenewalSession(db, os, new Date(), "ocr_twin")) ? "twin" : "twin_not_closed";
  if (fresherOpenTwin(twins, os)) return "wait";
  const base = { propertyId: os.property_id, plateText: os.plate_text, entryPlateEventId: os.entry_plate_event_id, sessionId: os.id, expectedState: "registered" as const, violationType: "overstay" };
  if (action.kind === "before_go_live") { await recordOverstayViolation(db, { ...base, beforeGoLive: action.goLiveDate }); stampDefaults(db, t); return "before_go_live"; }
  if (unseen) { await recordOverstayViolation(db, { ...base, staleUnseen: { unseen, maxUnseenHours: HOURS } }); stampDefaults(db, t); return "unseen"; }
  await recordOverstayViolation(db, base);
  stampDefaults(db, t);
  return "fired";
}

// One overstayExpiry tick: every registered, open visit in table order (overstayCandidates has no ORDER BY).
async function sweepTick(db: ReturnType<typeof fakeDb>, t: Record<string, Row[]>, order: Row[]): Promise<string[]> {
  const out: string[] = [];
  for (const s of order) if (s.state === "registered" && s.exited_at == null) out.push(`${s.id}:${await sweepOne(db, t, s)}`);
  return out;
}

// What dispatchPendingViolations would email ten minutes from now (past the 5 min hold).
async function wouldEmail(db: ReturnType<typeof fakeDb>, at = new Date(Date.now() + 10 * 60_000)): Promise<string[]> {
  const { rows, pauses } = await pendingDispatchCandidates(db, { now: at, cutoffIso: new Date(at.getTime() - 5 * 60_000).toISOString(), maxAttempts: 3, limit: 50, recentHours: 24 });
  const out: string[] = [];
  for (const v of rows) if ((await pendingDecision(db, v as PendingViolation, pauses, at, { maxUnseenHours: HOURS })).kind === "send") out.push(v.id);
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

Deno.test("OCR twins: two open visits on one parking pass (MFY7201 / MFY201) give exactly one overstay, in either order, and the other visit is closed", async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const tag = order.join(">");
    // MFY201 was read last (24 min ago), so it carries the overstay whichever row comes first.
    const twins = [session("s1", "MFY7201", { lastSeen: ago(0.5) }), session("s2", "MFY201", { lastSeen: ago(0.4) })];
    const t = tables(twins);
    const db = fakeDb(t);
    const rows = order.map(i => twins[i]);
    const tick1 = await sweepTick(db, t, rows);
    assertEquals(tick1, order[0] === 0 ? ["s1:wait", "s2:fired"] : ["s2:fired", "s1:twin"], tag);
    const tick2 = await sweepTick(db, t, rows);
    assertEquals(tick2, order[0] === 0 ? ["s1:twin"] : [], tag);
    assertEquals(await sweepTick(db, t, rows), [], tag); // nothing left to pick up: no reads spent on it every tick
    assertEquals(t.alpr_violations.length, 1, tag);
    assertEquals(t.alpr_violations[0].session_id, "s2", tag);
    assertEquals((await wouldEmail(db)).length, 1, tag);
    // The misread visit is closed at its last sighting: no hold, its pass untouched.
    assertEquals([twins[0].state, twins[0].exited_at, twins[0].violation_id], ["closed_clean", ago(0.5), null], tag);
    assertEquals([t.plate_holds.length, t.visitor_passes[0].cancelled_at], [0, null], tag);
  }
});

Deno.test("OCR twins: one last seen 3 days ago and one 30 min ago give a pending overstay and a tow email, in either order", async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const tag = order.join(">");
    const twins = [session("s1", "MFY7201", { lastSeen: ago(72) }), session("s2", "MFY201", { lastSeen: ago(0.5) })];
    const t = tables(twins);
    const db = fakeDb(t);
    const rows = order.map(i => twins[i]);
    await sweepTick(db, t, rows);
    await sweepTick(db, t, rows);
    assertEquals(t.alpr_violations.length, 1, tag);
    const v = t.alpr_violations[0];
    assertEquals([v.status, v.action_channel ?? null, v.session_id], ["pending", null, "s2"], tag);
    assertEquals(await wouldEmail(db), [v.id as string], tag);
    assertEquals([twins[0].state, twins[0].exited_at], ["closed_clean", ago(72)], tag);
  }
});

Deno.test("OCR twins: once one carries the overstay, deleting its violation from the dashboard fires nothing on the other", async () => {
  const twins = [session("s1", "MFY7201", { lastSeen: ago(0.4) }), session("s2", "MFY201", { lastSeen: ago(72) })];
  const t = tables(twins);
  const db = fakeDb(t);
  assertEquals(await sweepTick(db, t, twins), ["s1:fired", "s2:twin"]);
  // The office deletes the violation; ON DELETE SET NULL clears the back-reference.
  t.alpr_violations.length = 0;
  twins[0].violation_id = null;
  // A later read of MFY201 lands nowhere: its visit is closed.
  assertEquals(await sweepTick(db, t, twins), []);
  assertEquals(t.alpr_violations.length, 0);
  assertEquals(await closeExpiredSessions(db, { cooldownHours: 24 }), 1); // the orphaned visit closes as before
});

Deno.test("OCR twins: still one after the first twin's violation is resolved and its visit closed", async () => {
  const twins = [session("s1", "MFY7201", { lastSeen: ago(0.4) }), session("s2", "MFY201", { lastSeen: ago(0.5) })];
  const t = tables(twins);
  const db = fakeDb(t);
  assertEquals(await sweepOne(db, t, twins[0]), "fired");
  Object.assign(t.alpr_violations[0], { status: "resolved", tow_confirmed_at: new Date().toISOString() });
  assertEquals(await closeExpiredSessions(db, { cooldownHours: 24 }), 1);
  assertEquals(twins[0].state, "closed_post_violation");
  assertEquals(await sweepOne(db, t, twins[1]), "twin");
  assertEquals([twins[1].state, t.alpr_violations.length], ["closed_clean", 1]);
});

Deno.test("OCR twins: an unseen apartment pair is recorded once too (equal sightings: lowest id wins)", async () => {
  const twins = [session("s1", "MFY7201"), session("s2", "MFY201")];
  const t = tables(twins);
  const db = fakeDb(t);
  assertEquals(await sweepTick(db, t, [twins[1], twins[0]]), ["s2:wait", "s1:unseen"]);
  assertEquals(await sweepTick(db, t, twins), ["s2:twin"]);
  assertEquals(t.alpr_violations.length, 1);
  assertEquals(t.alpr_violations[0].session_id, "s1");
});

Deno.test("OCR twins: a twin recorded on auto_missed_stale does not count while this visit was seen inside the window", async () => {
  const closed = { ...session("s1", "MFY7201"), state: "closed_clean", exited_at: ago(72), violation_id: "vs" };
  const stale = { id: "vs", status: "dismissed", action_channel: STALE_CHANNEL, created_at: ago(0.5) };
  const fresh = session("s2", "MFY201", { lastSeen: ago(0.2) });
  const t = tables([closed, fresh], { alpr_violations: [stale] });
  const db = fakeDb(t);
  assertEquals(await sweepOne(db, t, fresh), "fired");
  assertEquals(await wouldEmail(db), [t.alpr_violations[1].id as string]);
  // Not seen either: it is a twin of the recorded one, closed, nothing more written.
  const unseenTwin = session("s3", "MFY201", { lastSeen: ago(50) });
  const t2 = tables([{ ...closed }, unseenTwin], { alpr_violations: [{ ...stale }] });
  assertEquals(await sweepOne(fakeDb(t2), t2, unseenTwin), "twin");
  assertEquals(t2.alpr_violations.length, 1);
});

Deno.test("OCR twins: a twin another tick has just claimed (expired, violation not linked yet) still wins, so overlapping ticks write one overstay", async () => {
  const claimed = { ...session("s1", "MFY7201", { lastSeen: ago(0.4) }), state: "expired" };
  const other = session("s2", "MFY201", { lastSeen: ago(0.5) });
  const t = tables([claimed, other]);
  assertEquals(await sweepOne(fakeDb(t), t, other), "wait");
  assertEquals(t.alpr_violations.length, 0);
  // A visit re-pointed to a resident plate keeps its old pass id; it never carries an overstay, so nothing waits for it.
  const resident = { ...session("s0", "MFY7201", { lastSeen: ago(0.1) }), state: "resident" };
  assertEquals(fresherOpenTwin({ visits: [resident as never], violations: [] }, other as never), null);
});

Deno.test("OCR twins: a violation from before this pass's end (another pass's, re-pointed) is not a twin; a failed read holds", async () => {
  const s1 = session("s1", "MFY7201", { lastSeen: ago(0.5) });
  const s2 = { ...session("s2", "MFY7201", { lastSeen: ago(0.5) }), violation_id: "old" };
  const t = tables([s1, s2], { alpr_violations: [{ id: "old", status: "dismissed", action_channel: "auto_registered", created_at: ago(30) }] });
  const db = fakeDb(t);
  const twins = await readOcrTwins(db, s1 as unknown as OverstaySession, PASS_END);
  if (twins === "unknown") throw new Error("read failed");
  assertEquals([twins.violations, ocrTwinViolation(twins, null)], [[], null]);
  // Another pass entirely is never a twin.
  const t2 = tables([s1, { ...session("s3", "MFY7201", { pass: "pass9" }), violation_id: "v9" }], { alpr_violations: [{ id: "v9", created_at: new Date().toISOString() }] });
  const other = await readOcrTwins(fakeDb(t2), s1 as unknown as OverstaySession, PASS_END);
  assertEquals(other === "unknown" ? "unknown" : [other.visits.length, other.violations.length], [0, 0]);
  assertEquals(await readOcrTwins(fakeDb(tables([s1, s2]), { failReads: ["plate_sessions"] }), s1 as unknown as OverstaySession, PASS_END), "unknown");
  assertEquals(await readOcrTwins(fakeDb(tables([s1, s2], { alpr_violations: [] }), { failReads: ["alpr_violations"] }), s1 as unknown as OverstaySession, PASS_END), "unknown");
});

Deno.test("send time: an apartment overstay a pause held, whose car nobody has seen for 6 h by then, is closed on auto_missed_stale, not emailed", async () => {
  // Pause at pa from 50 h ago until 10 min ago; the overstay was written 49 h ago, when the car had been seen 30 min before.
  const pause = { id: "pz", property_id: "pa", starts_at: ago(50), ends_at: ago(1 / 6), ended_early_at: null, cancelled_at: null, reason: null };
  const s = { ...session("s1", "MFY7201", { lastSeen: ago(49.5) }), state: "expired", violation_id: "v1" };
  const v = { id: "v1", property_id: "pa", session_id: "s1", violation_type: "overstay", status: "pending", created_at: ago(49), dispatch_attempts: 0, dispatched_at: null, left_before_tow_at: null, properties: { property_type: "apartment", go_live_date: null } };
  const t = tables([s], { alpr_violations: [v], enforcement_pauses: [pause] });
  const db = fakeDb(t);
  const now = new Date();
  const { rows, pauses } = await pendingDispatchCandidates(db, { now, cutoffIso: new Date(now.getTime() - 5 * 60_000).toISOString(), maxAttempts: 3, limit: 50, recentHours: 24 });
  assertEquals(rows.map(r => r.id), ["v1"]);
  const d = await pendingDecision(db, rows[0], pauses, now, { maxUnseenHours: HOURS });
  assertEquals(d.kind, "unseen");
  if (d.kind !== "unseen") return;
  assertEquals(await dismissUnseenAtSend(db, rows[0], d.unseen, HOURS, now), "closed");
  assertEquals([v.status, (v as Row).action_channel, (v as Row).action_taken, v.dispatched_at], ["dismissed", STALE_CHANNEL, "no_tow", null]);
  assertEquals(await wouldEmail(db), []);
  // Already sent by someone else in between: left alone.
  assertEquals(await dismissUnseenAtSend(fakeDb({ alpr_violations: [{ ...v, status: "dispatched", dispatched_at: ago(0) }] }), rows[0], d.unseen, HOURS, now), "not_pending");
  // closeExpired then closes the visit with no 24 h hold.
  assertEquals(await closeExpiredSessions(db, { cooldownHours: 24 }), 1);
  assertEquals([s.state, t.plate_holds.length], ["closed_clean", 0]);
});

Deno.test("send time: a retried row is checked again; a car seen inside the window and truck plazas still send", async () => {
  const row = (id: string, sessionId: string | null, type: string) => ({ id, property_id: "pa", session_id: sessionId, violation_type: "overstay", status: "pending", created_at: ago(9), dispatch_attempts: 1, dispatched_at: null, left_before_tow_at: null, properties: { property_type: type, go_live_date: null } });
  const t = tables([
    { ...session("old", "AAA111", { lastSeen: ago(9.5) }), state: "expired" },
    { ...session("seen", "BBB222", { lastSeen: ago(0.2) }), state: "expired" },
    { ...session("trk", "CCC333", { lastSeen: ago(9.5), type: "truck_plaza" }), state: "expired" },
  ], { alpr_violations: [row("v-old", "old", "apartment"), row("v-seen", "seen", "apartment"), row("v-trk", "trk", "truck_plaza"), row("v-none", null, "truck_plaza")] });
  assertEquals(await wouldEmail(fakeDb(t)), ["v-seen", "v-trk", "v-none"]);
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
  const read = body.indexOf("const twins = await readOcrTwins(db, s, pass.valid_until);");
  const unseen = body.indexOf("const unseen = overstayUnseen(");
  const twin = body.indexOf("const twin = ocrTwinViolation(twins, unseen);");
  const close = body.indexOf('if (await closeStaleRenewalSession(db, s, new Date(), "ocr_twin"))');
  const wait = body.indexOf("const fresher = fresherOpenTwin(twins, s);");
  const goLive = body.indexOf('action.kind === "before_go_live"');
  const firstWrite = body.indexOf("createViolationAndDispatch(");
  assertEquals(hold > 0 && hold < read && read < unseen && unseen < twin && twin < close && close < wait && wait < goLive && wait < firstWrite, true);
  assertEquals(/twins === "unknown"\) \{\s*held\+\+;/.test(body), true);
  assertEquals(/fresherOpenTwin\(twins, s\);\s*if \(fresher\) \{\s*console\.log\([^;]*\);\s*continue;\s*\}/.test(body), true);
  const staleWrite = body.indexOf("staleUnseen: { unseen, maxUnseenHours: APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS }");
  const fire = body.lastIndexOf('createViolationAndDispatch(s.property_id, s.plate_text, s.entry_plate_event_id, s.id, "registered", "overstay");');
  assertEquals(goLive < staleWrite && staleWrite < fire, true);
  // The dispatch queue checks the unseen rule again at send time, before any send, and never falls through to it.
  const dispatch = src.slice(src.indexOf("async function dispatchPendingViolations("));
  assertEquals(dispatch.includes("pendingDecision(db, v, pauses, new Date(), { maxUnseenHours: APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS })"), true);
  assertEquals(/decision\.kind === "unseen"\) \{\s*\/\/[^\n]*\n\s*const r = await dismissUnseenAtSend\(db, v, decision\.unseen, APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS, new Date\(\)\);[\s\S]*?continue;\s*\}/.test(dispatch), true);
  assertEquals(dispatch.indexOf('decision.kind === "unseen"') < dispatch.indexOf("tow-dispatch-email`"), true);
  assertEquals(src.includes('apartmentOverstayMaxUnseenHours(Deno.env.get("APARTMENT_OVERSTAY_MAX_UNSEEN_HOURS"))'), true);
  assertEquals(/async function closeExpired\(\): Promise<number> \{\s*return await closeExpiredSessions\(db, \{ cooldownHours: COOLDOWN_HOURS \}\);/.test(src), true);
  assertEquals(/return await recordOverstayViolation\(db, \{ propertyId, plateText, entryPlateEventId, sessionId, expectedState, violationType, \.\.\.opts \}\);/.test(src), true);
});
