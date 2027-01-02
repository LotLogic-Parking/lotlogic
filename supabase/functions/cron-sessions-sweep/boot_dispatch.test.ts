import { assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { excludePaused, heldThroughPause, pausesFromRows, type PauseRead } from "../_shared/pause.ts";
import {
  BOOT_MAX_AGE_MINUTES_DEFAULT, BOOT_MAX_LATE_MINUTES_DEFAULT, bootDispatch, bootMessage, heldByPause, bootRegistrations, bootStandDowns, findCoveringPass, liveForSession, normalizePhone, parsePhoneList, parsePropertyIdList,
  pastDispatchWindow, shortId, standDownMessage, startOfDayET, todayET, visitsWithExitRead,
} from "./boot_dispatch.ts";

Deno.test("phones: normalised to E.164, de-duplicated, junk dropped", () => {
  assertEquals(normalizePhone("(971) 295-7521"), "+19712957521");
  assertEquals(normalizePhone("19712957521"), "+19712957521");
  assertEquals(normalizePhone("+19712957521"), "+19712957521");
  assertEquals(normalizePhone("12345"), null);
  assertEquals(parsePhoneList(" +19712957521, 971-295-7521 ,704-555-0100,,x"), ["+19712957521", "+17045550100"]);
  assertEquals(parsePhoneList(undefined), []);
});

Deno.test("shortId is the 12-hex reply id the backend webhook matches", () => {
  assertEquals(shortId("3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b"), "3F2A9C1E8B7D");
});

Deno.test("messages: boot text carries property, plate, time, address and both reply codes; stand-down names the reason", () => {
  const b = bootMessage({ propertyName: "Mayfield Memorial Apartments", address: "4912 Daybreak Dr", plate: "ABC1234",
    enteredAt: "2026-11-11T20:12:00Z", minutesHere: 11, violationId: "3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b" });
  assertMatch(b, /^LotLogic: \[BOOT\] Mayfield Memorial Apartments\n/);
  assertMatch(b, /Plate ABC1234\n/);
  assertMatch(b, /In since 3:12 PM \(11m\)\. No parking pass\./);
  assertMatch(b, /4912 Daybreak Dr/);
  assertMatch(b, /Do not boot before 3:27 PM\. Check it is still there and still unregistered\./);
  assertMatch(b, /Reply DONE-3F2A9C1E8B7D when booted, GONE-3F2A9C1E8B7D if it left\./);
  const s = standDownMessage({ propertyName: "Mayfield", address: null, plate: "ABC1234", violationId: "3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b", reason: "left", at: "2026-11-11T20:30:00Z" });
  assertMatch(s, /^LotLogic: \[STAND DOWN\] Mayfield\nPlate ABC1234 was seen leaving at 3:30 PM\. Do not boot\.\nRef 3F2A9C1E8B7D$/);
  const r = standDownMessage({ propertyName: "Mayfield", address: null, plate: "ABC1234", violationId: "x", reason: "registered", at: "2026-11-11T20:24:00Z" });
  assertMatch(r, /registered a parking pass at 3:24 PM/);
});

Deno.test("pastDispatchWindow", () => {
  const now = new Date("2026-11-11T20:22:00Z");
  assertEquals(pastDispatchWindow("2026-11-11T20:12:00Z", now, 10), true);
  assertEquals(pastDispatchWindow("2026-11-11T20:12:01Z", now, 10), false);
  assertEquals(pastDispatchWindow("bad", now, 10), false);
});

import { fakeDb, type Row } from "./fake_db.ts";

const NOW = new Date("2026-11-11T20:23:00Z");
// Live since Nov 1 (Eastern): every fixture below is past its go-live.
const APT = { property_type: "apartment", name: "Mayfield Memorial Apartments", address: "4912 Daybreak Dr", go_live_date: "2026-11-01" };

Deno.test("bootDispatch: a grace session past 10 min at an apartment is claimed, recorded as a boot dispatch, and texted with the photo", async () => {
  const sessions = [
    { id: "s1", property_id: "p1", normalized_plate: "ABC1234", plate_text: "ABC1234", entered_at: "2026-11-11T20:12:00Z", entry_plate_event_id: "e1", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: APT },
    { id: "s2", property_id: "p1", normalized_plate: "NEW111", plate_text: "NEW111", entered_at: "2026-11-11T20:20:00Z", entry_plate_event_id: "e2", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: APT },
    { id: "s3", property_id: "pz", normalized_plate: "TRK999", plate_text: "TRK999", entered_at: "2026-11-11T19:00:00Z", entry_plate_event_id: "e3", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: { property_type: "truck_plaza", name: "Plaza", address: null } },
  ];
  const cams = [{ property_id: "p1", active: true, orientation: "exit", exit_order: 2 }, { property_id: "pz", active: true, orientation: "entry", exit_order: null }];
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: [{ id: "e1", image_url: "https://r2/x.jpg" }], alpr_cameras: cams };
  const sent: Array<{ to: string; body: string; media: string[] }> = [];
  const out = await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521", "+17045550100"], twilio: null, now: NOW,
    send: async (to, body, media) => { sent.push({ to, body, media }); return { ok: true, status: 201 }; } });
  assertEquals(out, { dispatched: 1, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(sessions[0].state, "expired");
  assertEquals(sessions[1].state, "grace");
  assertEquals(sessions[2].state, "grace");
  assertEquals(tables.alpr_violations.length, 1);
  const v = tables.alpr_violations[0];
  assertEquals([v.status, v.violation_type, v.action_channel, v.session_id], ["dispatched", "unregistered", "boot_sms", "s1"]);
  assertEquals(typeof v.dispatched_at, "string");
  assertEquals(sessions[0].violation_id, v.id);
  assertEquals(sent.length, 2);
  assertEquals(sent[0].media, ["https://r2/x.jpg"]);
  assertMatch(sent[0].body, /\[BOOT\] Mayfield Memorial Apartments\nPlate ABC1234/);
});

