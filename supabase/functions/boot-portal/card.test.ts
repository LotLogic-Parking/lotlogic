import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { cardBody, checkCardPayment, feeAmount, paymentIdFromOrder, unclaimedCardPayments } from "./card.ts";
import { HttpError } from "../_shared/boot.ts";
import type { SquarePayment } from "./payments.ts";

const code = (f: () => unknown) => {
  try { f(); return "ok"; } catch (e) { return (e as HttpError).code; }
};
const ok = { transaction_id: "7VJLi7ZyAIeUdqLDxlWwf3KEACEZY", motorist_name: "  Jane   Doe ", signature_path: "p/b/msig-x.png" };

Deno.test("cardBody: a Square id, a printed name and a signature", () => {
  assertEquals(cardBody(ok), { transactionId: "7VJLi7ZyAIeUdqLDxlWwf3KEACEZY", paymentId: null, name: "Jane Doe", signaturePath: "p/b/msig-x.png" });
  assertEquals(cardBody({ ...ok, transaction_id: undefined, payment_id: "oNVO16DATgkgqfLbgmJf9EVQutbZY" }).paymentId, "oNVO16DATgkgqfLbgmJf9EVQutbZY");
  assertEquals(code(() => cardBody({ ...ok, transaction_id: "x" })), "payment_required");
  assertEquals(code(() => cardBody({ ...ok, transaction_id: "abc/../../v2/refunds" })), "payment_required");
  assertEquals(code(() => cardBody({ ...ok, motorist_name: "J" })), "motorist_name_required");
  assertEquals(code(() => cardBody({ ...ok, signature_path: "" })), "motorist_signature_required");
});

Deno.test("paymentIdFromOrder: the card tender's payment", () => {
  assertEquals(paymentIdFromOrder({ tenders: [{ type: "CASH", id: "cashtender1" }, { type: "CARD", id: "tenderid01", payment_id: "paymentid01" }] }), "paymentid01");
  assertEquals(paymentIdFromOrder({ tenders: [{ type: "CARD", id: "tenderid01" }] }), "tenderid01");
  assertEquals(paymentIdFromOrder({}), null);
  assertEquals(paymentIdFromOrder(null), null);
});

const paid: SquarePayment = { id: "pay123456", status: "COMPLETED", location_id: "LOC", amount_money: { amount: 7500 } };
const o = { location: "LOC", claimedBy: null, deploymentId: "dep-1" };

Deno.test("checkCardPayment: any amount Square completed, at our location, unclaimed", () => {
  assertEquals(checkCardPayment(paid, o), { amountCents: 7500 }); // less than the fee is allowed (owner, 2026-12-24)
  assertEquals(checkCardPayment(paid, { ...o, claimedBy: "dep-1" }), { amountCents: 7500 }); // a retry on the same boot
  assertEquals(code(() => checkCardPayment(null, o)), "not_found_yet");
  assertEquals(code(() => checkCardPayment({ ...paid, status: "FAILED" }, o)), "not_completed");
  assertEquals(code(() => checkCardPayment({ ...paid, location_id: "OTHER" }, o)), "wrong_location");
  assertEquals(code(() => checkCardPayment({ ...paid, amount_money: { amount: 0 } }, o)), "no_amount");
  assertEquals(code(() => checkCardPayment(paid, { ...o, claimedBy: "dep-2" })), "payment_claimed");
});

Deno.test("unclaimedCardPayments: completed card payments no boot has, newest first", () => {
  const ps: SquarePayment[] = [
    { ...paid, id: "old", created_at: "2026-12-24T10:00:00Z", card_details: { card: { card_brand: "VISA", last_4: "1716" } } },
    { ...paid, id: "new", created_at: "2026-12-24T11:00:00Z" },
    { ...paid, id: "taken", created_at: "2026-12-24T11:30:00Z" },
    { ...paid, id: "failed", status: "FAILED" },
    { ...paid, id: "zero", amount_money: { amount: 0 } },
    { ...paid, id: "cash", source_type: "CASH" },
    { ...paid, id: "elsewhere", location_id: "OTHER" },
  ];
  const r = unclaimedCardPayments(ps, new Set(["taken"]), "LOC");
  assertEquals(r.map((p) => p.id), ["new", "old"]);
  assertEquals(r[1], { id: "old", amount_cents: 7500, card_brand: "VISA", card_last4: "1716", created_at: "2026-12-24T10:00:00Z", device: null });
});

Deno.test("feeAmount: any whole-cent amount above zero, up to $5,000", () => {
  assertEquals(feeAmount({ amount_cents: 7500 }), 7500);
  assertEquals(feeAmount({ amount_cents: 500000 }), 500000);
  assertEquals(code(() => feeAmount({ amount_cents: 0 })), "amount_required");
  assertEquals(code(() => feeAmount({ amount_cents: 12.5 })), "amount_required");
  assertEquals(code(() => feeAmount({})), "amount_required");
  assertEquals(code(() => feeAmount({ amount_cents: 500001 })), "amount_too_high");
});
