// A card payment the agent took at the car on LotLogic's Square app (Tap to Pay), recorded against the placement
// (POST /boot-portal/card) and found in Square first (GET /boot-portal/card-recent). The motorist signs the release
// (_shared/release.ts agentCardReleaseText) on the agent's phone before the charge; the agent's portal opens Square
// Point of Sale with the amount, and Square sends the phone back with its transaction id. index.ts talks to Square
// and the database; the rules here are pure so card.test.ts covers them.
//
// Any amount is allowed (owner, 2026-12-24: "we need him to be able to accept any payment amount just in case"): what
// is recorded is what Square says was paid, never a number the phone sent.
import { HttpError } from "../_shared/boot.ts";
import { cleanName } from "../_shared/release.ts";
import type { SquarePayment } from "./payments.ts";

export type CardBody = { transactionId: string | null; paymentId: string | null; name: string; signaturePath: string };

// Square ids: letters, digits, '-' and '_' (payments and orders are ~27-32 characters).
const SQUARE_ID = /^[A-Za-z0-9_-]{8,64}$/;
const sqId = (v: unknown): string | null => (typeof v === "string" && SQUARE_ID.test(v.trim()) ? v.trim() : null);

/** POST /card's body: which Square payment (the app's transaction id, or a payment picked from card-recent), the name and the signature. */
export function cardBody(body: Record<string, unknown>): CardBody {
  const transactionId = sqId(body.transaction_id);
  const paymentId = sqId(body.payment_id);
  if (!transactionId && !paymentId) throw new HttpError(400, "payment_required", "Say which Square payment this is.");
  const name = cleanName(body.motorist_name);
  if (!name) throw new HttpError(400, "motorist_name_required", "Have the motorist print their full name.");
  const signaturePath = typeof body.signature_path === "string" ? body.signature_path.trim() : "";
  if (!signaturePath) throw new HttpError(400, "motorist_signature_required", "Have the motorist sign first.");
  return { transactionId, paymentId, name, signaturePath };
}

/** Largest amount an agent may set on one boot: a typo guard, not a policy ($5,000). */
export const MAX_AMOUNT_CENTS = 500_000;

/**
 * POST /fee's amount: what the motorist pays on the pay page for this boot (the agent's pay QR). Any amount above zero
 * (owner, 2026-12-24), in whole cents.
 */
export function feeAmount(body: Record<string, unknown>): number {
  const amount = Number(body.amount_cents);
  if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(400, "amount_required", "Enter the amount to charge.");
  if (amount > MAX_AMOUNT_CENTS) throw new HttpError(400, "amount_too_high", "That's more than $5,000. Check the amount.");
  return amount;
}

/** The card payment an order paid for: Square POS's transaction id is the order id; its card tender names the payment. */
export function paymentIdFromOrder(order: unknown): string | null {
  const tenders = (order as { tenders?: { type?: string; payment_id?: string; id?: string }[] } | null)?.tenders ?? [];
  const card = tenders.find((t) => t.type === "CARD") ?? tenders[0];
  return sqId(card?.payment_id) ?? sqId(card?.id);
}

/**
 * Whether a Square payment can release this boot: it went through, at LotLogic's location, by card, and no other
 * placement already claims it. Throws the reason the agent sees otherwise.
 */
export function checkCardPayment(p: SquarePayment | null, o: { location: string; claimedBy: string | null; deploymentId: string }) {
  if (!p) throw new HttpError(404, "not_found_yet", "Square hasn't shown this payment yet. Wait a few seconds and try again.");
  if (o.location && p.location_id && p.location_id !== o.location) {
    throw new HttpError(409, "wrong_location", "That payment was taken on a different Square location. Use LotLogic's Square account.");
  }
  if (p.status !== "COMPLETED") {
    const s = (p.status ?? "unknown").toLowerCase();
    throw new HttpError(409, "not_completed", `That payment is ${s} in Square, not paid. Charge the card again.`);
  }
  const amount = p.amount_money?.amount ?? 0;
  if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(409, "no_amount", "That payment is $0 in Square. Charge the card again.");
  if (o.claimedBy && o.claimedBy !== o.deploymentId) {
    throw new HttpError(409, "payment_claimed", "That payment already paid for another boot. Pick the right one, or charge the card.");
  }
  return { amountCents: amount };
}

/** Card payments not yet tied to a boot, newest first: what the agent picks from when the app didn't send them back. */
export function unclaimedCardPayments(payments: SquarePayment[], claimed: Set<string>, location: string) {
  return payments
    .filter((p) => p.status === "COMPLETED" && (p.amount_money?.amount ?? 0) > 0 && !claimed.has(p.id))
    .filter((p) => !location || !p.location_id || p.location_id === location)
    .filter((p) => !p.source_type || p.source_type === "CARD")
    .sort((a, b) => Date.parse(b.created_at ?? "") - Date.parse(a.created_at ?? ""))
    .map((p) => ({
      id: p.id,
      amount_cents: p.amount_money?.amount ?? 0,
      card_brand: p.card_details?.card?.card_brand ?? null,
      card_last4: p.card_details?.card?.last_4 ?? null,
      created_at: p.created_at ?? null,
      device: p.device_details?.device_name ?? null,
    }));
}