Deno.test("bootDispatch: no phones configured means nothing happens; a failed text marks dispatch_failed, never the partner path", async () => {
  const sessions = [{ id: "s1", property_id: "p1", normalized_plate: "ABC1234", plate_text: "ABC1234", entered_at: "2026-11-11T20:00:00Z", entry_plate_event_id: "e1", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: APT }];
  const off = await bootDispatch({ db: fakeDb({ plate_sessions: sessions, alpr_violations: [], plate_events: [], alpr_cameras: [] }), phones: [], twilio: null, now: NOW });
  assertEquals(off, { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(sessions[0].state, "grace");
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: [] as Row[], alpr_cameras: [{ property_id: "p1", active: true, orientation: "exit", exit_order: null }] };
  const out = await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: NOW, send: async () => ({ ok: false, status: 401, error: "auth" }) });
  assertEquals(out, { dispatched: 0, failed: 1, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(tables.alpr_violations[0].status, "dispatch_failed");
  assertEquals(typeof tables.alpr_violations[0].dispatched_at, "string"); // still never NULL: dispatchPendingViolations skips it
});

Deno.test("bootRegistrations: a dispatched car that now holds a pass goes back to registered and the drivers are stood down", async () => {
  const sessions = [{ id: "s1", property_id: "p1", normalized_plate: "ABC1234", exited_at: null, state: "expired" }];
  const violations = [{ id: "v1", session_id: "s1", property_id: "p1", plate_text: "ABC1234", status: "dispatched", action_channel: "boot_sms", left_before_tow_email_sent_at: null, left_before_tow_at: null, plate_sessions: sessions[0], properties: { name: "Mayfield", address: null } }];
  const passes = [{ id: "pass1", property_id: "p1", plate_text: "abc-1234", valid_from: "2026-11-11T20:00:00Z", valid_until: "2026-11-12T20:00:00Z", cancelled_at: null, status: "active" }];
  const sent: string[] = [];
  const n = await bootRegistrations({ db: fakeDb({ plate_sessions: sessions, alpr_violations: violations, visitor_passes: passes, resident_plates: [] }), phones: ["+19712957521"], twilio: null, now: NOW,
    send: async (_to, body) => { sent.push(body); return { ok: true, status: 201 }; } });
  assertEquals(n, 1);
  assertEquals(sessions[0].state, "registered");
  assertEquals((sessions[0] as Row).visitor_pass_id, "pass1");
  assertEquals([violations[0].status, (violations[0] as Row).action_taken], ["dismissed", "no_tow"]);
  assertEquals(typeof violations[0].left_before_tow_email_sent_at, "string");
  assertMatch(sent[0], /\[STAND DOWN\] Mayfield\nPlate ABC1234 registered a parking pass/);
});

Deno.test("bootStandDowns: a dispatched car seen leaving (either exit path) gets one stand-down and is dismissed", async () => {
  const left = { id: "s1", normalized_plate: "ABC1234", exited_at: null, state: "closed_post_violation" };
  const repass = { id: "s2", normalized_plate: "XYZ789", exited_at: "2026-11-11T20:21:00Z", state: "expired" };
  const still = { id: "s3", normalized_plate: "QQQ111", exited_at: null, state: "expired" };
  const violations = [
    { id: "v1", session_id: "s1", property_id: "p1", plate_text: "ABC1234", status: "dispatched", action_channel: "boot_sms", left_before_tow_email_sent_at: null, left_before_tow_at: "2026-11-11T20:20:00Z", dispatched_at: "2026-11-11T20:10:00Z", plate_sessions: left, properties: { name: "Mayfield", address: null } },
    { id: "v2", session_id: "s2", property_id: "p1", plate_text: "XYZ789", status: "dispatched", action_channel: "boot_sms", left_before_tow_email_sent_at: null, left_before_tow_at: null, plate_sessions: repass, properties: { name: "Mayfield", address: null } },
    { id: "v3", session_id: "s3", property_id: "p1", plate_text: "QQQ111", status: "dispatched", action_channel: "boot_sms", left_before_tow_email_sent_at: null, left_before_tow_at: null, plate_sessions: still, properties: { name: "Mayfield", address: null } },
  ];
  const sent: string[] = [];
  const n = await bootStandDowns({ db: fakeDb({ alpr_violations: violations }), phones: ["+19712957521"], twilio: null, now: NOW,
    send: async (_to, body) => { sent.push(body); return { ok: true, status: 201 }; } });
  assertEquals(n, { stood_down: 2, stale: 0 });
  assertEquals(violations.map(v => v.status), ["dismissed", "dismissed", "dispatched"]);
  assertEquals(sent.length, 2);
  assertMatch(sent[0], /ABC1234 was seen leaving at 3:20 PM/);
  assertMatch(sent[1], /XYZ789 was seen leaving at 3:21 PM/);
});

Deno.test("bootDispatch: a property with no exit-facing camera never dispatches (the car could leave unseen)", async () => {
  const sessions = [{ id: "s1", property_id: "p1", normalized_plate: "ABC1234", plate_text: "ABC1234", entered_at: "2026-11-11T20:00:00Z", entry_plate_event_id: "e1", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: APT }];
  const out = await bootDispatch({ db: fakeDb({ plate_sessions: sessions, alpr_violations: [], plate_events: [], alpr_cameras: [{ property_id: "p1", active: true, orientation: "entry", exit_order: null }] }), phones: ["+19712957521"], twilio: null, now: NOW, send: async () => ({ ok: true, status: 201 }) });
  assertEquals(out, { dispatched: 0, failed: 0, skipped_no_exit_camera: 1, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(sessions[0].state, "grace");
});

Deno.test("bootStandDowns: a dispatch with no reply goes stale after the window and is dismissed without a text", async () => {
  const violations = [{ id: "v1", session_id: "s1", property_id: "p1", plate_text: "ABC1234", status: "dispatched", action_channel: "boot_sms", left_before_tow_email_sent_at: null, left_before_tow_at: null, dispatched_at: "2026-11-11T13:00:00Z", plate_sessions: { id: "s1", normalized_plate: "ABC1234", exited_at: null, state: "expired" }, properties: { name: "Mayfield", address: null } }];
  const sent: string[] = [];
  const n = await bootStandDowns({ db: fakeDb({ alpr_violations: violations }), phones: ["+19712957521"], twilio: null, now: NOW, staleHours: 6,
    send: async (_to, body) => { sent.push(body); return { ok: true, status: 201 }; } });
  assertEquals(n, { stood_down: 0, stale: 1 });
  assertEquals(violations[0].status, "dismissed");
  assertEquals(sent.length, 0);
});

Deno.test("bootRegistrations: a resident plate one confusable character off still cancels the dispatch", async () => {
  const sessions = [{ id: "s1", property_id: "p1", normalized_plate: "ABC1Z3", exited_at: null, state: "expired" }];
  const violations = [{ id: "v1", session_id: "s1", property_id: "p1", plate_text: "ABC1Z3", status: "dispatched", action_channel: "boot_sms", left_before_tow_email_sent_at: null, left_before_tow_at: null, dispatched_at: "2026-11-11T20:13:00Z", plate_sessions: sessions[0], properties: { name: "Mayfield", address: null } }];
  const n = await bootRegistrations({ db: fakeDb({ plate_sessions: sessions, alpr_violations: violations, visitor_passes: [], resident_plates: [{ id: "r1", property_id: "p1", plate_text: "ABC-123", back_plate: null, status: "approved", active: true }] }), phones: ["+19712957521"], twilio: null, now: NOW, send: async () => ({ ok: true, status: 201 }) });
  assertEquals(n, 1);
  assertEquals(sessions[0].state, "resident");
  assertEquals((sessions[0] as Row).resident_plate_id, "r1");
});

// ── enforcement pause ────────────────────────────────────────────────────
const pausedAt = (now: Date, rows: Array<{ property_id: string; starts_at: string; ends_at: string }>): PauseRead =>
  ({ ok: true, missing: false, ...pausesFromRows(rows.map((r, i) => ({ id: `pz${i}`, ended_early_at: null, cancelled_at: null, reason: null, ...r })), now, 24) });
const PAUSE_P1 = { property_id: "p1", starts_at: "2026-11-11T18:00:00Z", ends_at: "2026-11-11T21:00:00Z" };

Deno.test("bootDispatch during a pause: the paused property is left out in SQL (before the limit), others still dispatch", async () => {
  const grace = (id: string, property_id: string) => ({ id, property_id, normalized_plate: id.toUpperCase(), plate_text: id.toUpperCase(), entered_at: "2026-11-11T20:00:00Z", entry_plate_event_id: "e", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: APT });
  // Twelve waiting cars at the paused property would fill BOOT_MAX_PER_TICK (10) if filtered after the select.
  const sessions = [...Array.from({ length: 12 }, (_, i) => grace(`held${i}`, "p1")), grace("due1", "p2")];
  const cams = [{ property_id: "p1", active: true, orientation: "exit", exit_order: 2 }, { property_id: "p2", active: true, orientation: "exit", exit_order: 2 }];
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: [] as Row[], alpr_cameras: cams };
  const sent: string[] = [];
  const out = await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: NOW, pauses: pausedAt(NOW, [PAUSE_P1]),
    send: async (_to, body) => { sent.push(body); return { ok: true, status: 201 }; } });
  assertEquals(out, { dispatched: 1, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id), ["due1"]);
  assertEquals(sessions.filter(s => s.property_id === "p1").every(s => s.state === "grace" && s.violation_id === null), true);
  assertEquals(tables.alpr_violations.length, 1);
  assertMatch(sent[0], /Plate DUE1/);
});

