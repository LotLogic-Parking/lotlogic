import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { pausesFromRows, readPauses, type PauseRead } from "../_shared/pause.ts";
import { fakeDb, type Row } from "./fake_db.ts";
import {
  apartmentRenewalCover, beforeGoLiveFields, closeCoveredViolation, coverCloseHealth, dismissBeforeGoLive, goLiveDateOf, overstayAction, passOverstayKind, heldOverstayCover, overstayCandidates, pendingDecision, pendingDispatchCandidates, repointSession,
  type OverstaySession, type PendingViolation,
} from "./pause_hold.ts";

// p1 is paused Wed 18:00 → 21:00 UTC; p2 never is.
const PAUSE = { id: "pz1", property_id: "p1", starts_at: "2026-11-11T18:00:00Z", ends_at: "2026-11-11T21:00:00Z", ended_early_at: null, cancelled_at: null, reason: null };
const DURING = new Date("2026-11-11T20:30:00Z");
const AFTER = new Date("2026-11-11T21:01:00Z");
const readAt = (at: Date): PauseRead => ({ ok: true, missing: false, ...pausesFromRows([PAUSE], at, 24) });
const MAX_ATTEMPTS = 3;
const pendingAt = (db: ReturnType<typeof fakeDb>, now: Date) =>
  pendingDispatchCandidates(db, { now, cutoffIso: new Date(now.getTime() - 5 * 60_000).toISOString(), maxAttempts: MAX_ATTEMPTS, limit: 50, recentHours: 24 });

// ── overstay path ──────────────────────────────────────────────────────────
const regSession = (id: string, property_id: string, plate: string, pass: string): Row => ({
  id, property_id, plate_text: plate, normalized_plate: plate, entry_plate_event_id: `e-${id}`, visitor_pass_id: pass,
  exit_hinted_at: null, state: "registered", exited_at: null,
});

Deno.test("overstay: held at a paused property during the pause, selected on the first tick after, then never again", async () => {
  const sessions = [regSession("s1", "p1", "ABC1234", "old1"), regSession("s2", "p2", "XYZ789", "old2")];
  const ids = async (at: Date) => (await overstayCandidates(fakeDb({ plate_sessions: sessions }), readAt(at))).map(s => s.id);
  assertEquals(await ids(DURING), ["s2"]);
  assertEquals(await ids(AFTER), ["s1", "s2"]);
  // The pass ran out during the pause and nothing covers the car: the overstay fires.
  const s1 = sessions[0] as unknown as OverstaySession;
  const db = fakeDb({ plate_sessions: sessions, visitor_passes: [], resident_plates: [] });
  assertEquals(await heldOverstayCover(db, readAt(AFTER), s1, "2026-11-11T19:00:00Z", AFTER), null);
  sessions[0].state = "expired"; // createViolationAndDispatch's claim
  assertEquals(await ids(AFTER), ["s2"]);
});

Deno.test("overstay: a car that renewed during the pause is re-pointed at its new parking pass, not towed", async () => {
  const sessions = [regSession("s1", "p1", "ABC1234", "old1")];
  const passes = [{ id: "new1", property_id: "p1", plate_text: "ABC-1234", back_plate: null, valid_from: "2026-11-11T19:30:00Z", valid_until: "2026-11-12T19:30:00Z", cancelled_at: null, status: "active" }];
  const db = fakeDb({ plate_sessions: sessions, visitor_passes: passes, resident_plates: [] });
  const cover = await heldOverstayCover(db, readAt(AFTER), sessions[0] as unknown as OverstaySession, "2026-11-11T19:00:00Z", AFTER);
  assertEquals(cover, { kind: "pass", id: "new1" });
  assertEquals(await repointSession(db, "s1", "registered", cover!, AFTER), true);
  assertEquals([sessions[0].state, sessions[0].visitor_pass_id], ["registered", "new1"]);
});

Deno.test("overstay outside a pause is unchanged: another car's live pass one character off never suppresses it", async () => {
  // p2 was never paused; a different car holds a pass whose plate is one confusable character away.
  const sessions = [regSession("s2", "p2", "ABC1234", "old2")];
  const passes = [{ id: "other", property_id: "p2", plate_text: "ABC1Z34", back_plate: null, valid_from: "2026-11-11T00:00:00Z", valid_until: "2026-11-12T00:00:00Z", cancelled_at: null, status: "active" }];
  const db = fakeDb({ plate_sessions: sessions, visitor_passes: passes, resident_plates: [] });
  assertEquals(await heldOverstayCover(db, readAt(AFTER), sessions[0] as unknown as OverstaySession, "2026-11-11T20:50:00Z", AFTER), null);
  // At p1, a pass that ran out after the pause ended was not held by it either.
  const p1 = { ...sessions[0], id: "s3", property_id: "p1" } as unknown as OverstaySession;
  assertEquals(await heldOverstayCover(fakeDb({ visitor_passes: [{ ...passes[0], property_id: "p1" }], resident_plates: [] }), readAt(new Date("2026-11-11T21:20:00Z")), p1, "2026-11-11T21:10:00Z", new Date("2026-11-11T21:20:00Z")), null);
});

// ── tow-email path (dispatchPendingViolations) ─────────────────────────────
const violation = (id: string, property_id: string, session_id: string | null, created_at: string): Row => ({
  id, property_id, session_id, violation_type: "overstay", created_at, dispatch_attempts: 0, left_before_tow_at: null,
  dispatched_at: null, status: "pending",
});

