import { assertEquals, assertMatch, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { cashBody, motoristReleaseText, RELEASE_VERSION } from "./cash.ts";
import { HttpError } from "../_shared/boot.ts";

const ok = { amount_cents: 25000, motorist_name: "  Jane   Doe ", signature_path: "boot-photos/p/b/msig-x.png" };

Deno.test("cashBody: the full fee, a printed name and a signature", () => {
  assertEquals(cashBody(ok, 25000), { amountCents: 25000, name: "Jane Doe", signaturePath: "boot-photos/p/b/msig-x.png" });
  assertEquals(cashBody({ ...ok, amount_cents: 26000 }, 25000).amountCents, 26000); // no change given
});

Deno.test("cashBody: refuses short, silly or missing amounts", () => {
  const code = (b: Record<string, unknown>) => {
    try { cashBody(b, 25000); return "ok"; } catch (e) { return (e as HttpError).code; }
  };
  assertEquals(code({ ...ok, amount_cents: 20000 }), "amount_short");
  assertEquals(code({ ...ok, amount_cents: 60000 }), "amount_too_high");
  assertEquals(code({ ...ok, amount_cents: 250.5 }), "amount_required");
  assertEquals(code({ ...ok, amount_cents: undefined }), "amount_required");
  assertEquals(code({ ...ok, motorist_name: "J" }), "motorist_name_required");
  assertEquals(code({ ...ok, signature_path: "" }), "motorist_signature_required");
  assertThrows(() => cashBody({}, 25000), HttpError);
});

Deno.test("motoristReleaseText names the payer, amount, agent, boot, plate, Charlotte time and version", () => {
  const t = motoristReleaseText({
    name: "Jane Doe", amountCents: 25000, plate: "ABC1234", bootLabel: "Boot 7", agent: "Sam Lee",
    at: new Date("2026-12-11T20:05:00Z"),
  });
  assertMatch(t, /^I, Jane Doe, paid \$250\.00 in cash to Sam Lee of LotLogic on 12\/11\/2026, 3:05 PM to have boot “Boot 7” removed from the vehicle with plate ABC1234\./);
  assertMatch(t, new RegExp(`\\(Release ${RELEASE_VERSION}\\)$`));
});