Deno.test("bootDispatch after a pause: the held car is picked up on the first run after ends_at, once", async () => {
  const sessions = [{ id: "s1", property_id: "p1", normalized_plate: "ABC1234", plate_text: "ABC1234", entered_at: "2026-11-11T19:00:00Z", entry_plate_event_id: "e1", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: APT }];
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: [] as Row[], alpr_cameras: [{ property_id: "p1", active: true, orientation: "exit", exit_order: 2 }] };
  const sent: string[] = [];
  const send = async (_to: string, body: string) => { sent.push(body); return { ok: true, status: 201 }; };
  const during = new Date("2026-11-11T20:59:59Z");
  assertEquals(await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: during, pauses: pausedAt(during, [PAUSE_P1]), send }), { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(sessions[0].state, "grace");
  const after = new Date("2026-11-11T21:00:00Z"); // at == ends_at: enforcement is back
  assertEquals(await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: after, pauses: pausedAt(after, [PAUSE_P1]), send }), { dispatched: 1, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: after, pauses: pausedAt(after, [PAUSE_P1]), send }), { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(sent.length, 1);
  assertEquals(tables.alpr_violations.length, 1);
});

Deno.test("bootDispatch with an unknown pause state: nothing is claimed or sent this tick", async () => {
  const sessions = [{ id: "s1", property_id: "p2", normalized_plate: "ABC1234", plate_text: "ABC1234", entered_at: "2026-11-11T20:00:00Z", entry_plate_event_id: "e1", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: APT }];
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: [] as Row[], alpr_cameras: [{ property_id: "p2", active: true, orientation: "exit", exit_order: 2 }] };
  const out = await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: NOW, pauses: { ok: false, error: "timeout" }, send: async () => ({ ok: true, status: 201 }) });
  assertEquals(out, { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(sessions[0].state, "grace");
  assertEquals(tables.alpr_violations.length, 0);
});

Deno.test("findCoveringPass: a live pass or approved resident plate at the property, by the entry's fuzzy rule", async () => {
  const passes = [
    { id: "old", property_id: "p1", plate_text: "ABC1234", valid_from: "2026-11-10T00:00:00Z", valid_until: "2026-11-11T00:00:00Z", cancelled_at: null, status: "active" },
    { id: "new", property_id: "p1", plate_text: "abc-1234", valid_from: "2026-11-11T00:00:00Z", valid_until: "2026-11-12T00:00:00Z", cancelled_at: null, status: "active" },
  ];
  assertEquals(await findCoveringPass(fakeDb({ visitor_passes: passes, resident_plates: [] }), "p1", "ABC1234", NOW), { kind: "pass", id: "new" });
  assertEquals(await findCoveringPass(fakeDb({ visitor_passes: [passes[0]], resident_plates: [] }), "p1", "ABC1234", NOW), null);
  assertEquals(await findCoveringPass(fakeDb({ visitor_passes: [], resident_plates: [{ id: "r1", property_id: "p1", plate_text: "ABC1234", back_plate: null, status: "approved", active: true }] }), "p1", "ABC1234", NOW), { kind: "resident", id: "r1" });
  assertEquals(await findCoveringPass(fakeDb({ visitor_passes: [], resident_plates: [{ id: "r1", property_id: "p1", plate_text: "ABC1234", back_plate: null, status: "pending", active: true }] }), "p1", "ABC1234", NOW), null);
});

Deno.test("pending-dispatch candidates (index.ts query shape): a paused property's held rows never fill the 50-row window, and come back after the pause", async () => {
  const v = (id: string, property_id: string) => ({ id, property_id, dispatched_at: null, status: "pending", dispatch_attempts: 0, created_at: "2026-11-11T18:00:00Z" });
  const violations = [...Array.from({ length: 60 }, (_, i) => v(`held${i}`, "p1")), v("due", "p2")];
  const candidates = async (at: Date) => {
    const db = fakeDb({ alpr_violations: violations });
    const q = db.from("alpr_violations").select("id, property_id").is("dispatched_at", null).neq("status", "dispatch_failed").neq("status", "dismissed")
      .lt("dispatch_attempts", 3).lt("created_at", "2026-11-11T20:00:00Z");
    const { data } = await excludePaused(q, pausedAt(at, [PAUSE_P1]), "properties.property_type").limit(50);
    return (data as Row[]).map(r => r.id as string);
  };
  assertEquals(await candidates(new Date("2026-11-11T20:30:00Z")), ["due"]);
  const after = await candidates(new Date("2026-11-11T21:00:00Z"));
  assertEquals(after.length, 50);
  assertEquals(after[0], "held0");
  assertEquals(violations.every(r => r.dispatch_attempts === 0 && r.status === "pending"), true); // nothing burned while held
});

Deno.test("boot text after a pause: a car from another day shows the day, and says it waited for the pause to end", () => {
  // In Fri Nov 13, 7:00 PM ET; texted Mon Nov 16, 7:01 AM ET when the pause ended at 7:00 AM.
  const b = bootMessage({ propertyName: "Mayfield", address: null, plate: "ABC1234", enteredAt: "2026-11-14T00:00:00Z",
    minutesHere: 3601, violationId: "3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b", pauseEndedAt: "2026-11-16T12:00:00Z" });
  assertMatch(b, /In since Fri 7:00 PM \(3601m\)\. No parking pass\.\nHeld by an enforcement pause that ended at 7:00 AM\. It may have left unseen\.\n/);
  assertMatch(b, /Do not boot before Fri 7:15 PM\./);
  // Same-day texts are unchanged.
  const today = bootMessage({ propertyName: "Mayfield", address: null, plate: "ABC1234", enteredAt: "2026-11-11T20:12:00Z", minutesHere: 11, violationId: "x" });
  assertMatch(today, /In since 3:12 PM \(11m\)\. No parking pass\.\nDo not boot before 3:27 PM\./);
});

