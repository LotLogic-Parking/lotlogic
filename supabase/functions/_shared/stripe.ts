// Stripe for boot payments (owner, 2026-12-27: "pivoting to stripe because square is done"). The pay QR opens a Stripe
// Checkout Session; boot-pay's /stripe-webhook marks the boot paid. Card-at-the-car (Terminal) and Connect come later.
//
// The boot_deployments columns are still named for Square (square_order_id, square_payment_id, square_checkout_url,
// square_fee_cents) and the boot_mark_paid / boot_record_refund functions match on them. They now hold Stripe's ids:
//   square_order_id     = the Checkout Session id (cs_...)
//   square_payment_id   = the PaymentIntent id (pi_...)
//   square_checkout_url = the Checkout Session's url
// Renaming them is a later migration; nothing reads them as Square any more.
//
// Edge secrets: STRIPE_SECRET_KEY (sk_/rk_; test keys in test mode), STRIPE_WEBHOOK_SECRET (whsec_ of the endpoint
// <SUPABASE_URL>/functions/v1/boot-pay/stripe-webhook).
import Stripe from "npm:stripe@23.0.0";
import { HttpError } from "./boot.ts";

export { Stripe };

export function stripeClient(): Stripe {
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new HttpError(503, "payments_not_configured", "Payments aren't set up yet. Call the number on the boot.");
  return new Stripe(key, { httpClient: Stripe.createFetchHttpClient(), maxNetworkRetries: 2 });
}

/** Is this stored checkout id a Stripe Checkout Session (and not a leftover Square order)? */
export const isStripeSession = (id: unknown): id is string => typeof id === "string" && id.startsWith("cs_");

/** Stripe refund status -> the boot_refunds status boot_record_refund counts (COMPLETED counts toward refunded). */
export function refundStatus(s: string | null | undefined): string {
  switch (s) {
    case "succeeded": return "COMPLETED";
    case "failed": return "FAILED";
    case "canceled": return "CANCELED";
    default: return "PENDING";
  }
}

/** Tags our Checkout Sessions in the Stripe Dashboard (integration_identifier; 8 random letters as Stripe asks). */
export const INTEGRATION_ID = "lotlogic-boot-pay-qrwkmzta";
