import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { beforeGoLive, startOfDayET, todayET } from "./go_live.ts";

Deno.test("startOfDayET / todayET: Eastern midnight, DST-correct", () => {
  assertEquals(startOfDayET("2026-12-01"), "2026-12-01T05:00:00.000Z");
  assertEquals(startOfDayET("2026-07-01"), "2026-07-01T04:00:00.000Z");
  assertEquals(startOfDayET("not a date"), null);
  assertEquals(todayET(new Date("2026-12-01T04:59:59Z")), "2026-11-30");
  assertEquals(todayET(new Date("2026-12-01T05:00:00Z")), "2026-12-01");
});

Deno.test("beforeGoLive: the last second of the day before is before; 00:00 Eastern on the day is not", () => {
  assertEquals(beforeGoLive("2026-12-01", "2026-12-01T04:59:59.999Z"), true);
  assertEquals(beforeGoLive("2026-12-01", "2026-12-01T05:00:00.000Z"), false);
  assertEquals(beforeGoLive("2026-12-01", "2026-12-02T15:00:00Z"), false);
  // Postgres timestamptz text, not only Z form (false on the go-live side, so a parse failure, which returns true, shows).
  assertEquals(beforeGoLive("2026-12-01", "2026-11-30 23:59:00+00"), true);
  assertEquals(beforeGoLive("2026-12-01", "2026-12-01 05:00:00+00"), false);
  assertEquals(beforeGoLive("2026-12-01", "2026-12-01 05:00:00.123456+00"), false);
  assertEquals(beforeGoLive("2026-07-01", "2026-07-01T03:59:59Z"), true);
  assertEquals(beforeGoLive("2026-07-01", "2026-07-01T04:00:00Z"), false);
});

Deno.test("beforeGoLive: no go_live_date is no gate (tow emails at properties live before the column existed keep going)", () => {
  assertEquals(beforeGoLive(null, "2020-01-01T00:00:00Z"), false);
  assertEquals(beforeGoLive(undefined, "2020-01-01T00:00:00Z"), false);
  assertEquals(beforeGoLive("", "2020-01-01T00:00:00Z"), false);
});

Deno.test("beforeGoLive: a date or time it cannot read holds the email back", () => {
  assertEquals(beforeGoLive("12/01/2026", "2026-12-05T00:00:00Z"), true);
  assertEquals(beforeGoLive("2026-12-01", "garbage"), true);
  assertEquals(beforeGoLive("2026-12-01", null), true);
});