Deno.test("bootDispatch after a pause: the text says the pause held it; a car that came after the pause does not", async () => {
  const s = (id: string, entered_at: string) => ({ id, property_id: "p1", normalized_plate: id.toUpperCase(), plate_text: id.toUpperCase(), entered_at, entry_plate_event_id: "e", state: "grace", exited_at: null, exit_hinted_at: null, violation_id: null, properties: APT });
  const sessions = [s("held1", "2026-11-11T19:00:00Z"), s("new1", "2026-11-11T21:01:00Z")];
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: [] as Row[], alpr_cameras: [{ property_id: "p1", active: true, orientation: "exit", exit_order: 2 }] };
  const sent: string[] = [];
  const at = new Date("2026-11-11T21:12:00Z");
  await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: at, pauses: pausedAt(at, [PAUSE_P1]),
    send: async (_to, body) => { sent.push(body); return { ok: true, status: 201 }; } });
  assertEquals(sent.length, 2);
  // Newest first (entered_at desc), so find each text by its plate.
  const byPlate = (p: string) => sent.find(t => t.includes(`Plate ${p}\n`)) ?? "";
  assertMatch(byPlate("HELD1"), /Plate HELD1\n.*\nHeld by an enforcement pause that ended at 4:00 PM\./);
  assertEquals(/pause/.test(byPlate("NEW1")), false);
  assertEquals(byPlate("NEW1") !== "", true);
});

// ── a boot dispatch texted before the pause (Gabe, 2026-11-17) ─────────────
// It goes ahead during the pause: never held, never texted again, and its
// stand-downs (the car registered or left, or no reply) still go out.

Deno.test("boot texted before the pause: never texted again during or after it; its stand-downs still run during it", async () => {
  // Texted 5:50 PM ET-equivalent, before the pause started at 18:00 UTC; p1 is paused 18:00 -> 21:00.
  const dispatchedAt = "2026-11-11T17:50:00Z";
  const sessions = [
    { id: "s1", property_id: "p1", normalized_plate: "ABC1234", plate_text: "ABC1234", entered_at: "2026-11-11T17:30:00Z", entry_plate_event_id: "e1", state: "expired", exited_at: null, exit_hinted_at: null, violation_id: "v1", properties: APT },
    { id: "s2", property_id: "p1", normalized_plate: "XYZ789", plate_text: "XYZ789", entered_at: "2026-11-11T17:31:00Z", entry_plate_event_id: "e2", state: "expired", exited_at: "2026-11-11T19:10:00Z", exit_hinted_at: null, violation_id: "v2", properties: APT },
  ];
  const bootV = (id: string, s: typeof sessions[number]) => ({ id, session_id: s.id, property_id: "p1", plate_text: s.plate_text, status: "dispatched", action_channel: "boot_sms", left_before_tow_email_sent_at: null, left_before_tow_at: null, dispatched_at: dispatchedAt, plate_sessions: s, properties: { name: "Mayfield", address: null } });
  const violations = [bootV("v1", sessions[0]), bootV("v2", sessions[1])];
  const passes = [{ id: "pass1", property_id: "p1", plate_text: "ABC1234", valid_from: "2026-11-11T19:00:00Z", valid_until: "2026-11-12T19:00:00Z", cancelled_at: null, status: "active" }];
  const tables = { plate_sessions: sessions, alpr_violations: violations as Row[], plate_events: [] as Row[], visitor_passes: passes, resident_plates: [] as Row[], alpr_cameras: [{ property_id: "p1", active: true, orientation: "exit", exit_order: 2 }] };
  const sent: string[] = [];
  const send = async (_to: string, body: string) => { sent.push(body); return { ok: true, status: 201 }; };
  const during = new Date("2026-11-11T19:30:00Z");
  const deps = (at: Date) => ({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: at, pauses: pausedAt(at, [PAUSE_P1]), send });
  // During the pause: nothing re-dispatched; the car that registered and the car that left are stood down.
  assertEquals(await bootDispatch(deps(during)), { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(await bootRegistrations(deps(during)), 1);
  assertEquals(await bootStandDowns(deps(during)), { stood_down: 1, stale: 0 });
  assertEquals(sent.length, 2);
  assertMatch(sent[0], /\[STAND DOWN\] Mayfield\nPlate ABC1234 registered a parking pass/);
  assertMatch(sent[1], /\[STAND DOWN\] Mayfield\nPlate XYZ789 was seen leaving/);
  // After the pause: still never texted again.
  const after = new Date("2026-11-11T21:01:00Z");
  assertEquals(await bootDispatch(deps(after)), { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 });
  assertEquals(sent.length, 2);
  assertEquals(violations.length, 2);
});


// ── go-live gate and lateness ceiling (Norman Lofts analysis, 2026-11-28) ──
// A boot on a car that should not be booted is real harm: a property not yet
// live, a car that entered before go-live, or a dispatch far past due is never
// texted. Each of those is left untouched in grace.

const ZERO = { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0, skipped_too_old: 0, skipped_exit_read: 0 };
const EXIT_CAM = (property_id: string) => ({ id: `cam-exit-${property_id}`, property_id, active: true, orientation: "exit", exit_order: 2 });
const graceAt = (id: string, property_id: string, entered_at: string, go_live_date: string | null) => ({
  id, property_id, normalized_plate: id.toUpperCase(), plate_text: id.toUpperCase(), entered_at, entry_plate_event_id: "e", state: "grace",
  exited_at: null, exit_hinted_at: null, violation_id: null as string | null, properties: { ...APT, go_live_date },
});
const run = async (sessions: ReturnType<typeof graceAt>[], now: Date, extra: { pauses?: PauseRead; cams?: Row[] } = {}) => {
  const propertyIds = [...new Set(sessions.map(s => s.property_id))];
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: [] as Row[], alpr_cameras: extra.cams ?? propertyIds.map(EXIT_CAM) };
  const sent: string[] = [];
  const out = await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now, pauses: extra.pauses,
    send: (_to, body) => { sent.push(body); return Promise.resolve({ ok: true, status: 201 }); } });
  return { out, sent, violations: tables.alpr_violations };
};

Deno.test("startOfDayET: 00:00 Eastern in UTC, DST-correct across both 2026 changes", () => {
  assertEquals(startOfDayET("2026-12-01"), "2026-12-01T05:00:00.000Z");
  // Spring forward Sun Mar 8, 2026 (2 AM): that midnight is still EST; the next is EDT.
  assertEquals(startOfDayET("2026-03-07"), "2026-03-07T05:00:00.000Z");
  assertEquals(startOfDayET("2026-03-08"), "2026-03-08T05:00:00.000Z");
  assertEquals(startOfDayET("2026-03-09"), "2026-03-09T04:00:00.000Z");
  // Fall back Sun Nov 1, 2026 (2 AM): that midnight is still EDT; the next is EST.
  assertEquals(startOfDayET("2026-10-31"), "2026-10-31T04:00:00.000Z");
  assertEquals(startOfDayET("2026-11-01"), "2026-11-01T04:00:00.000Z");
  assertEquals(startOfDayET("2026-11-02"), "2026-11-02T05:00:00.000Z");
  assertEquals(startOfDayET("2026-07-01"), "2026-07-01T04:00:00.000Z");
  assertEquals(startOfDayET(null), null);
  assertEquals(startOfDayET("12/01/2026"), null);
  // todayET rolls at Eastern midnight, not UTC midnight.
  assertEquals(todayET(new Date("2026-12-01T04:59:59Z")), "2026-11-30");
  assertEquals(todayET(new Date("2026-12-01T05:00:00Z")), "2026-12-01");
});

