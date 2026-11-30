import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { pickStrayExits, sweepStrayApartmentExits, type StrayExitRow } from "./exit_sweep.ts";
import type { OpenSessionRow } from "../camera-snapshot/sessions.ts";

const row = (id: string, plate: string, conf: number, t: string, prop = "p1"): StrayExitRow => ({
  id, camera_id: "cam-d", property_id: prop, normalized_plate: plate, plate_text: plate, confidence: conf,
  created_at: `2026-11-13T${t}:00Z`,
});

Deno.test("pickStrayExits: one read per property and plate, oldest first, weak reads dropped", () => {
  const rows = [row("1", "VS2330", 1, "14:29"), row("2", "VS2330", 0.9, "14:29"), row("3", "69620W", 0.75, "14:06"),
    row("4", "LKH2416", 1, "20:36"), row("5", "LKH2416", 1, "20:36", "p2"), row("6", null as unknown as string, 1, "20:37")];
  assertEquals(pickStrayExits(rows, 0.8).map((r) => r.id), ["1", "4", "5"]);
});

// A thenable chain standing in for the supabase-js query builder.
function fakeDb(events: StrayExitRow[], log: string[]) {
  const chain = (table: string, op: string) => {
    const c: Record<string, unknown> = {};
    const self = () => c;
    for (const m of ["select", "is", "eq", "gte", "order", "limit", "update"]) c[m] = self;
    c.then = (res: (v: unknown) => void) => {
      log.push(`${table}.${op}`);
      res(table === "plate_events" && op === "select" ? { data: events, error: null } : { data: null, error: null });
    };
    return c;
  };
  return {
    from: (table: string) => ({
      select: () => chain(table, "select"),
      update: () => chain(table, "update"),
    }),
  } as unknown as Parameters<typeof sweepStrayApartmentExits>[0]["db"];
}

Deno.test("sweep: a stray exit read closes the one open visit it belongs to and is linked to it", async () => {
  const log: string[] = [];
  const visit = { id: "s1", property_id: "p1", normalized_plate: "VS233", plate_text: "VS233", state: "grace", entered_at: "2026-11-13T14:19:00Z", visitor_pass_id: null, resident_plate_id: null, violation_id: null } as OpenSessionRow;
  const closed: string[] = [];
  const out = await sweepStrayApartmentExits({
    db: fakeDb([row("e1", "VS2330", 1, "14:29"), row("e2", "ZZZ999", 1, "14:30")], log),
    now: new Date("2026-11-13T14:40:00Z"),
    find: (_db, _prop, plate, _at) => Promise.resolve(plate === "VS2330" ? { visit, reason: "similar" as const } : null),
    close: (_db, s, cam, ev, at) => { closed.push(`${s.id}:${cam}:${ev}:${at.toISOString()}`); return Promise.resolve("closed_clean" as const); },
  });
  assertEquals(out, { examined: 2, closed: 1 });
  assertEquals(closed, ["s1:cam-d:e1:2026-11-13T14:29:00.000Z"]);
  assertEquals(log, ["plate_events.select", "plate_events.update"]);
});

Deno.test("sweep: a failing close does not stop the rest of the tick", async () => {
  const log: string[] = [];
  const visit = { id: "s1", property_id: "p1", normalized_plate: "A", plate_text: "A", state: "grace", entered_at: "2026-11-13T14:00:00Z", visitor_pass_id: null, resident_plate_id: null, violation_id: null } as OpenSessionRow;
  let calls = 0;
  const out = await sweepStrayApartmentExits({
    db: fakeDb([row("e1", "AB1234", 1, "14:29"), row("e2", "CD5678", 1, "14:30")], log),
    find: () => Promise.resolve({ visit, reason: "exact" as const }),
    close: () => { calls++; return calls === 1 ? Promise.reject(new Error("boom")) : Promise.resolve("closed_clean" as const); },
  });
  assertEquals(out, { examined: 2, closed: 1 });
});

// ── sweepQuickApartmentExits (Norman Lofts, 2026-11-30) ───────────────────
import { fakeDb as tableDb, type Row } from "./fake_db.ts";
import { QUICK_EXIT_CONFIRM_MINUTES_DEFAULT, QUICK_EXIT_WINDOW_SECONDS, quickExitDecision, quickExitRead, sweepQuickApartmentExits } from "./exit_sweep.ts";