Deno.test("tow email: held during the pause (nothing burned), sent once at the end", async () => {
  const violations = [violation("v1", "p1", "s1", "2026-11-11T19:00:00Z"), violation("v2", "p2", null, "2026-11-11T19:00:00Z")];
  const sessions = [{ id: "s1", property_id: "p1", state: "expired", exit_hinted_at: null, exited_at: null, normalized_plate: "ABC1234", plate_text: "ABC1234" }];
  const tables = () => ({ alpr_violations: violations, plate_sessions: sessions, visitor_passes: [] as Row[], resident_plates: [] as Row[], enforcement_pauses: [PAUSE as Row] });
  const during = await pendingAt(fakeDb(tables()), DURING);
  assertEquals(during.rows.map(r => r.id), ["v2"]);
  assertEquals(violations[0].dispatch_attempts, 0);
  const after = await pendingAt(fakeDb(tables()), AFTER);
  assertEquals(after.rows.map(r => r.id), ["v1", "v2"]);
  assertEquals(await pendingDecision(fakeDb(tables()), after.rows[0], after.pauses, AFTER), { kind: "send" });
  violations[0].dispatched_at = AFTER.toISOString(); // tow-dispatch-email's send claim
  assertEquals((await pendingAt(fakeDb(tables()), new Date("2026-11-11T21:02:00Z"))).rows.map(r => r.id), ["v2"]);
});

Deno.test("tow email: a pause that starts after the tick began still holds the send (the candidates read the pause table themselves)", async () => {
  const tickStart = new Date("2026-11-11T17:59:50Z");
  const late = { ...PAUSE, starts_at: "2026-11-11T18:00:00Z" };
  const tables = { alpr_violations: [violation("v1", "p1", null, "2026-11-11T17:40:00Z")], enforcement_pauses: [late as Row] };
  // The tick's own read, at its start, saw no pause.
  const atStart = await readPauses(fakeDb(tables), tickStart, { recentHours: 24 });
  assertEquals(atStart.ok && atStart.active.size, 0);
  // Forty seconds later the dispatch step picks its rows: p1 is paused by then.
  const picked = await pendingAt(fakeDb(tables), new Date("2026-11-11T18:00:40Z"));
  assertEquals(picked.rows, []);
  assertEquals(picked.pauses.ok && picked.pauses.active.has("p1"), true);
});

Deno.test("tow email: a held car that got a parking pass during the pause is closed with no tow and its session goes back to registered", async () => {
  const violations = [violation("v1", "p1", "s1", "2026-11-11T19:00:00Z")];
  const sessions = [{ id: "s1", property_id: "p1", state: "expired", exit_hinted_at: null, exited_at: null, normalized_plate: "ABC1234", plate_text: "ABC1234" }];
  const passes = [{ id: "new1", property_id: "p1", plate_text: "ABC1234", back_plate: null, valid_from: "2026-11-11T20:00:00Z", valid_until: "2026-11-12T20:00:00Z", cancelled_at: null, status: "active" }];
  const db = fakeDb({ alpr_violations: violations, plate_sessions: sessions, visitor_passes: passes, resident_plates: [], enforcement_pauses: [PAUSE as Row] });
  const { rows, pauses } = await pendingAt(db, AFTER);
  const d = await pendingDecision(db, rows[0], pauses, AFTER);
  assertEquals(d, { kind: "covered", cover: { kind: "pass", id: "new1" }, sessionId: "s1" });
  if (d.kind !== "covered") throw new Error("unreachable");
  assertEquals(await closeCoveredViolation(db, rows[0], d, AFTER), "closed");
  assertEquals([violations[0].status, violations[0].action_taken, violations[0].action_channel, violations[0].dispatched_at], ["dismissed", "no_tow", "auto_registered", null]);
  assertEquals([sessions[0].state, (sessions[0] as Row).visitor_pass_id], ["registered", "new1"]);
  assertEquals((await pendingAt(db, AFTER)).rows, []);
});

Deno.test("tow email: a held car whose visit an exit closed is not towed; the same row outside a pause keeps today's rules", async () => {
  const sessions = [{ id: "s1", property_id: "p1", state: "expired", exit_hinted_at: null, exited_at: "2026-11-11T19:30:00Z", normalized_plate: "ABC1234", plate_text: "ABC1234" }];
  const held = violation("v1", "p1", "s1", "2026-11-11T19:00:00Z") as unknown as PendingViolation;
  const db = fakeDb({ plate_sessions: sessions, visitor_passes: [], resident_plates: [] });
  assertEquals(await pendingDecision(db, held, readAt(AFTER), AFTER), { kind: "left", left: { signal: "session_closed", at: "2026-11-11T19:30:00Z" } });
  const stamped = { ...held, id: "v2", session_id: null, left_before_tow_at: "2026-11-11T19:40:00Z" };
  assertEquals(await pendingDecision(db, stamped, readAt(AFTER), AFTER), { kind: "left", left: { signal: "violation_left", at: "2026-11-11T19:40:00Z" } });
  // p2 was never paused: the session-closed and left_before_tow_at signals are not part of its rules.
  const p2 = { ...held, property_id: "p2" };
  assertEquals(await pendingDecision(fakeDb({ plate_sessions: [{ ...sessions[0], property_id: "p2" }], visitor_passes: [], resident_plates: [] }), p2, readAt(AFTER), AFTER), { kind: "send" });
  // An exit hint still stops any row, paused or not.
  const hinted = fakeDb({ plate_sessions: [{ ...sessions[0], exit_hinted_at: "2026-11-11T20:58:00Z", exited_at: null }], visitor_passes: [] });
  assertEquals(await pendingDecision(hinted, p2, readAt(AFTER), AFTER), { kind: "left", left: { signal: "session_exit", at: "2026-11-11T20:58:00Z" } });
});