Deno.test("go-live: a property with no go_live_date never dispatches (left out in the query; the row gate fails closed too)", async () => {
  const sessions = [graceAt("nul1", "pn", "2026-11-11T20:05:00Z", null)];
  const { out, sent, violations } = await run(sessions, NOW);
  // The query leaves the property out before the limit, so the row never reaches the per-row counter.
  assertEquals(out, ZERO);
  assertEquals([sessions[0].state, sessions[0].violation_id, violations.length, sent.length], ["grace", null, 0, 0]);
  // The per-row gate, which counts skipped_not_live, refuses it as well.
  assertEquals(liveForSession(null, "2026-11-11T20:05:00Z", NOW), false);
  assertEquals(liveForSession("", "2026-11-11T20:05:00Z", NOW), false);
});

Deno.test("go-live: go_live_date tomorrow (Eastern) never dispatches", async () => {
  // NOW is 3:23 PM ET Nov 11; go-live is Nov 12.
  const sessions = [graceAt("tmr1", "pt", "2026-11-11T20:05:00Z", "2026-11-12")];
  const { out, sent, violations } = await run(sessions, NOW);
  assertEquals(out, ZERO);
  assertEquals([sessions[0].state, violations.length, sent.length], ["grace", 0, 0]);
  assertEquals(liveForSession("2026-11-12", "2026-11-11T20:05:00Z", NOW), false);
});

Deno.test("go-live: go-live today, but the car entered at 11:50 PM Eastern the night before: no dispatch, skipped_not_live", async () => {
  // Norman Lofts goes live Dec 1. 00:05 ET Dec 1 = 05:05Z; the car came in 23:50 ET Nov 30 = 04:50Z.
  const at = new Date("2026-12-01T05:05:00Z");
  const sessions = [graceAt("eve1", "pn", "2026-12-01T04:50:00Z", "2026-12-01")];
  const { out, sent, violations } = await run(sessions, at);
  assertEquals(out, { ...ZERO, skipped_not_live: 1 });
  assertEquals([sessions[0].state, sessions[0].violation_id, violations.length, sent.length], ["grace", null, 0, 0]);
});

Deno.test("go-live: go-live today and the car entered after midnight Eastern: dispatched", async () => {
  const at = new Date("2026-12-01T05:12:00Z"); // 00:12 ET Dec 1
  const sessions = [graceAt("new1", "pn", "2026-12-01T05:01:00Z", "2026-12-01")];
  const { out, sent, violations } = await run(sessions, at);
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertEquals([sessions[0].state, violations.length, sent.length], ["expired", 1, 1]);
  assertMatch(sent[0], /Plate NEW1/);
});

Deno.test("go-live: go_live_date in the past: dispatched", async () => {
  const sessions = [graceAt("old1", "pp", "2026-11-11T20:05:00Z", "2026-10-01")];
  const { out, sent } = await run(sessions, NOW);
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertEquals(sessions[0].state, "expired");
  assertEquals(sent.length, 1);
});

Deno.test("go-live: 11 waiting cars at a not-yet-live property do not fill the 10-row tick; the live property's car is dispatched", async () => {
  // The not-live cars are the newest, so only a filter in the query (before the limit) lets the live car through.
  const sessions = [
    ...Array.from({ length: 11 }, (_, i) => graceAt(`norman${i}`, "pn", `2026-11-11T20:1${i % 3}:00Z`, "2026-12-01")),
    graceAt("live1", "pl", "2026-11-11T20:00:00Z", "2026-11-01"),
  ];
  const { out, sent } = await run(sessions, NOW);
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id), ["live1"]);
  assertEquals(sessions.filter(s => s.property_id === "pn").every(s => s.state === "grace" && s.violation_id === null), true);
  assertMatch(sent[0], /Plate LIVE1/);
});

Deno.test("lateness: a dispatch 45 min past due with no pause is not sent; the car is left untouched in grace (skipped_too_late)", async () => {
  assertEquals(BOOT_MAX_LATE_MINUTES_DEFAULT, 30);
  // Entered 19:28Z, due 19:38Z (10 min), NOW 20:23Z: 45 min late.
  const sessions = [graceAt("late1", "p1", "2026-11-11T19:28:00Z", "2026-11-01")];
  const { out, sent, violations } = await run(sessions, NOW);
  assertEquals(out, { ...ZERO, skipped_too_late: 1 });
  assertEquals([sessions[0].state, sessions[0].violation_id, violations.length, sent.length], ["grace", null, 0, 0]);
});

Deno.test("lateness: due 45 min ago but held by a pause that ended 5 min ago: dispatched, with the pause line", async () => {
  // Due 19:38Z; the pause ran 19:00Z -> 20:18Z (3:18 PM ET); NOW 20:23Z is 5 min after it ended.
  const sessions = [graceAt("held1", "p1", "2026-11-11T19:28:00Z", "2026-11-01")];
  const pauses = pausedAt(NOW, [{ property_id: "p1", starts_at: "2026-11-11T19:00:00Z", ends_at: "2026-11-11T20:18:00Z" }]);
  const { out, sent, violations } = await run(sessions, NOW, { pauses });
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertEquals([sessions[0].state, violations.length, sent.length], ["expired", 1, 1]);
  assertMatch(sent[0], /Plate HELD1\n.*\nHeld by an enforcement pause that ended at 3:18 PM\. It may have left unseen\./);
});

Deno.test("lateness: 10 cars too late to send are left out in the query, so they cannot fill the tick ahead of a fresh one", async () => {
  // The ten late cars come first in table order; the query's lateness floor keeps them out of the limit.
  const sessions = [
    ...Array.from({ length: 10 }, (_, i) => graceAt(`late${i}`, "p1", `2026-11-11T18:0${i}:00Z`, "2026-11-01")),
    graceAt("fresh1", "p1", "2026-11-11T20:10:00Z", "2026-11-01"),
  ];
  const { out, sent } = await run(sessions, NOW);
  assertEquals(out, { ...ZERO, dispatched: 1, skipped_too_late: 10 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id), ["fresh1"]);
  assertMatch(sent[0], /Plate FRESH1/);
});