const ENTERED = "2026-11-29T20:10:00.000Z";
const plus = (iso: string, seconds: number) => new Date(Date.parse(iso) + seconds * 1000).toISOString();
const APT_P = { property_type: "apartment" };
const graceVisit = (id: string, plate: string, extra: Row = {}): Row => ({
  id, property_id: "p1", normalized_plate: plate, plate_text: plate, entered_at: ENTERED, last_detected_at: plus(ENTERED, 1),
  state: "grace", exited_at: null, visitor_pass_id: null, violation_id: null, exit_hinted_at: null, properties: APT_P, ...extra,
});
const ev = (id: string, session_id: string | null, camera_id: string, created_at: string, extra: Row = {}): Row => ({
  id, session_id, camera_id, created_at, event_type: "exit", property_id: "p1", normalized_plate: null, ...extra,
});
const CAMS: Row[] = [
  { id: "cam-exit", property_id: "p1", orientation: "exit", exit_order: 2, active: true },
  { id: "cam-entry", property_id: "p1", orientation: "entry", exit_order: 1, active: true },
];
const quickRun = (tables: Record<string, Row[]>, now: Date, confirmMinutes?: number) =>
  sweepQuickApartmentExits({ db: tableDb({ alpr_cameras: CAMS, ...tables }), now, confirmMinutes });

Deno.test("quick exit: defaults (10 min confirm, 90 s window, the camera-snapshot apartment parking buffer)", () => {
  assertEquals(QUICK_EXIT_CONFIRM_MINUTES_DEFAULT, 10);
  assertEquals(QUICK_EXIT_WINDOW_SECONDS, 90);
});

Deno.test("quick exit: an unregistered grace visit read leaving 73 s after entry, never read again, closes at the read after 10 min", async () => {
  // Norman RKJ5297 shape (read at +73 s and +76 s, both held by the parking buffer).
  const sessions = [graceVisit("s1", "RKJ5297")];
  const events = [ev("e1", "s1", "cam-exit", plus(ENTERED, 73), { normalized_plate: "RKJ5297" }), ev("e2", "s1", "cam-exit", plus(ENTERED, 76), { normalized_plate: "BC5297" })];
  const out = await quickRun({ plate_sessions: sessions, plate_events: events }, new Date(Date.parse(plus(ENTERED, 76)) + 10 * 60_000));
  assertEquals(out, { examined: 1, closed: 1, failed: 0 });
  // exited_at is the exit read (the last of the burst), never now.
  assertEquals([sessions[0].state, sessions[0].exited_at, sessions[0].exit_camera_id, sessions[0].exit_plate_event_id], ["closed_clean", plus(ENTERED, 76), "cam-exit", "e2"]);
});

Deno.test("quick exit: before the read is 10 min old the visit stays open (confirm window)", async () => {
  const sessions = [graceVisit("s1", "TZ1196")];
  const events = [ev("e1", "s1", "cam-exit", plus(ENTERED, 84))];
  const out = await quickRun({ plate_sessions: sessions, plate_events: events }, new Date(Date.parse(plus(ENTERED, 84)) + 9 * 60_000));
  assertEquals(out, { examined: 1, closed: 0, failed: 0 });
  assertEquals([sessions[0].state, sessions[0].exited_at], ["grace", null]);
  // A shorter confirm window from the env closes it.
  assertEquals((await quickRun({ plate_sessions: sessions, plate_events: events }, new Date(Date.parse(plus(ENTERED, 84)) + 9 * 60_000), 5)).closed, 1);
});

Deno.test("quick exit: a keypad car the entry camera reads again after the exit read stays open (LZF7893 shape)", async () => {
  const sessions = [graceVisit("s1", "LZF7893")];
  const events = [
    ev("e1", "s1", "cam-exit", plus(ENTERED, 60)),
    { id: "e2", session_id: null, camera_id: "cam-entry", created_at: plus(ENTERED, 150), event_type: "entry", property_id: "p1", normalized_plate: "LZF7893" },
  ];
  const out = await quickRun({ plate_sessions: sessions, plate_events: events }, new Date(Date.parse(ENTERED) + 30 * 60_000));
  assertEquals(out, { examined: 1, closed: 0, failed: 0 });
  assertEquals(sessions[0].state, "grace");
});

