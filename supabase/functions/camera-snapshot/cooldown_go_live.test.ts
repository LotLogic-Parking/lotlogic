import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { fakeDb, type Row } from "../cron-sessions-sweep/fake_db.ts";
import { findCooldownPriorSession } from "./sessions.ts";

// A registered visit (parking pass) that parked 2 h and left at `exited_at`.
const visit = (id: string, exited_at: string): Row => ({
  id, property_id: "pg", normalized_plate: "ABC1234", normalized_back_plate: null,
  entered_at: new Date(new Date(exited_at).getTime() - 2 * 3600_000).toISOString(), exited_at,
  visitor_pass_id: "pass1", resident_plate_id: null,
});
const tables = (go_live_date: string | null, visits: Row[]) => ({
  properties: [{ id: "pg", cooldown_hours: 24, go_live_date }],
  plate_sessions: visits,
});
const hit = (go_live_date: string | null, visits: Row[], now: string) =>
  findCooldownPriorSession(fakeDb(tables(go_live_date, visits)), "pg", "ABC1234", new Date(now));

Deno.test("cooldown before go-live: none at all, so no tow email can come of it", async () => {
  assertEquals(await hit("2026-12-01", [visit("s1", "2026-11-30T12:00:00Z")], "2026-11-30T20:00:00Z"), null);
  assertEquals(await hit("2027-01-01", [visit("s1", "2026-12-15T12:00:00Z")], "2026-12-15T20:00:00Z"), null);
});

Deno.test("cooldown on go-live day: a visit that ended before 00:00 Eastern does not count; one that ended after does", async () => {
  // Left 11/30 23:30 Eastern, back 12/01 08:00 Eastern: inside 24 h, but before go-live.
  assertEquals(await hit("2026-12-01", [visit("s1", "2026-12-01T04:30:00Z")], "2026-12-01T13:00:00Z"), null);
  // Left 12/01 01:00 Eastern, back at 08:00: the rule was in force.
  const h = await hit("2026-12-01", [visit("s2", "2026-12-01T06:00:00Z")], "2026-12-01T13:00:00Z");
  assertEquals(h?.prior_session_id, "s2");
});

Deno.test("cooldown with no go_live_date is unchanged; an unreadable date means no cooldown", async () => {
  const h = await hit(null, [visit("s1", "2026-11-30T12:00:00Z")], "2026-11-30T20:00:00Z");
  assertEquals(h?.prior_session_id, "s1");
  assertEquals(await hit("soon", [visit("s1", "2026-11-30T12:00:00Z")], "2026-11-30T20:00:00Z"), null);
});