Deno.test("lateness: an unreadable maxLateMinutes (a junk BOOT_MAX_LATE_MINUTES) falls back to 30, never to no ceiling", async () => {
  const sessions = [graceAt("late1", "p1", "2026-11-11T19:28:00Z", "2026-11-01")]; // 45 min past due
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: [] as Row[], alpr_cameras: [EXIT_CAM("p1")] };
  const out = await bootDispatch({ db: fakeDb(tables), phones: ["+19712957521"], twilio: null, now: NOW, maxLateMinutes: Number("abc"),
    send: () => Promise.resolve({ ok: true, status: 201 }) });
  assertEquals(out, { ...ZERO, skipped_too_late: 1 });
  assertEquals(sessions[0].state, "grace");
});

// ── review of the go-live branch (2026-11-28) ─────────────────────────────
// A pause only "held" a car whose dispatch fell due inside it; and cars a pause
// held, which entered long ago but are due now, are read ahead of newer rows.

Deno.test("lateness: a pause that began after the car was already due does not make it fresh again (stays skipped_too_late)", async () => {
  // Entered 15:00Z, due 15:10Z, overdue every tick since. A manager pauses p1 19:30Z -> 20:00Z.
  const at = new Date("2026-11-11T20:01:00Z");
  const pauses = pausedAt(at, [{ property_id: "p1", starts_at: "2026-11-11T19:30:00Z", ends_at: "2026-11-11T20:00:00Z" }]);
  // The shared helper only checks due < end; the boot gate also needs due >= the pause's start.
  assertEquals(heldThroughPause(pauses, "p1", "2026-11-11T15:10:00.000Z"), "2026-11-11T20:00:00Z");
  assertEquals(heldByPause(pauses, "p1", "2026-11-11T15:10:00.000Z"), null);
  const sessions = [graceAt("old1", "p1", "2026-11-11T15:00:00Z", "2026-11-01")];
  const { out, sent, violations } = await run(sessions, at, { pauses });
  assertEquals(out, { ...ZERO, skipped_too_late: 1 });
  assertEquals([sessions[0].state, sessions[0].violation_id, violations.length, sent.length], ["grace", null, 0, 0]);
});

Deno.test("lateness: back-to-back pauses are one hold; a car due in the first goes out when the second ends, with the pause line", async () => {
  // p1 paused 18:00Z -> 20:00Z, then again 20:00Z -> 21:00Z. The car was due 19:10Z.
  const at = new Date("2026-11-11T21:01:00Z");
  const pauses = pausedAt(at, [
    { property_id: "p1", starts_at: "2026-11-11T18:00:00Z", ends_at: "2026-11-11T20:00:00Z" },
    { property_id: "p1", starts_at: "2026-11-11T20:00:00Z", ends_at: "2026-11-11T21:00:00Z" },
  ]);
  const sessions = [graceAt("held1", "p1", "2026-11-11T19:00:00Z", "2026-11-01")];
  const { out, sent } = await run(sessions, at, { pauses });
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertMatch(sent[0], /Plate HELD1\n.*\nHeld by an enforcement pause that ended at 4:00 PM\./);
});

Deno.test("pause hold: 10 newer cars at a live apartment with no exit camera cannot push a held car out of the tick", async () => {
  // px (exit camera) paused 15:00Z -> 20:00Z; its car entered 16:00Z. py has no exit camera and ten newer cars.
  const sessions = [
    graceAt("held1", "px", "2026-11-11T16:00:00Z", "2026-11-01"),
    ...Array.from({ length: 10 }, (_, i) => graceAt(`py${i}`, "py", `2026-11-11T19:4${i}:00Z`, "2026-11-01")),
  ];
  const cams = [EXIT_CAM("px"), { property_id: "py", active: true, orientation: "entry", exit_order: null }];
  const at = new Date("2026-11-11T20:01:00Z");
  const pauses = pausedAt(at, [{ property_id: "px", starts_at: "2026-11-11T15:00:00Z", ends_at: "2026-11-11T20:00:00Z" }]);
  const { out, sent } = await run(sessions, at, { pauses, cams });
  assertEquals(out, { ...ZERO, dispatched: 1, skipped_no_exit_camera: 10 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id), ["held1"]);
  assertMatch(sent[0], /Plate HELD1\n.*\nHeld by an enforcement pause that ended at 3:00 PM\./);
});

Deno.test("pause hold: 10 newer cars too late to send cannot push a held car out of the tick", async () => {
  // p1 paused 15:00Z -> 20:00Z, its car entered 16:00Z. p2 (live, exit camera) has ten cars overdue since 18:xx.
  const sessions = [
    graceAt("held1", "p1", "2026-11-11T16:00:00Z", "2026-11-01"),
    ...Array.from({ length: 10 }, (_, i) => graceAt(`late${i}`, "p2", `2026-11-11T18:0${i}:00Z`, "2026-11-01")),
  ];
  const at = new Date("2026-11-11T20:01:00Z");
  const pauses = pausedAt(at, [{ property_id: "p1", starts_at: "2026-11-11T15:00:00Z", ends_at: "2026-11-11T20:00:00Z" }]);
  const { out } = await run(sessions, at, { pauses });
  assertEquals(out, { ...ZERO, dispatched: 1, skipped_too_late: 10 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id), ["held1"]);
  assertEquals(sessions.filter(s => s.property_id === "p2").every(s => s.state === "grace" && s.violation_id === null), true);
});

Deno.test("pause hold: a held car not sent within maxLateMinutes of the pause end is not sent later", async () => {
  // Pause ended 20:00Z; at 20:31Z the held car is 31 min past its (pause-end) due time.
  const at = new Date("2026-11-11T20:31:00Z");
  const pauses = pausedAt(at, [{ property_id: "p1", starts_at: "2026-11-11T15:00:00Z", ends_at: "2026-11-11T20:00:00Z" }]);
  const sessions = [graceAt("held1", "p1", "2026-11-11T16:00:00Z", "2026-11-01")];
  const { out, sent } = await run(sessions, at, { pauses });
  assertEquals(out, { ...ZERO, skipped_too_late: 1 });
  assertEquals([sessions[0].state, sent.length], ["grace", 0]);
});

Deno.test("pause hold: cars from before go-live, held through a pause over go-live midnight, do not fill the tick and starve a fresh car elsewhere", async () => {
  // p1 goes live Nov 12 (05:00Z). Paused 03:00Z -> 06:00Z. Ten cars came in before midnight ET, one after.
  // p2 (live) has a car due 05:55Z. Before the 2026-11-28 review fix the ten pre-go-live rows took every slot.
  const sessions = [
    ...Array.from({ length: 10 }, (_, i) => graceAt(`pre${i}`, "p1", `2026-11-12T0${3 + Math.floor(i / 5)}:${10 + (i % 5) * 9}:00Z`, "2026-11-12")),
    graceAt("live1", "p1", "2026-11-12T05:10:00Z", "2026-11-12"),
    graceAt("fresh1", "p2", "2026-11-12T05:45:00Z", "2026-11-01"),
  ];
  const at = new Date("2026-11-12T06:01:00Z");
  const pauses = pausedAt(at, [{ property_id: "p1", starts_at: "2026-11-12T03:00:00Z", ends_at: "2026-11-12T06:00:00Z" }]);
  const { out } = await run(sessions, at, { pauses });
  assertEquals(out, { ...ZERO, dispatched: 2, skipped_not_live: 10 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id).sort(), ["fresh1", "live1"]);
  assertEquals(sessions.filter(s => s.id.startsWith("pre")).every(s => s.state === "grace" && s.violation_id === null), true);
});