Deno.test("quick exit: a last_detected_at after the exit read keeps it open; a one-character-off read later does not", async () => {
  const bumped = [graceVisit("s1", "HS2787", { last_detected_at: plus(ENTERED, 300) })];
  const events = [ev("e1", "s1", "cam-exit", plus(ENTERED, 76))];
  const later = new Date(Date.parse(ENTERED) + 30 * 60_000);
  assertEquals((await quickRun({ plate_sessions: bumped, plate_events: events }, later)).closed, 0);
  assertEquals(bumped[0].state, "grace");
  // Only the exact plate counts as seen again.
  const fuzzy = [graceVisit("s2", "HS2787")];
  const fuzzyEvents = [ev("e2", "s2", "cam-exit", plus(ENTERED, 76)), { id: "e3", session_id: null, camera_id: "cam-entry", created_at: plus(ENTERED, 600), event_type: "entry", property_id: "p1", normalized_plate: "RS2783" }];
  assertEquals((await quickRun({ plate_sessions: fuzzy, plate_events: fuzzyEvents }, later)).closed, 1);
});

Deno.test("quick exit: a registered, resident, dispatched or exit-hinted visit, or a truck plaza visit, is never closed by this sweep", async () => {
  const later = new Date(Date.parse(ENTERED) + 30 * 60_000);
  const cases: Row[] = [
    graceVisit("reg", "AAA111", { state: "registered", visitor_pass_id: "vp1" }),
    graceVisit("passed", "AAA112", { visitor_pass_id: "vp2" }),
    graceVisit("res", "AAA113", { state: "resident" }),
    graceVisit("disp", "AAA114", { state: "expired", violation_id: "v1" }),
    graceVisit("viol", "AAA115", { violation_id: "v2" }),
    graceVisit("hint", "AAA116", { exit_hinted_at: plus(ENTERED, 70) }),
    graceVisit("plaza", "AAA117", { properties: { property_type: "truck_plaza" } }),
  ];
  const events = cases.map((c, i) => ev(`e${i}`, c.id as string, "cam-exit", plus(ENTERED, 45)));
  const before = cases.map(c => ({ ...c }));
  const out = await quickRun({ plate_sessions: cases, plate_events: events }, later);
  assertEquals(out, { examined: 0, closed: 0, failed: 0 });
  assertEquals(cases, before);
});

Deno.test("quick exit: only an exit read from an exit-facing camera, inside 90 s of entry, counts; keypad paired reads and later reads do not", async () => {
  const later = new Date(Date.parse(ENTERED) + 30 * 60_000);
  const v = graceVisit("s1", "ABC123");
  assertEquals(quickExitRead(v as never, [ev("a", "s1", "cam-entry", plus(ENTERED, 45))] as never, new Set(["cam-exit"])), null);
  assertEquals(quickExitRead(v as never, [ev("b", "s1", "cam-exit", plus(ENTERED, 90))] as never, new Set(["cam-exit"])), null);
  assertEquals(quickExitRead(v as never, [ev("c", "s1", "cam-exit", plus(ENTERED, -5))] as never, new Set(["cam-exit"])), null);
  assertEquals(quickExitRead(v as never, [ev("d", "other", "cam-exit", plus(ENTERED, 45))] as never, new Set(["cam-exit"])), null);
  assertEquals(quickExitRead(v as never, [ev("e", "s1", "cam-exit", plus(ENTERED, 89))] as never, new Set(["cam-exit"]))?.id, "e");
  // A keypad paired read (event_type 'paired_read', under 20 s after entry) is not an exit read.
  const sessions = [graceVisit("s1", "LFP2311")];
  const out = await quickRun({ plate_sessions: sessions, plate_events: [ev("p", "s1", "cam-exit", plus(ENTERED, 10), { event_type: "paired_read" })] }, later);
  assertEquals(out, { examined: 0, closed: 0, failed: 0 });
  assertEquals(sessions[0].state, "grace");
});

Deno.test("quick exit: a visit that registers between the read and the close is left alone (guarded on state grace)", async () => {
  const sessions = [graceVisit("s1", "MER3534")];
  const tables = { alpr_cameras: CAMS, plate_sessions: sessions, plate_events: [ev("e1", "s1", "cam-exit", plus(ENTERED, 50))] };
  const inner = tableDb(tables);
  // registrationTransition (another tick) promotes the visit just before the close.
  const db = { from(t: string) { const b = inner.from(t); if (t === "plate_sessions") { const u = b.update; b.update = (p: unknown) => { sessions[0].state = "registered"; sessions[0].visitor_pass_id = "vp1"; return u(p); }; } return b; } };
  const out = await sweepQuickApartmentExits({ db: db as never, now: new Date(Date.parse(ENTERED) + 30 * 60_000) });
  assertEquals(out, { examined: 1, closed: 0, failed: 0 });
  assertEquals([sessions[0].state, sessions[0].exited_at], ["registered", null]);
});

