import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { decorate, makeSmsGate, needsStopNotice, normalizeE164 } from "./sms_consent.ts";

Deno.test("normalizeE164 matches the backend", () => {
  assertEquals(normalizeE164("(971) 295-7521"), "+19712957521");
  assertEquals(normalizeE164("19712957521"), "+19712957521");
  assertEquals(normalizeE164("+44 20 7946 0958"), "+442079460958");
  assertEquals(normalizeE164("555-12"), null);
  assertEquals(normalizeE164(""), null);
});

Deno.test("decorate: LotLogic prefix, STOP notice once", () => {
  assertEquals(decorate("[TOW] Plate X", false), "LotLogic: [TOW] Plate X");
  assertEquals(decorate("[BOOT] P", true), "LotLogic: [BOOT] P\nReply STOP to opt out");
  assertEquals(decorate("LotLogic: Reply STOP to opt out.", true), "LotLogic: Reply STOP to opt out.");
});

Deno.test("needsStopNotice: first, every 10th, weekly", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  assertEquals(needsStopNotice(0, null, now), true);
  assertEquals(needsStopNotice(3, "2026-12-15T12:00:00Z", now), false);
  assertEquals(needsStopNotice(10, "2026-12-15T12:00:00Z", now), true);
  assertEquals(needsStopNotice(3, "2026-12-08T12:00:00Z", now), true);
});

function fakeDb(row: unknown, error: unknown = null) {
  const updates: unknown[] = [];
  const db = {
    from: (_t: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error }) }) }),
      update: (patch: unknown) => ({ eq: async () => { updates.push(patch); return { error: null }; } }),
    }),
  };
  // deno-lint-ignore no-explicit-any
  return { db: db as any, updates };
}

Deno.test("gate: no row, opted out, or no consent record -> blocked", async () => {
  assertEquals(await makeSmsGate(fakeDb(null).db)("+17045550142", "x"), null);
  assertEquals(await makeSmsGate(fakeDb({ sms_opt_in: false, consent_record_id: "c", messages_sent: 0, last_stop_notice_at: null }).db)("+17045550142", "x"), null);
  assertEquals(await makeSmsGate(fakeDb({ sms_opt_in: true, consent_record_id: null, messages_sent: 0, last_stop_notice_at: null }).db)("+17045550142", "x"), null);
});

Deno.test("gate: a read error blocks the text", async () => {
  assertEquals(await makeSmsGate(fakeDb(null, { message: "down" }).db)("+17045550142", "x"), null);
});

Deno.test("gate: opted in -> decorated text to the E.164 number, counter bumped", async () => {
  const { db, updates } = fakeDb({ sms_opt_in: true, consent_record_id: "c", messages_sent: 0, last_stop_notice_at: null });
  const out = await makeSmsGate(db, () => new Date("2026-12-16T12:00:00Z"))("(704) 555-0142", "[TOW] Lot");
  assertEquals(out, { to: "+17045550142", body: "LotLogic: [TOW] Lot\nReply STOP to opt out" });
  assertEquals(updates, [{ messages_sent: 1, updated_at: "2026-12-16T12:00:00.000Z", last_stop_notice_at: "2026-12-16T12:00:00.000Z" }]);
});
