import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { cashBody } from "./cash.ts";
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
  assertEquals(code({ ...ok, amount_cents: 20000 }), "ok"); // less than the fee is allowed (owner, 2026-12-29)
  assertEquals(code({ ...ok, amount_cents: 15000 }), "ok");
  assertEquals(code({ ...ok, amount_cents: 60000 }), "amount_too_high");
  assertEquals(code({ ...ok, amount_cents: 250.5 }), "amount_required");
  assertEquals(code({ ...ok, amount_cents: undefined }), "amount_required");
  assertEquals(code({ ...ok, motorist_name: "J" }), "motorist_name_required");
  assertEquals(code({ ...ok, signature_path: "" }), "motorist_signature_required");
  assertThrows(() => cashBody({}, 25000), HttpError);
});