Deno.test("quick exit: a failed read is counted and never thrown, so the rest of the tick runs", async () => {
  const sessions = [graceVisit("s1", "ABC123")];
  const out = await sweepQuickApartmentExits({ db: tableDb({ plate_sessions: sessions, plate_events: [], alpr_cameras: CAMS }, { failReads: ["plate_events"] }), now: new Date(Date.parse(ENTERED) + 30 * 60_000) });
  assertEquals(out, { examined: 0, closed: 0, failed: 1 });
  assertEquals(sessions[0].state, "grace");
});

Deno.test("quickExitDecision: wait, close, seen again", () => {
  const readAt = ENTERED;
  const at = (min: number) => new Date(Date.parse(readAt) + min * 60_000);
  assertEquals(quickExitDecision({ readAt, lastDetectedAt: null, seenAfter: false, now: at(9.9), confirmMinutes: 10 }), "wait");
  assertEquals(quickExitDecision({ readAt, lastDetectedAt: null, seenAfter: false, now: at(10), confirmMinutes: 10 }), "close");
  assertEquals(quickExitDecision({ readAt, lastDetectedAt: plus(readAt, 1), seenAfter: false, now: at(60), confirmMinutes: 10 }), "seen_again");
  assertEquals(quickExitDecision({ readAt, lastDetectedAt: readAt, seenAfter: false, now: at(60), confirmMinutes: 10 }), "close");
  assertEquals(quickExitDecision({ readAt, lastDetectedAt: null, seenAfter: true, now: at(60), confirmMinutes: 10 }), "seen_again");
});

Deno.test("quick exit: the sweep runs in the tick before bootDispatch, and no existing step moved", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const tick = src.slice(src.indexOf("Deno.serve("), src.indexOf("await heartbeat(db,"));
  const order = ["registrationTransition()", "bootRegistrations(bootDeps())", "sweepQuickApartmentExits(", "bootDispatch(", "graceExpiry(pauses)", "overstayExpiry(pauses)",
    "sweepUnexitedPassesForOverstay()", "sweepWeakPlateReads()", "sweepStrayApartmentExits(", "dispatchPendingViolations(fanoutBudget)", "sweepPendingStandDowns(fanoutBudget)",
    "bootStandDowns(bootDeps())", "closeRegistered()", "closeResident()", "closeExpired()"];
  const at = order.map(call => tick.indexOf(call));
  assertEquals(at.every(i => i > 0), true, JSON.stringify(at));
  assertEquals([...at].sort((a, b) => a - b), at);
});

Deno.test("quick exit (review fix): an exit-camera paired_read 60 s after entry is the car leaving and closes the visit (Mayfield f7a90a57 shape)", async () => {
  const later = new Date(Date.parse(ENTERED) + 30 * 60_000);
  const sessions = [graceVisit("s1", "LFP2311")];
  const out = await quickRun({ plate_sessions: sessions, plate_events: [ev("p", "s1", "cam-exit", plus(ENTERED, 60), { event_type: "paired_read" })] }, later);
  assertEquals(out, { examined: 1, closed: 1, failed: 0 });
  assertEquals([sessions[0].state, sessions[0].exited_at, sessions[0].exit_plate_event_id], ["closed_clean", plus(ENTERED, 60), "p"]);
  // From the entry camera it is not.
  const entryCam = [graceVisit("s2", "LFP2312")];
  assertEquals(await quickRun({ plate_sessions: entryCam, plate_events: [ev("q", "s2", "cam-entry", plus(ENTERED, 60), { event_type: "paired_read" })] }, later), { examined: 0, closed: 0, failed: 0 });
  assertEquals(entryCam[0].state, "grace");
});

Deno.test("quick exit (review fix): the newest open grace visits are read first, so a backlog cannot crowd out the ones bootDispatch is about to act on", async () => {
  const src = await Deno.readTextFile(new URL("./exit_sweep.ts", import.meta.url));
  const fn = src.slice(src.indexOf("export async function sweepQuickApartmentExits("));
  assertEquals(/\.order\("entered_at", \{ ascending: false \}\)\s*\.limit\(QUICK_EXIT_MAX_VISITS\)/.test(fn), true);
});