Deno.test("tow email: a held car with a parking pass whose dismiss fails is left as it was (no re-point), retried next tick, never sent", async () => {
  const violations = [violation("v1", "p1", "s1", "2026-11-11T19:00:00Z")];
  const sessions = [{ id: "s1", property_id: "p1", state: "expired", visitor_pass_id: "old1", exit_hinted_at: null, exited_at: null, normalized_plate: "ABC1234", plate_text: "ABC1234" }];
  const passes = [{ id: "new1", property_id: "p1", plate_text: "ABC1234", back_plate: null, valid_from: "2026-11-11T20:00:00Z", valid_until: "2026-11-12T20:00:00Z", cancelled_at: null, status: "active" }];
  const tables = { alpr_violations: violations, plate_sessions: sessions, visitor_passes: passes, resident_plates: [] as Row[], enforcement_pauses: [PAUSE as Row] };
  const broken = fakeDb(tables, { failUpdates: ["alpr_violations"] });
  const { rows, pauses } = await pendingAt(broken, AFTER);
  const d = await pendingDecision(broken, rows[0], pauses, AFTER);
  if (d.kind !== "covered") throw new Error(`expected covered, got ${d.kind}`);
  assertEquals(await closeCoveredViolation(broken, rows[0], d, AFTER), "failed");
  // Nothing moved: the session is still the expired one the violation hangs off.
  assertEquals([sessions[0].state, sessions[0].visitor_pass_id], ["expired", "old1"]);
  assertEquals([violations[0].status, violations[0].dispatched_at], ["pending", null]);
  // The next tick decides "covered" again, never "send".
  const next = await pendingAt(fakeDb(tables), new Date("2026-11-11T21:04:00Z"));
  assertEquals(await pendingDecision(fakeDb(tables), next.rows[0], next.pauses, new Date("2026-11-11T21:04:00Z")),
    { kind: "covered", cover: { kind: "pass", id: "new1" }, sessionId: "s1" });
});

Deno.test("tow email: a covered row already dispatched elsewhere is not re-pointed and is not a failure", async () => {
  const violations = [{ ...violation("v1", "p1", "s1", "2026-11-11T19:00:00Z"), dispatched_at: "2026-11-11T21:00:30Z" }];
  const sessions = [{ id: "s1", property_id: "p1", state: "expired", visitor_pass_id: "old1" }];
  const db = fakeDb({ alpr_violations: violations, plate_sessions: sessions });
  const r = await closeCoveredViolation(db, violations[0] as unknown as PendingViolation, { cover: { kind: "pass", id: "new1" }, sessionId: "s1" }, AFTER);
  assertEquals(r, "not_pending");
  assertEquals([sessions[0].state, sessions[0].visitor_pass_id], ["expired", "old1"]);
});

Deno.test("coverCloseHealth: a failed dismiss of a covered car fails the heartbeat; none passes", () => {
  assertEquals(coverCloseHealth(0), null);
  assertEquals(coverCloseHealth(2), "covered_close_failed: 2 held violations with a parking pass could not be closed; retrying next tick");
});

// ── already in motion before the pause (Gabe, 2026-11-17) ──────────────────
// A pause holds only what was not yet sent. A camera flag whose tow notice went
// out before starts_at goes ahead during the pause: the sweep never holds it,
// never re-checks it at the pause end, and never sends it again.

Deno.test("sent before the pause: a tow notice dispatched before starts_at is never picked during or after the pause (never held, re-held or re-sent)", async () => {
  const sent = { ...violation("v1", "p1", "s1", "2026-11-11T17:40:00Z"), dispatched_at: "2026-11-11T17:50:00Z", status: "dispatched", dispatch_attempts: 1 };
  const held = violation("v2", "p1", "s2", "2026-11-11T19:00:00Z");
  const violations = [sent, held];
  const sessions = [
    { id: "s1", property_id: "p1", state: "expired", exit_hinted_at: null, exited_at: null, normalized_plate: "ABC1234", plate_text: "ABC1234" },
    { id: "s2", property_id: "p1", state: "expired", exit_hinted_at: null, exited_at: null, normalized_plate: "XYZ789", plate_text: "XYZ789" },
  ];
  // The car with the notice already out even renews during the pause: still nothing to do here (the stand-down path owns it).
  const passes = [{ id: "new1", property_id: "p1", plate_text: "ABC1234", back_plate: null, valid_from: "2026-11-11T19:30:00Z", valid_until: "2026-11-12T19:30:00Z", cancelled_at: null, status: "active" }];
  const tables = () => ({ alpr_violations: violations, plate_sessions: sessions, visitor_passes: passes, resident_plates: [] as Row[], enforcement_pauses: [PAUSE as Row] });
  assertEquals((await pendingAt(fakeDb(tables()), DURING)).rows, []);
  const after = await pendingAt(fakeDb(tables()), AFTER);
  assertEquals(after.rows.map(r => r.id), ["v2"]); // only the row the pause held
  // The sent row is exactly as it was: no attempt burned, not dismissed, not re-pointed.
  assertEquals([sent.status, sent.dispatched_at, sent.dispatch_attempts], ["dispatched", "2026-11-11T17:50:00Z", 1]);
  assertEquals(sessions[0].state, "expired");
});

