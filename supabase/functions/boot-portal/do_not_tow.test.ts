import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { HttpError } from "../_shared/boot.ts";
import { DO_NOT_TOW_MESSAGE, dntNote, dntPlate, refuseIfDoNotTow, type DntReads } from "./do_not_tow.ts";

Deno.test("plates are stored the way lock() stores them: upper case, letters and digits", () => {
  assertEquals(dntPlate(" abc-123 "), "ABC123");
  assertEquals(dntPlate("ab 12 cd 34 ef 56 gh"), "AB12CD34EF56"); // capped at 12
  assertEquals(dntPlate("a"), null);
  assertEquals(dntPlate("--"), null);
  assertEquals(dntPlate(42), null);
  assertEquals(dntNote("  owner's car "), "owner's car");
  assertEquals(dntNote("   "), null);
  assertEquals(dntNote("x".repeat(300))?.length, 200);
});

function reads(mall: boolean | null, listed: boolean | null) {
  const asked: string[] = [];
  const r: DntReads = {
    stripMall: async (pid) => { asked.push(`mall:${pid}`); return mall; },
    listed: async (pid, plate) => { asked.push(`listed:${pid}:${plate}`); return listed; },
  };
  return { r, asked };
}

Deno.test("a listed plate at a strip mall is refused (409 do_not_tow)", async () => {
  const { r } = reads(true, true);
  const e = await assertRejects(() => refuseIfDoNotTow(r, "p1", "ABC123"), HttpError);
  assertEquals([e.status, e.code, e.message], [409, "do_not_tow", DO_NOT_TOW_MESSAGE("ABC123")]);
});

Deno.test("an unlisted plate at a strip mall goes ahead", async () => {
  const { r, asked } = reads(true, false);
  await refuseIfDoNotTow(r, "p1", "ABC123");
  assertEquals(asked, ["mall:p1", "listed:p1:ABC123"]);
});

Deno.test("not a strip mall: the list is never read", async () => {
  const { r, asked } = reads(false, true);
  await refuseIfDoNotTow(r, "p1", "ABC123");
  assertEquals(asked, ["mall:p1"]);
});

Deno.test("no property: nothing to check", async () => {
  const { r, asked } = reads(true, true);
  await refuseIfDoNotTow(r, null, "ABC123");
  assertEquals(asked, []);
});

Deno.test("a failed read refuses rather than boot a car that might be listed (503)", async () => {
  for (const [mall, listed] of [[null, false], [true, null]] as const) {
    const { r } = reads(mall, listed);
    const e = await assertRejects(() => refuseIfDoNotTow(r, "p1", "ABC123"), HttpError);
    assertEquals([e.status, e.code], [503, "do_not_tow_check_failed"]);
  }
});