// ── Norman Lofts go-live guards (2026-11-30) ──────────────────────────────
// Norman's exit camera reads about 12% of departing cars, so a visit still
// open is usually a car that left unseen. Three guards, each additive: the
// property must be named in BOOT_PROPERTY_IDS, the car must have entered
// within BOOT_MAX_AGE_MINUTES (unless a pause held it), and a visit with an
// exit read attached is never texted.

const runWith = async (sessions: ReturnType<typeof graceAt>[], now: Date, extra: { pauses?: PauseRead; events?: Row[]; propertyIds?: string[]; maxAgeMinutes?: number; maxLateMinutes?: number; failReads?: string[] } = {}) => {
  const propertyIds = [...new Set(sessions.map(s => s.property_id))];
  const tables = { plate_sessions: sessions, alpr_violations: [] as Row[], plate_events: extra.events ?? [], alpr_cameras: propertyIds.map(EXIT_CAM) };
  const sent: string[] = [];
  const out = await bootDispatch({ db: fakeDb(tables, { failReads: extra.failReads }), phones: ["+19712957521"], twilio: null, now, pauses: extra.pauses,
    propertyIds: extra.propertyIds, maxAgeMinutes: extra.maxAgeMinutes, maxLateMinutes: extra.maxLateMinutes,
    send: (_to, body) => { sent.push(body); return Promise.resolve({ ok: true, status: 201 }); } });
  return { out, sent, violations: tables.alpr_violations };
};
const isoPlus = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString();
const exitRead = (id: string, session_id: string, created_at: string): Row => ({ id, session_id, created_at, event_type: "exit", camera_id: "cam-exit" });

Deno.test("opt-in: BOOT_PROPERTY_IDS parses to trimmed, lower-case, de-duplicated uuids; unset is empty", () => {
  assertEquals(parsePropertyIdList(" 16EB1E60-8cea-4e1a-aed4-a92bf8200cb8 , a1b2c3d4-0000-4000-8000-00000000000f,,16eb1e60-8CEA-4e1a-aed4-a92bf8200cb8"), ["16eb1e60-8cea-4e1a-aed4-a92bf8200cb8", "a1b2c3d4-0000-4000-8000-00000000000f"]);
  assertEquals(parsePropertyIdList(undefined), []);
  assertEquals(parsePropertyIdList(""), []);
});

Deno.test("opt-in: an empty BOOT_PROPERTY_IDS dispatches nothing, even with drivers configured", async () => {
  const sessions = [graceAt("due1", "p1", "2026-11-11T20:10:00Z", "2026-11-01")];
  const { out, sent, violations } = await runWith(sessions, NOW, { propertyIds: [] });
  assertEquals(out, ZERO);
  assertEquals([sessions[0].state, sessions[0].violation_id, violations.length, sent.length], ["grace", null, 0, 0]);
});

Deno.test("opt-in: only a listed property dispatches; an unlisted one is left out in the query and stays grace", async () => {
  // Twelve cars at the unlisted property would fill the 10-row tick if filtered after the read.
  const sessions = [
    ...Array.from({ length: 12 }, (_, i) => graceAt(`norman${i}`, "pnorman", `2026-11-11T20:0${i % 10}:${10 + i}Z`, "2026-11-01")),
    graceAt("mayfield1", "pmay", "2026-11-11T20:00:00Z", "2026-11-01"),
  ];
  const { out, sent } = await runWith(sessions, NOW, { propertyIds: ["PMAY"] });
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id), ["mayfield1"]);
  assertEquals(sessions.filter(s => s.property_id === "pnorman").every(s => s.state === "grace" && s.violation_id === null), true);
  assertMatch(sent[0], /Plate MAYFIELD1/);
});

Deno.test("age cap: the default is 60 minutes; a car older than maxAgeMinutes is not dispatched even when the lateness ceiling would allow it", async () => {
  assertEquals(BOOT_MAX_AGE_MINUTES_DEFAULT, 60);
  // Entered 19:38Z (45 min before NOW), due 19:48Z: 35 min late, inside a 60 min lateness ceiling, but over a 30 min age cap.
  const sessions = [graceAt("old1", "p1", "2026-11-11T19:38:00Z", "2026-11-01")];
  const { out, sent, violations } = await runWith(sessions, NOW, { maxLateMinutes: 60, maxAgeMinutes: 30 });
  assertEquals(out, { ...ZERO, skipped_too_old: 1 });
  assertEquals([sessions[0].state, sessions[0].violation_id, violations.length, sent.length], ["grace", null, 0, 0]);
  // Same car under the age cap: it goes out.
  const again = [graceAt("old1", "p1", "2026-11-11T19:38:00Z", "2026-11-01")];
  assertEquals((await runWith(again, NOW, { maxLateMinutes: 60, maxAgeMinutes: 50 })).out, { ...ZERO, dispatched: 1 });
});

Deno.test("age cap: the backlog when drivers are first set up (a day of open grace visits) is not texted; only the last hour is", async () => {
  // 25 visits, one an hour back from NOW, plus one 15 min old. A generous lateness ceiling isolates the age cap.
  const sessions = [
    ...Array.from({ length: 25 }, (_, i) => graceAt(`back${i}`, "p1", new Date(NOW.getTime() - (i + 2) * 3_600_000).toISOString(), "2026-11-01")),
    graceAt("fresh1", "p1", new Date(NOW.getTime() - 15 * 60_000).toISOString(), "2026-11-01"),
  ];
  const { out, sent } = await runWith(sessions, NOW, { maxLateMinutes: 10_000 });
  // The tally read is capped at 50 rows and sees all 26; the dispatch read never sees the 25.
  assertEquals(out, { ...ZERO, dispatched: 1, skipped_too_old: 25 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id), ["fresh1"]);
  assertEquals(sent.length, 1);
});

Deno.test("age cap: a car an enforcement pause held is still dispatched once, with the pause line, however old it is", async () => {
  // Entered 16:00Z (4 h before), due 16:10Z inside the pause 15:00Z -> 20:00Z; swept at 20:01Z with a 30 min age cap.
  const at = new Date("2026-11-11T20:01:00Z");
  const pauses = pausedAt(at, [{ property_id: "p1", starts_at: "2026-11-11T15:00:00Z", ends_at: "2026-11-11T20:00:00Z" }]);
  const sessions = [graceAt("held1", "p1", "2026-11-11T16:00:00Z", "2026-11-01")];
  const { out, sent } = await runWith(sessions, at, { pauses, maxAgeMinutes: 30 });
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertMatch(sent[0], /Plate HELD1\n.*\nHeld by an enforcement pause that ended at 3:00 PM\. It may have left unseen\./);
  // Not held (a pause that began after it was due): the age cap applies.
  const notHeld = [graceAt("old1", "p1", "2026-11-11T19:20:00Z", "2026-11-01")];
  const late = pausedAt(at, [{ property_id: "p1", starts_at: "2026-11-11T19:40:00Z", ends_at: "2026-11-11T20:00:00Z" }]);
  assertEquals((await runWith(notHeld, at, { pauses: late, maxAgeMinutes: 30, maxLateMinutes: 600 })).out, { ...ZERO, skipped_too_old: 1 });
});