Deno.test("sent before the pause: an overstay already fired (session claimed) is never an overstay candidate again, during or after", async () => {
  const fired = { ...regSession("s1", "p1", "ABC1234", "old1"), state: "expired" };
  const waiting = regSession("s2", "p1", "XYZ789", "old2");
  const ids = async (at: Date) => (await overstayCandidates(fakeDb({ plate_sessions: [fired, waiting] }), readAt(at))).map(s => s.id);
  assertEquals(await ids(DURING), []);
  assertEquals(await ids(AFTER), ["s2"]);
});

// ── go-live (tow-email path) ───────────────────────────────────────────────
// Norman-style property: go-live 2026-12-01, which starts 05:00 UTC.
const GO_LIVE = "2026-12-01";
const D1 = new Date("2026-12-01T15:00:00Z");
const NO_PAUSE: PauseRead = { ok: true, missing: false, ...pausesFromRows([], D1, 24) };
const glViolation = (id: string, created_at: string, go_live_date: string | null | undefined): Row => ({
  ...violation(id, "pg", null, created_at),
  ...(go_live_date === undefined ? {} : { properties: { property_type: "apartment", go_live_date } }),
});
const glTables = (rows: Row[]) => ({ alpr_violations: rows, plate_sessions: [] as Row[], visitor_passes: [] as Row[], resident_plates: [] as Row[], enforcement_pauses: [] as Row[] });

Deno.test("go-live: a violation from before go-live is closed with no tow email and never comes back after go-live", async () => {
  const rows = [glViolation("v1", "2026-11-30T23:00:00Z", GO_LIVE)];
  const db = fakeDb(glTables(rows));
  const picked = await pendingAt(db, D1);
  assertEquals(picked.rows.map(r => r.id), ["v1"]);
  const d = await pendingDecision(db, picked.rows[0], picked.pauses, D1);
  assertEquals(d, { kind: "before_go_live", goLiveDate: GO_LIVE });
  assertEquals(await dismissBeforeGoLive(db, picked.rows[0], GO_LIVE, D1), "closed");
  assertEquals([rows[0].status, rows[0].action_taken, rows[0].action_channel, rows[0].dispatched_at], ["dismissed", "no_tow", "auto_before_go_live", null]);
  assertEquals(rows[0].left_before_tow_email_sent_at, D1.toISOString());
  // Out of the queue for good: a week after go-live it is not a candidate.
  assertEquals((await pendingAt(fakeDb(glTables(rows)), new Date("2026-12-08T15:00:00Z"))).rows, []);
});

Deno.test("go-live: the boundary is 00:00 Eastern on the go-live day", async () => {
  const db = fakeDb(glTables([]));
  const at = (created_at: string) => pendingDecision(db, glViolation("v", created_at, GO_LIVE) as unknown as PendingViolation, NO_PAUSE, D1);
  assertEquals((await at("2026-12-01T04:59:59Z")).kind, "before_go_live");
  assertEquals((await at("2026-12-01T05:00:00Z")).kind, "send");
});

Deno.test("go-live: a property going live later (2027-01-01) sends nothing now", async () => {
  const db = fakeDb(glTables([]));
  const v = glViolation("v", "2026-12-15T15:00:00Z", "2027-01-01") as unknown as PendingViolation;
  assertEquals(await pendingDecision(db, v, NO_PAUSE, new Date("2026-12-15T15:10:00Z")), { kind: "before_go_live", goLiveDate: "2027-01-01" });
});

Deno.test("go-live: no go_live_date (or no property row) keeps today's rules", async () => {
  const db = fakeDb(glTables([]));
  for (const gl of [null, undefined] as const) {
    const v = glViolation("v", "2020-01-01T00:00:00Z", gl) as unknown as PendingViolation;
    assertEquals(await pendingDecision(db, v, NO_PAUSE, D1), { kind: "send" });
  }
  // The embed as PostgREST returns it for a to-one join can be an array too.
  assertEquals(goLiveDateOf({ properties: [{ go_live_date: GO_LIVE }] }), GO_LIVE);
  assertEquals(goLiveDateOf({ properties: null }), null);
});

Deno.test("go-live: a violation from before go-live, held by a pause over go-live midnight, is still never sent", async () => {
  // Paused 11/30 20:00 Eastern → 12/01 12:00 Eastern; the violation was created during it, before go-live.
  const pause = { ...PAUSE, property_id: "pg", starts_at: "2026-12-01T01:00:00Z", ends_at: "2026-12-01T17:00:00Z" };
  const rows = [glViolation("v1", "2026-12-01T02:00:00Z", GO_LIVE)];
  const tables = () => ({ ...glTables(rows), enforcement_pauses: [pause as Row] });
  const after = new Date("2026-12-01T17:01:00Z");
  const picked = await pendingAt(fakeDb(tables()), after);
  assertEquals(picked.rows.map(r => r.id), ["v1"]);
  assertEquals((await pendingDecision(fakeDb(tables()), picked.rows[0], picked.pauses, after)).kind, "before_go_live");
});

