import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { bootOffBody, bootOffLine, removalBody, removalLine } from "./removal.ts";

const NOW = Date.parse("2026-12-24T23:00:00Z");
const ok = { removed_at: "2026-12-24T22:40:00Z", collected_cents: 15000, tow_dispatched: false, note: "  paid $150, could not pay more " };

Deno.test("removalBody: time, amount collected and tow dispatched are required; the note is optional", () => {
  assertEquals(removalBody(ok, NOW), { removedAt: "2026-12-24T22:40:00.000Z", collectedCents: 15000, towDispatched: false, towed: null, note: "paid $150, could not pay more" });
  assertEquals(removalBody({ ...ok, note: undefined, collected_cents: 0, tow_dispatched: true }, NOW).note, "");
  const cases: [Record<string, unknown>, string][] = [
    [{ ...ok, removed_at: undefined }, "time_required"],
    [{ ...ok, removed_at: "nope" }, "time_required"],
    [{ ...ok, removed_at: "2026-12-24T23:30:00Z" }, "time_future"],
    [{ ...ok, removed_at: "2026-12-23T20:00:00Z" }, "time_old"],
    [{ ...ok, collected_cents: undefined }, "collected_required"],
    [{ ...ok, collected_cents: -1 }, "collected_required"],
    [{ ...ok, collected_cents: 1.5 }, "collected_required"],
    [{ ...ok, collected_cents: 500001 }, "collected_too_high"],
    [{ ...ok, tow_dispatched: undefined }, "tow_required"],
    [{ ...ok, tow_dispatched: "no" }, "tow_required"],
  ];
  for (const [bad, code] of cases) {
    const e = assertThrows(() => removalBody(bad, NOW)) as unknown as { code: string };
    assertEquals(e.code, code);
  }
});

Deno.test("removalLine: one line in Eastern time", () => {
  assertEquals(removalLine(removalBody(ok, NOW)), "Removed 12/24, 5:40 PM · collected $150.00 · tow dispatched: no · paid $150, could not pay more");
});

Deno.test("removalBody: after a tow was dispatched, the agent says whether the car was towed instead", () => {
  const r = removalBody({ ...ok, tow_dispatched: undefined, towed: false }, NOW, true);
  assertEquals([r.towDispatched, r.towed], [true, false]);
  const e = assertThrows(() => removalBody({ ...ok }, NOW, true)) as unknown as { code: string };
  assertEquals(e.code, "towed_required");
  assertEquals(removalLine(r), "Removed 12/24, 5:40 PM · collected $150.00 · tow dispatched: yes · towed: no · paid $150, could not pay more");
});

Deno.test("boot off: card or cash and an amount above $0, with the removal note", () => {
  const now = Date.parse("2027-01-02T18:00:00Z");
  const ok = { method: "card", collected_cents: 15000, removed_at: "2027-01-02T17:55:00Z", tow_dispatched: false };
  assertEquals(bootOffBody(ok, now).method, "card");
  assertEquals(bootOffBody({ ...ok, method: "cash" }, now).collectedCents, 15000);
  assertThrows(() => bootOffBody({ ...ok, method: "venmo" }, now), Error, "card or cash");
  assertThrows(() => bootOffBody({ ...ok, collected_cents: 0 }, now), Error, "how much they paid");
  assertThrows(() => bootOffBody({ ...ok, tow_dispatched: undefined }, now), Error, "tow");
  assertEquals(bootOffLine(bootOffBody(ok, now)).startsWith("Paid card (reported by the agent) · Removed "), true);
});
