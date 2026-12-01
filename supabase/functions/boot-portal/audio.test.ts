import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HttpError } from "../_shared/boot.ts";
import { audioQuery, audioUrlBody, bootVisible, clipFileName, clipsQueued, nearestFix } from "./audio.ts";

const code = (f: () => unknown) => {
  try { f(); } catch (e) { if (e instanceof HttpError) return e.code; throw e; }
  return null;
};
const q = (s: string) => new URLSearchParams(s);

Deno.test("audioQuery: defaults and bounds", () => {
  assertEquals(audioQuery(q("")), { bootId: null, since: null, until: null, trigger: null, limit: 50 });
  assertEquals(audioQuery(q("limit=999")).limit, 200);
  assertEquals(audioQuery(q("limit=0")).limit, 1);
  assertEquals(audioQuery(q("limit=abc")).limit, 50);
  assertEquals(audioQuery(q("since=2026-11-30")).since, "2026-11-30T00:00:00.000Z");
  assertEquals(audioQuery(q("trigger=talking")).trigger, "talking");
});

Deno.test("audioQuery refuses bad filters", () => {
  assertEquals(code(() => audioQuery(q("boot_id=nope"))), "bad_boot");
  assertEquals(code(() => audioQuery(q("since=yesterday"))), "bad_since");
  assertEquals(code(() => audioQuery(q("trigger=tamper"))), "bad_trigger");
});

Deno.test("audioUrlBody", () => {
  assertEquals(audioUrlBody({ clip_id: 7 }), { clipId: 7, action: "play" });
  assertEquals(audioUrlBody({ clip_id: "7", action: "download" }), { clipId: 7, action: "download" });
  assertEquals(code(() => audioUrlBody({})), "clip_required");
  assertEquals(code(() => audioUrlBody({ clip_id: -1 })), "clip_required");
});

Deno.test("bootVisible: drivers see their own and unassigned boots, others see all", () => {
  const driver = { role: "driver", member_id: "m1" };
  assertEquals(bootVisible({ assigned_member_id: "m1" }, driver), true);
  assertEquals(bootVisible({ assigned_member_id: null }, driver), true);
  assertEquals(bootVisible({ assigned_member_id: "m2" }, driver), false);
  assertEquals(bootVisible({ assigned_member_id: "m2" }, { role: "dispatcher", member_id: "m1" }), true);
  assertEquals(bootVisible({ assigned_member_id: "m2" }, { role: "admin", member_id: null }), true);
});

Deno.test("nearestFix picks the fix taken closest to the trigger", () => {
  const rec = "2026-11-30T12:00:00Z";
  const reports = [
    { received_at: "2026-11-30T12:00:20Z", body: { gps: { lat: 35.1, lon: -80.1, age_s: 600 } } },   // stale: 11:50:20
    { received_at: "2026-11-30T12:01:50Z", body: { gps: { lat: 35.2, lon: -80.2, age_s: 5 } } },     // fresh: 12:01:45
    { received_at: "2026-11-30T12:00:30Z", body: { gps: { lat: 0, lon: 0 } } },                      // no fix
    { received_at: "2026-11-30T12:00:40Z", body: null },
  ];
  assertEquals(nearestFix(reports, rec), { lat: 35.2, lon: -80.2, fix_at: "2026-11-30T12:01:45.000Z", source: "report" });
  assertEquals(nearestFix([], rec), null);
});

Deno.test("clipsQueued reads puck.aud_q", () => {
  assertEquals(clipsQueued({ puck: { aud: 9, aud_q: 2 } }), 2);
  assertEquals(clipsQueued({ puck: { aud_q: 0 } }), 0);
  assertEquals(clipsQueued({}), 0);
  assertEquals(clipsQueued(null), 0);
});

Deno.test("clipFileName: local time, safe characters", () => {
  assertEquals(clipFileName("Puck 01", "ABC-1234", "2026-11-30T17:05:09Z", "talking", "America/New_York"),
    "Puck-01_ABC-1234_2026-11-30_120509_talking.wav");
  assertEquals(clipFileName("Boot/07", null, "2026-07-01T04:00:00Z", "motion", "America/New_York"),
    "Boot-07_no-plate_2026-07-01_000000_motion.wav");
});