Deno.test("go-live: a row already sent by someone else is left alone; a failed close is retried, never sent", async () => {
  const sent: Row[] = [{ ...glViolation("v1", "2026-11-30T23:00:00Z", GO_LIVE), dispatched_at: "2026-11-30T23:10:00Z" }];
  assertEquals(await dismissBeforeGoLive(fakeDb(glTables(sent)), sent[0] as unknown as PendingViolation, GO_LIVE, D1), "not_pending");
  assertEquals(sent[0].status, "pending");
  const rows = [glViolation("v2", "2026-11-30T23:00:00Z", GO_LIVE)];
  assertEquals(await dismissBeforeGoLive(fakeDb(glTables(rows), { failUpdates: ["alpr_violations"] }), rows[0] as unknown as PendingViolation, GO_LIVE, D1), "failed");
  assertEquals(rows[0].status, "pending");
  // Next tick: same decision, no other read needed.
  assertEquals((await pendingDecision(fakeDb(glTables(rows)), rows[0] as unknown as PendingViolation, NO_PAUSE, D1)).kind, "before_go_live");
});

Deno.test("go-live: the overstay candidates carry go_live_date, and an overstay written before go-live is born closed", async () => {
  const sessions: Row[] = [{ ...regSession("s1", "pg", "ABC1234", "pass1"), properties: { property_type: "apartment", go_live_date: GO_LIVE } }];
  const [s] = await overstayCandidates(fakeDb({ plate_sessions: sessions }), NO_PAUSE);
  assertEquals(goLiveDateOf(s), GO_LIVE);
  const f = beforeGoLiveFields(D1);
  assertEquals([f.status, f.action_taken, f.action_channel, f.sms_sent_at], ["dismissed", "no_tow", "auto_before_go_live", D1.toISOString()]);
  // Born closed = never a dispatch candidate.
  const born: Row[] = [{ ...glViolation("v9", "2026-11-30T23:00:00Z", GO_LIVE), ...f }];
  assertEquals((await pendingAt(fakeDb(glTables(born)), D1)).rows, []);
});

Deno.test("go-live overstay: keyed on the pass's end, so a pause that held it past go-live midnight still never sends", async () => {
  // Paused 11/30 20:00 → 12/01 12:00 Eastern; the pass ran out 11/30 22:00 Eastern; swept after the pause.
  const pause = { ...PAUSE, property_id: "pg", starts_at: "2026-12-01T01:00:00Z", ends_at: "2026-12-01T17:00:00Z" };
  const after = new Date("2026-12-01T17:01:00Z");
  const pauses: PauseRead = { ok: true, missing: false, ...pausesFromRows([pause], after, 24) };
  const s = { ...regSession("s1", "pg", "ABC1234", "old1"), properties: { property_type: "apartment", go_live_date: GO_LIVE } } as unknown as OverstaySession;
  const db = fakeDb({ visitor_passes: [], resident_plates: [] });
  assertEquals(await overstayAction(db, pauses, s, "2026-12-01T03:00:00Z", after), { kind: "before_go_live", goLiveDate: GO_LIVE });
  // A pass that ran out after go-live fires as before; so does any pass at a property with no go_live_date.
  assertEquals(await overstayAction(db, NO_PAUSE, s, "2026-12-01T05:00:00Z", D1), { kind: "fire" });
  const noDate = { ...s, properties: { property_type: "apartment", go_live_date: null } } as unknown as OverstaySession;
  assertEquals(await overstayAction(db, NO_PAUSE, noDate, "2026-11-30T03:00:00Z", D1), { kind: "fire" });
});

Deno.test("go-live overstay: a car that renewed during the pause is re-pointed first, so its new pass is still watched", async () => {
  const pause = { ...PAUSE, property_id: "pg", starts_at: "2026-12-01T01:00:00Z", ends_at: "2026-12-01T17:00:00Z" };
  const after = new Date("2026-12-01T17:01:00Z");
  const pauses: PauseRead = { ok: true, missing: false, ...pausesFromRows([pause], after, 24) };
  const s = { ...regSession("s1", "pg", "ABC1234", "old1"), properties: { property_type: "apartment", go_live_date: GO_LIVE } } as unknown as OverstaySession;
  const passes = [{ id: "new1", property_id: "pg", plate_text: "ABC1234", back_plate: null, valid_from: "2026-12-01T04:00:00Z", valid_until: "2026-12-03T04:00:00Z", cancelled_at: null, status: "active" }];
  assertEquals(await overstayAction(fakeDb({ visitor_passes: passes, resident_plates: [] }), pauses, s, "2026-12-01T03:00:00Z", after), { kind: "cover", cover: { kind: "pass", id: "new1" } });
});

Deno.test("go-live tow email: a held pre-go-live violation on a car now covered is re-pointed (covered), not just dismissed", async () => {
  const pause = { ...PAUSE, property_id: "pg", starts_at: "2026-12-01T01:00:00Z", ends_at: "2026-12-01T17:00:00Z" };
  const after = new Date("2026-12-01T17:01:00Z");
  const rows = [{ ...glViolation("v1", "2026-12-01T03:05:00Z", GO_LIVE), session_id: "s1" }];
  const sessions = [{ id: "s1", property_id: "pg", state: "expired", exit_hinted_at: null, exited_at: null, normalized_plate: "ABC1234", plate_text: "ABC1234" }];
  const passes = [{ id: "new1", property_id: "pg", plate_text: "ABC1234", back_plate: null, valid_from: "2026-12-01T04:00:00Z", valid_until: "2026-12-03T04:00:00Z", cancelled_at: null, status: "active" }];
  const db = fakeDb({ ...glTables(rows), plate_sessions: sessions, visitor_passes: passes, enforcement_pauses: [pause as Row] });
  const picked = await pendingAt(db, after);
  assertEquals((await pendingDecision(db, picked.rows[0], picked.pauses, after)).kind, "covered");
});

