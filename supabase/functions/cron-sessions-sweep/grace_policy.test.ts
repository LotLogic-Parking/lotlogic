import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { APARTMENT_GRACE_STALE_HOURS_DEFAULT, graceDecision, holdGraceForPause } from "./grace_policy.ts";

const now = new Date("2026-11-12T17:00:00Z");
const min = (n: number) => new Date(now.getTime() - n * 60_000).toISOString();

Deno.test("truck plaza: a grace visit is thrown away at the expiry minute, kept before it", () => {
  assertEquals(graceDecision({ propertyType: "truck_plaza", enteredAt: min(16), lastDetectedAt: min(1), now, expiryMinutes: 15 }), "close");
  assertEquals(graceDecision({ propertyType: "truck_plaza", enteredAt: min(14), lastDetectedAt: null, now, expiryMinutes: 15 }), "keep");
  assertEquals(graceDecision({ propertyType: null, enteredAt: min(16), lastDetectedAt: null, now, expiryMinutes: 15 }), "close");
});

Deno.test("apartment: a grace visit stays open past the expiry minute (Gabe, 2026-11-12: keep it on screen, red)", () => {
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(16), lastDetectedAt: min(16), now, expiryMinutes: 15 }), "keep");
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(600), lastDetectedAt: min(600), now, expiryMinutes: 15 }), "keep");
});

Deno.test("apartment: closed only once nobody has seen it for the stale window", () => {
  assertEquals(APARTMENT_GRACE_STALE_HOURS_DEFAULT, 24);
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(25 * 60), lastDetectedAt: min(25 * 60), now, expiryMinutes: 15 }), "close");
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(25 * 60), lastDetectedAt: min(5), now, expiryMinutes: 15 }), "keep");
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(25 * 60), lastDetectedAt: null, now, expiryMinutes: 15, staleHours: 30 }), "keep");
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: "junk", lastDetectedAt: null, now, expiryMinutes: 15 }), "keep");
});

Deno.test("apartment after a pause: the stale clock starts no earlier than the pause's end (contrarian P1-2)", () => {
  // Entered 50 h into a 72 h pause, never seen again; the pause ended 1 min ago.
  const pauseEnd = min(1);
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(23 * 60), lastDetectedAt: null, now, expiryMinutes: 15 }), "keep");
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(51 * 60), lastDetectedAt: min(51 * 60), now, expiryMinutes: 15 }), "close");
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(51 * 60), lastDetectedAt: min(51 * 60), now, expiryMinutes: 15, seenFloor: pauseEnd }), "keep");
  // 24 h after the pause ended the normal rule applies again.
  assertEquals(graceDecision({ propertyType: "apartment", enteredAt: min(80 * 60), lastDetectedAt: null, now, expiryMinutes: 15, seenFloor: min(24 * 60) }), "close");
  // The floor never touches a truck plaza.
  assertEquals(graceDecision({ propertyType: "truck_plaza", enteredAt: min(16), lastDetectedAt: null, now, expiryMinutes: 15, seenFloor: pauseEnd }), "close");
});

Deno.test("holdGraceForPause: only a paused apartment that bootDispatch could act on keeps its grace visits", () => {
  assertEquals(holdGraceForPause({ propertyType: "apartment", paused: true, bootable: true }), true);
  assertEquals(holdGraceForPause({ propertyType: "apartment", paused: true, bootable: false }), false); // no exit camera / no drivers: normal stale rule
  assertEquals(holdGraceForPause({ propertyType: "apartment", paused: false, bootable: true }), false);
  assertEquals(holdGraceForPause({ propertyType: "truck_plaza", paused: true, bootable: true }), false);
});

// ── closeStaleResidents (Norman Lofts, 2026-11-30) ────────────────────────
import { APARTMENT_RESIDENT_STALE_HOURS_DEFAULT, closeStaleApartmentResidents, residentStaleDecision } from "./grace_policy.ts";
import { fakeDb, type Row } from "./fake_db.ts";

const hrs = (n: number) => new Date(now.getTime() - n * 3_600_000).toISOString();

Deno.test("resident stale: an apartment resident visit unseen for 48 h closes; under 48 h it is kept", () => {
  assertEquals(APARTMENT_RESIDENT_STALE_HOURS_DEFAULT, 48);
  assertEquals(residentStaleDecision({ propertyType: "apartment", enteredAt: hrs(72), lastDetectedAt: hrs(48), exitHintedAt: null, now }), "close");
  assertEquals(residentStaleDecision({ propertyType: "apartment", enteredAt: hrs(72), lastDetectedAt: hrs(47), exitHintedAt: null, now }), "keep");
  // No sighting since entry: the entry is the last sighting.
  assertEquals(residentStaleDecision({ propertyType: "apartment", enteredAt: hrs(49), lastDetectedAt: null, exitHintedAt: null, now }), "close");
  assertEquals(residentStaleDecision({ propertyType: "apartment", enteredAt: hrs(49), lastDetectedAt: null, exitHintedAt: null, now, staleHours: 72 }), "keep");
});

