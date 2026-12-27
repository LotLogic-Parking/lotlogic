import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { INTEGRATION_ID, isStripeSession, refundStatus } from "./stripe.ts";

Deno.test("isStripeSession: only Checkout Session ids, never a leftover Square order or a dev id", () => {
  assertEquals(isStripeSession("cs_test_a1b2"), true);
  assertEquals(isStripeSession("Zt7Qk3SquareOrder"), false);
  assertEquals(isStripeSession("dev-1234"), false);
  assertEquals(isStripeSession(null), false);
});

Deno.test("refundStatus: Stripe's statuses in the words boot_record_refund counts", () => {
  assertEquals(refundStatus("succeeded"), "COMPLETED");
  assertEquals(refundStatus("pending"), "PENDING");
  assertEquals(refundStatus("requires_action"), "PENDING");
  assertEquals(refundStatus("failed"), "FAILED");
  assertEquals(refundStatus("canceled"), "CANCELED");
});

Deno.test("INTEGRATION_ID ends in 8 letters, as Stripe asks", () => {
  assertEquals(/-[a-z]{8}$/.test(INTEGRATION_ID), true);
});