Deno.test("go-live truck-plaza pass overstay: keyed on the pass's end, before go-live beats stale, none without a date", () => {
  const stale = "2026-12-01T09:00:00Z"; // now − 6 h
  assertEquals(passOverstayKind(GO_LIVE, "2026-12-01T04:59:40Z", stale), "before_go_live");
  assertEquals(passOverstayKind(GO_LIVE, "2026-12-01T05:10:00Z", stale), "stale");
  assertEquals(passOverstayKind(GO_LIVE, "2026-12-01T12:00:00Z", stale), "pending");
  assertEquals(passOverstayKind(null, "2026-11-01T00:00:00Z", stale), "stale");
  assertEquals(passOverstayKind(null, "2026-12-01T12:00:00Z", stale), "pending");
});

// ── overstay: exact-plate renewal at apartments (Norman Lofts, 2026-11-30) ──
// A guest who renews gets a new pass row while the car stays parked; gate
// cameras never re-read a parked car, so the session still points at the old
// pass. Exact plate only: the one-character-off rule above stays pinned.

const aptSession = (plate: string, type = "apartment") =>
  ({ ...regSession("s1", "pa", plate, "old1"), properties: { property_type: type, go_live_date: "2026-11-01" } }) as unknown as OverstaySession;
const livePass = (id: string, plate: string, extra: Row = {}): Row => ({
  id, property_id: "pa", plate_text: plate, back_plate: null, valid_from: "2026-12-01T19:00:00Z", valid_until: "2026-12-04T19:00:00Z", cancelled_at: null, status: "active", ...extra,
});
const RENEW_NOW = new Date("2026-12-02T04:20:00Z");
const NO_PAUSE_HERE: PauseRead = { ok: true, missing: false, ...pausesFromRows([], RENEW_NOW, 24) };

Deno.test("renewal: an apartment overstay whose car holds a newer live pass with exactly its plate is re-pointed, not fired", async () => {
  const sessions: Row[] = [{ ...regSession("s1", "pa", "MFY7201", "old1"), properties: { property_type: "apartment", go_live_date: "2026-11-01" } }];
  const db = fakeDb({ plate_sessions: sessions, visitor_passes: [livePass("old1", "MFY7201", { valid_until: "2026-12-02T04:10:20Z" }), livePass("new1", "mfy-7201")], resident_plates: [] });
  const action = await overstayAction(db, NO_PAUSE_HERE, sessions[0] as unknown as OverstaySession, "2026-12-02T04:10:20Z", RENEW_NOW);
  assertEquals(action, { kind: "renewed", cover: { kind: "pass", id: "new1" } });
  if (action.kind !== "renewed") throw new Error("unreachable");
  assertEquals(await repointSession(db, "s1", "registered", action.cover, RENEW_NOW), true);
  assertEquals([sessions[0].state, sessions[0].visitor_pass_id], ["registered", "new1"]);
});

Deno.test("renewal: an exact match on the back plate, or an approved resident plate, counts too", async () => {
  const back = fakeDb({ visitor_passes: [livePass("new1", "ZZZ999", { back_plate: "MFY7201" })], resident_plates: [] });
  assertEquals(await apartmentRenewalCover(back, aptSession("MFY7201"), RENEW_NOW), { kind: "pass", id: "new1" });
  const res = fakeDb({ visitor_passes: [], resident_plates: [{ id: "r1", property_id: "pa", plate_text: "MFY 7201", back_plate: null, status: "approved", active: true }] });
  assertEquals(await overstayAction(res, NO_PAUSE_HERE, aptSession("MFY7201"), "2026-12-02T04:10:20Z", RENEW_NOW), { kind: "renewed", cover: { kind: "resident", id: "r1" } });
  const pending = fakeDb({ visitor_passes: [], resident_plates: [{ id: "r1", property_id: "pa", plate_text: "MFY7201", back_plate: null, status: "pending", active: true }] });
  assertEquals(await apartmentRenewalCover(pending, aptSession("MFY7201"), RENEW_NOW), null);
});

Deno.test("renewal: another car one confusable character off never suppresses the overstay (exact only)", async () => {
  // MFY7201 vs MFY201 (the OCR twin on 11-29) and a 0/O confusable: both still fire.
  const db = fakeDb({ visitor_passes: [livePass("other", "MFY72O1"), livePass("twin", "MFY201")], resident_plates: [{ id: "r1", property_id: "pa", plate_text: "MFY7Z01", back_plate: null, status: "approved", active: true }] });
  assertEquals(await apartmentRenewalCover(db, aptSession("MFY7201"), RENEW_NOW), null);
  assertEquals(await overstayAction(db, NO_PAUSE_HERE, aptSession("MFY7201"), "2026-12-02T04:10:20Z", RENEW_NOW), { kind: "fire" });
});