Deno.test("resident stale: a truck plaza resident is never closed; one with an exit hint is left to closeResident", () => {
  assertEquals(residentStaleDecision({ propertyType: "truck_plaza", enteredAt: hrs(500), lastDetectedAt: hrs(500), exitHintedAt: null, now }), "keep");
  assertEquals(residentStaleDecision({ propertyType: null, enteredAt: hrs(500), lastDetectedAt: hrs(500), exitHintedAt: null, now }), "keep");
  assertEquals(residentStaleDecision({ propertyType: "apartment", enteredAt: hrs(500), lastDetectedAt: hrs(500), exitHintedAt: hrs(499), now }), "keep");
});

Deno.test("resident stale: the sweep closes closed_clean at the last sighting (never now), and touches nothing else", async () => {
  const apt = { property_type: "apartment" };
  const resident = (id: string, extra: Row): Row => ({ id, state: "resident", exited_at: null, exit_hinted_at: null, entered_at: hrs(100), last_detected_at: hrs(60), properties: apt, ...extra });
  const sessions = [
    resident("old", {}),
    resident("never_seen_again", { last_detected_at: null }),
    resident("recent", { last_detected_at: hrs(2) }),
    resident("hinted", { exit_hinted_at: hrs(59) }),
    resident("plaza", { properties: { property_type: "truck_plaza" } }),
    resident("grace", { state: "grace" }),
    resident("registered", { state: "registered" }),
  ];
  const before = sessions.map(s => ({ ...s }));
  const holds: Row[] = [];
  const n = await closeStaleApartmentResidents(fakeDb({ plate_sessions: sessions, plate_holds: holds }), { now, staleHours: 48 });
  assertEquals(n, 2);
  assertEquals([sessions[0].state, sessions[0].exited_at], ["closed_clean", hrs(60)]);
  assertEquals([sessions[1].state, sessions[1].exited_at], ["closed_clean", hrs(100)]);
  for (let i = 2; i < sessions.length; i++) assertEquals(sessions[i], before[i]);
  assertEquals(holds, []); // no cooldown hold for a resident
});

Deno.test("resident stale: a visit that moved out of resident between the read and the close is left alone", async () => {
  const sessions: Row[] = [{ id: "s1", state: "resident", exited_at: null, exit_hinted_at: null, entered_at: hrs(100), last_detected_at: hrs(60), properties: { property_type: "apartment" } }];
  const inner = fakeDb({ plate_sessions: sessions });
  const db = { from(t: string) { const b = inner.from(t); const u = b.update; b.update = (p: unknown) => { sessions[0].exited_at = hrs(1); sessions[0].state = "closed_clean"; return u(p); }; return b; } };
  assertEquals(await closeStaleApartmentResidents(db as never, { now, staleHours: 48 }), 0);
  assertEquals(sessions[0].exited_at, hrs(1));
});

// ── Review fix (2026-11-30): the resident stale close is off unless set ──
import { residentStaleHours } from "./grace_policy.ts";

Deno.test("resident stale (review fix): off unless APARTMENT_RESIDENT_STALE_HOURS is a positive number; the sweep skips it when off", async () => {
  assertEquals(residentStaleHours(undefined), null);
  assertEquals(residentStaleHours(""), null);
  assertEquals(residentStaleHours("abc"), null);
  assertEquals(residentStaleHours("0"), null);
  assertEquals(residentStaleHours("-5"), null);
  assertEquals(residentStaleHours("48"), 48);
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assertEquals(src.includes('residentStaleHours(Deno.env.get("APARTMENT_RESIDENT_STALE_HOURS"))'), true);
  const fn = src.slice(src.indexOf("async function closeStaleResidents("));
  assertEquals(/^async function closeStaleResidents\(\): Promise<number> \{\s*if \(APARTMENT_RESIDENT_STALE_HOURS === null\) return 0;/.test(fn), true);
});

Deno.test("resident stale (review fix): the longest-unseen visits are read first, so recently seen ones cannot fill the 500 rows", async () => {
  const src = await Deno.readTextFile(new URL("./grace_policy.ts", import.meta.url));
  const fn = src.slice(src.indexOf("export async function closeStaleApartmentResidents("));
  assertEquals(/\.order\("last_detected_at", \{ ascending: true, nullsFirst: true \}\)\s*\.limit\(500\)/.test(fn), true);
});