Deno.test("age cap: an unreadable maxAgeMinutes (a junk BOOT_MAX_AGE_MINUTES) falls back to 60, never to no cap", async () => {
  const sessions = [graceAt("old1", "p1", new Date(NOW.getTime() - 61 * 60_000).toISOString(), "2026-11-01")];
  const { out } = await runWith(sessions, NOW, { maxAgeMinutes: Number("abc"), maxLateMinutes: 600 });
  assertEquals(out, { ...ZERO, skipped_too_old: 1 });
  assertEquals(sessions[0].state, "grace");
});

Deno.test("exit read: a visit the exit camera read 45 s after entry (parking buffer) is not dispatched and stays grace", async () => {
  // Norman RKJ5297 / TZ1196 shape: the read is attached to the visit, the visit is left open.
  const sessions = [graceAt("rkj5297", "p1", "2026-11-11T20:10:00Z", "2026-11-01")];
  const events = [exitRead("ev1", "rkj5297", "2026-11-11T20:10:45Z")];
  const { out, sent, violations } = await runWith(sessions, NOW, { events });
  assertEquals(out, { ...ZERO, skipped_exit_read: 1 });
  assertEquals([sessions[0].state, sessions[0].violation_id, violations.length, sent.length], ["grace", null, 0, 0]);
});

Deno.test("exit read: only an exit read on this visit at or after its entry counts; an entry read or another visit's exit does not", async () => {
  const sessions = [graceAt("abc1234", "p1", "2026-11-11T20:10:00Z", "2026-11-01")];
  const events = [
    { id: "ev1", session_id: "abc1234", created_at: "2026-11-11T20:10:00Z", event_type: "entry" },
    exitRead("ev2", "other", "2026-11-11T20:11:00Z"),
    exitRead("ev3", "abc1234", "2026-11-11T20:09:00Z"), // before this visit began
  ];
  const { out } = await runWith(sessions, NOW, { events });
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertEquals(await visitsWithExitRead(fakeDb({ plate_events: events }), [{ id: "abc1234", entered_at: "2026-11-11T20:10:00Z" }]), new Set());
  assertEquals(await visitsWithExitRead(fakeDb({ plate_events: [exitRead("e", "abc1234", "2026-11-11T20:10:00Z")] }), [{ id: "abc1234", entered_at: "2026-11-11T20:10:00Z" }]), new Set(["abc1234"]));
});

Deno.test("exit read: 55 newer visits with exit reads cannot fill the tick ahead of one that can go out (the read is paged)", async () => {
  const start = "2026-11-11T19:50:00.000Z";
  const sessions = [
    graceAt("clean1", "p1", "2026-11-11T19:49:00.000Z", "2026-11-01"),
    ...Array.from({ length: 55 }, (_, i) => graceAt(`seen${i}`, "p1", isoPlus(start, i * 20), "2026-11-01")),
  ];
  const events = sessions.filter(s => s.id.startsWith("seen")).map((s, i) => exitRead(`ev${i}`, s.id, isoPlus(s.entered_at, 45)));
  const { out, sent } = await runWith(sessions, NOW, { events });
  // The tally read is capped at 50 rows (the 50 newest, all seen at the exit).
  assertEquals(out, { ...ZERO, dispatched: 1, skipped_exit_read: 50 });
  assertEquals(sessions.filter(s => s.state === "expired").map(s => s.id), ["clean1"]);
  assertMatch(sent[0], /Plate CLEAN1/);
});

Deno.test("exit read: a failed exit-read lookup fails closed (nothing texted this tick, the visit stays grace)", async () => {
  const sessions = [graceAt("due1", "p1", "2026-11-11T20:10:00Z", "2026-11-01")];
  const { out, sent } = await runWith(sessions, NOW, { failReads: ["plate_events"] });
  assertEquals(out, { ...ZERO, skipped_exit_read: 1 });
  assertEquals([sessions[0].state, sent.length], ["grace", 0]);
});

// ── Review fixes (2026-11-30) ─────────────────────────────────────────────

Deno.test("opt-in: a non-uuid BOOT_PROPERTY_IDS entry is dropped (it would make PostgREST reject the read and stop the sweep)", () => {
  const id = "16eb1e60-8cea-4e1a-aed4-a92bf8200cb8";
  // A quoted value, a property name, a trailing comment, a short id: all dropped, the real uuid kept.
  assertEquals(parsePropertyIdList(`"${id}"`), []);
  assertEquals(parsePropertyIdList(`Norman Lofts, ${id} # norman`), []);
  assertEquals(parsePropertyIdList(`Norman Lofts, ${id}, p2`), [id]);
});

Deno.test("exit read: an exit-camera paired_read 60 s after entry counts as seen leaving (Norman ce293bc9 shape); a keypad paired_read at 10 s does not", async () => {
  const pairedAt = (id: string, session_id: string, created_at: string, camera_id = "cam-exit"): Row => ({ id, session_id, created_at, event_type: "paired_read", camera_id });
  const cams: Row[] = [{ id: "cam-exit", property_id: "p1", orientation: "exit", exit_order: 2, active: true }, { id: "cam-entry", property_id: "p1", orientation: "entry", exit_order: 1, active: true }];
  const visit = [{ id: "s1", entered_at: "2026-11-11T20:10:00Z" }];
  assertEquals(await visitsWithExitRead(fakeDb({ alpr_cameras: cams, plate_events: [pairedAt("e", "s1", "2026-11-11T20:11:00Z")] }), visit), new Set(["s1"]));
  assertEquals(await visitsWithExitRead(fakeDb({ alpr_cameras: cams, plate_events: [pairedAt("e", "s1", "2026-11-11T20:10:10Z")] }), visit), new Set());
  // A paired read from the entry camera is not the car leaving.
  assertEquals(await visitsWithExitRead(fakeDb({ alpr_cameras: cams, plate_events: [pairedAt("e", "s1", "2026-11-11T20:11:00Z", "cam-entry")] }), visit), new Set());
  // A failed camera read fails closed.
  assertEquals(await visitsWithExitRead(fakeDb({ alpr_cameras: cams, plate_events: [pairedAt("e", "s1", "2026-11-11T20:11:00Z")] }, { failReads: ["alpr_cameras"] }), visit), new Set(["s1"]));
  // End to end: the boot is not texted.
  const sessions = [graceAt("ce293bc9", "p1", "2026-11-11T20:10:00Z", "2026-11-01")];
  const { out, sent } = await runWith(sessions, NOW, { events: [pairedAt("e1", "ce293bc9", "2026-11-11T20:11:00Z", "cam-exit-p1")] });
  assertEquals(out, { ...ZERO, skipped_exit_read: 1 });
  assertEquals([sessions[0].state, sent.length], ["grace", 0]);
});