Deno.test("renewal: a pass that is not live (ended, not started, cancelled, another property, the session's own) does not count", async () => {
  const db = fakeDb({ visitor_passes: [
    livePass("old1", "MFY7201"), // the session's own pass
    livePass("ended", "MFY7201", { valid_until: "2026-12-02T04:00:00Z" }),
    livePass("future", "MFY7201", { valid_from: "2026-12-03T00:00:00Z" }),
    livePass("cancelled", "MFY7201", { cancelled_at: "2026-12-01T20:00:00Z" }),
    livePass("revoked", "MFY7201", { status: "revoked" }),
    livePass("elsewhere", "MFY7201", { property_id: "pb" }),
  ], resident_plates: [] });
  assertEquals(await apartmentRenewalCover(db, aptSession("MFY7201"), RENEW_NOW), null);
});

Deno.test("renewal: a truck plaza overstay is unchanged even with an exact live pass", async () => {
  const db = fakeDb({ visitor_passes: [livePass("new1", "MFY7201")], resident_plates: [] });
  assertEquals(await apartmentRenewalCover(db, aptSession("MFY7201", "truck_plaza"), RENEW_NOW), null);
  assertEquals(await overstayAction(db, NO_PAUSE_HERE, aptSession("MFY7201", "truck_plaza"), "2026-12-02T04:10:20Z", RENEW_NOW), { kind: "fire" });
});

Deno.test("renewal: a failed pass read holds the overstay this tick (no tow email on a guess)", async () => {
  const db = fakeDb({ visitor_passes: [], resident_plates: [] }, { failReads: ["visitor_passes"] });
  assertEquals(await overstayAction(db, NO_PAUSE_HERE, aptSession("MFY7201"), "2026-12-02T04:10:20Z", RENEW_NOW), { kind: "hold", reason: "renewal_lookup_failed" });
});

Deno.test("renewal: re-pointing beats writing a pre-go-live overstay, so the new pass is still watched", async () => {
  const s = { ...regSession("s1", "pa", "MFY7201", "old1"), properties: { property_type: "apartment", go_live_date: "2026-12-01" } } as unknown as OverstaySession;
  const db = fakeDb({ visitor_passes: [livePass("new1", "MFY7201", { valid_from: "2026-11-30T19:00:00Z" })], resident_plates: [] });
  assertEquals(await overstayAction(db, NO_PAUSE_HERE, s, "2026-11-30T23:00:00Z", RENEW_NOW), { kind: "renewed", cover: { kind: "pass", id: "new1" } });
});

Deno.test("renewal: the sweep wires the renewed and hold outcomes in before any violation is written", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const body = src.slice(src.indexOf("async function overstayExpiry("), src.indexOf("async function closeRegistered("));
  const renewed = body.indexOf('action.kind === "renewed"'), hold = body.indexOf('action.kind === "hold"');
  const firstWrite = body.indexOf("createViolationAndDispatch(");
  assertEquals(renewed > 0 && hold > 0 && renewed < firstWrite && hold < firstWrite, true);
  assertEquals(/action\.kind === "renewed"\) \{\s*if \(await repointSession\(db, s\.id, "registered", action\.cover, new Date\(\)\)\)/.test(body), true);
});

// ── Review fix (2026-11-30): a renewal cover on a car that came back ──────
// A guest's car left unseen on pass A (S1), returned and registered pass B,
// and the entry read opened S2. Re-pointing S1 to B would leave two open
// visits on B: the camera side closes (and cancels B on) only one, so the
// other would email the tow company about a car that left.
import { closeStaleRenewalSession, renewalHoldHealth, staleRenewalSession } from "./pause_hold.ts";

const reSession = (id: string, pass: string, entered_at: string, last_detected_at: string | null = null, extra: Row = {}): Row => ({
  ...regSession(id, "pa", "MFY7201", pass), entered_at, last_detected_at, properties: { property_type: "apartment", go_live_date: "2026-11-01" }, ...extra,
});
const OLD_END = "2026-12-02T04:10:20Z";

Deno.test("renewal (re-entry): another open visit already on the found pass makes this one stale: closed at its last sighting, never re-pointed", async () => {
  const s1 = reSession("s1", "old1", "2026-12-01T10:00:00Z", "2026-12-01T10:05:00Z");
  const s2 = reSession("s2", "new1", "2026-12-01T20:00:00Z");
  const passes = [livePass("old1", "MFY7201", { valid_until: OLD_END }), livePass("new1", "MFY7201")];
  const db = fakeDb({ plate_sessions: [s1, s2], visitor_passes: passes, resident_plates: [] });
  const action = await overstayAction(db, NO_PAUSE_HERE, s1 as unknown as OverstaySession, OLD_END, RENEW_NOW);
  assertEquals(action, { kind: "reentered", cover: { kind: "pass", id: "new1" } });
  assertEquals(await closeStaleRenewalSession(db, s1 as unknown as OverstaySession, RENEW_NOW), true);
  // Closed clean at the last sighting; the old pass is not cancelled, no hold is written; S2 untouched.
  assertEquals([s1.state, s1.exited_at, s1.visitor_pass_id], ["closed_clean", "2026-12-01T10:05:00Z", "old1"]);
  assertEquals([s2.state, s2.exited_at, s2.visitor_pass_id], ["registered", null, "new1"]);
  assertEquals(passes.map(p => p.cancelled_at), [null, null]);
  // A second close is a no-op (guarded on registered and open).
  assertEquals(await closeStaleRenewalSession(db, s1 as unknown as OverstaySession, RENEW_NOW), false);
});

Deno.test("renewal (re-entry): both visits on the old pass: the older one closes, the newer one is re-pointed, in either order", async () => {
  for (const order of [["s1", "s2"], ["s2", "s1"]]) {
    const s1 = reSession("s1", "old1", "2026-12-01T10:00:00Z", null);
    const s2 = reSession("s2", "old1", "2026-12-01T20:00:00Z");
    const db = fakeDb({ plate_sessions: [s1, s2], visitor_passes: [livePass("old1", "MFY7201", { valid_until: OLD_END }), livePass("new1", "MFY7201")], resident_plates: [] });
    const byId: Record<string, Row> = { s1, s2 };
    for (const id of order) {
      const s = byId[id] as unknown as OverstaySession;
      const a = await overstayAction(db, NO_PAUSE_HERE, s, OLD_END, RENEW_NOW);
      if (a.kind === "reentered") await closeStaleRenewalSession(db, s, RENEW_NOW);
      else if (a.kind === "renewed") await repointSession(db, s.id, "registered", a.cover, RENEW_NOW);
      else throw new Error(`unexpected ${a.kind}`);
    }
    // One open visit on the new pass, whatever the order; the stale one closed at entry (no sighting).
    assertEquals([s1.state, s1.exited_at], ["closed_clean", "2026-12-01T10:00:00Z"], order.join(">"));
    assertEquals([s2.state, s2.exited_at, s2.visitor_pass_id], ["registered", null, "new1"], order.join(">"));
  }
});

Deno.test("renewal (re-entry): a closed visit, an older one, or one at another property does not make the session stale", async () => {
  const s1 = reSession("s1", "old1", "2026-12-01T10:00:00Z");
  const others = [
    reSession("closed", "new1", "2026-12-01T20:00:00Z", null, { exited_at: "2026-12-01T21:00:00Z", state: "closed_clean" }),
    reSession("older", "old0", "2026-12-01T08:00:00Z"),
    reSession("elsewhere", "new1", "2026-12-01T20:00:00Z", null, { property_id: "pb" }),
    reSession("otherplate", "zzz", "2026-12-01T20:00:00Z", null, { normalized_plate: "MFY7202", plate_text: "MFY7202" }),
  ];
  const db = fakeDb({ plate_sessions: [s1, ...others], visitor_passes: [livePass("new1", "MFY7201")], resident_plates: [] });
  assertEquals(await staleRenewalSession(db, s1 as unknown as OverstaySession, { kind: "pass", id: "new1" }), false);
  assertEquals(await overstayAction(db, NO_PAUSE_HERE, s1 as unknown as OverstaySession, OLD_END, RENEW_NOW), { kind: "renewed", cover: { kind: "pass", id: "new1" } });
});

Deno.test("renewal (re-entry): a resident-plate cover with a newer open visit of the same plate is stale too; a failed read holds", async () => {
  const s1 = reSession("s1", "old1", "2026-12-01T10:00:00Z");
  const s2 = reSession("s2", "x", "2026-12-01T20:00:00Z", null, { state: "resident", visitor_pass_id: null });
  const res = [{ id: "r1", property_id: "pa", plate_text: "MFY7201", back_plate: null, status: "approved", active: true }];
  const db = fakeDb({ plate_sessions: [s1, s2], visitor_passes: [], resident_plates: res });
  assertEquals(await overstayAction(db, NO_PAUSE_HERE, s1 as unknown as OverstaySession, OLD_END, RENEW_NOW), { kind: "reentered", cover: { kind: "resident", id: "r1" } });
  const failing = fakeDb({ plate_sessions: [s1, s2], visitor_passes: [], resident_plates: res }, { failReads: ["plate_sessions"] });
  assertEquals(await overstayAction(failing, NO_PAUSE_HERE, s1 as unknown as OverstaySession, OLD_END, RENEW_NOW), { kind: "hold", reason: "renewal_lookup_failed" });
});

Deno.test("renewal (review fix): held overstays turn the heartbeat red; the sweep closes a re-entered visit before any violation is written and counts holds", async () => {
  assertEquals(renewalHoldHealth(0), null);
  assertEquals(/^renewal_lookup_failed n=3:/.test(renewalHoldHealth(3) ?? ""), true);
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const body = src.slice(src.indexOf("async function overstayExpiry("), src.indexOf("async function closeRegistered("));
  const reentered = body.indexOf('action.kind === "reentered"');
  assertEquals(reentered > 0 && reentered < body.indexOf("createViolationAndDispatch("), true);
  assertEquals(/action\.kind === "reentered"\) \{\s*if \(await closeStaleRenewalSession\(db, s, new Date\(\)\)\)/.test(body), true);
  assertEquals(/action\.kind === "hold"\) \{\s*held\+\+;/.test(body), true);
  const tick = src.slice(src.indexOf("Deno.serve("), src.indexOf("await heartbeat(db,"));
  assertEquals(/renewalHoldHealth\(overstayExpired\.held\)/.test(tick), true);
  assertEquals(src.includes("overstay_held: overstayExpired.held"), true);
});

Deno.test("boot dispatch (review fix): a bootDispatch failure is caught in the tick, so the tow-email and close steps still run", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const tick = src.slice(src.indexOf("Deno.serve("), src.indexOf("await heartbeat(db,"));
  assertEquals(/await bootDispatch\(\{ \.\.\.bootDeps\(\), now: tickAt, pauses \}\)\.catch\(/.test(tick), true);
  assertEquals(/\?\? bootError;/.test(tick), true);
});
