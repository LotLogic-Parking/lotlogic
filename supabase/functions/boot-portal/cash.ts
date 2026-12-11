// Cash paid to the agent at the car (POST /boot-portal/cash). The motorist signs a release on the agent's phone,
// the agent says how much they took, and the placement is released with release_reason 'cash'. index.ts does the
// reads and writes; these rules are pure so cash.test.ts covers them. frontend/src/agent/logic.js mirrors
// motoristReleaseText() so the motorist reads exactly what is stored.
import { HttpError } from "../_shared/boot.ts";

/** Bump with any change to the wording below. Stored inside the text, so every signature names the version it signed. */
export const RELEASE_VERSION = "draft-2026-12-11";
const TZ = "America/New_York"; // Charlotte

export type CashBody = { amountCents: number; name: string; signaturePath: string };

/**
 * POST /cash's body, checked against the open placement's fee. The amount is what the agent took, in cents; it may
 * be more than the fee (no change given) but never less: a short payment is a waiver, which is dispatch's call.
 */
export function cashBody(body: Record<string, unknown>, feeCents: number): CashBody {
  const amount = Number(body.amount_cents);
  if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(400, "amount_required", "Enter the cash you took.");
  if (amount < feeCents) {
    throw new HttpError(400, "amount_short",
      `The fee is $${(feeCents / 100).toFixed(2)}. Take the full fee, or ask dispatch to waive it.`);
  }
  if (amount > feeCents * 2) throw new HttpError(400, "amount_too_high", "That's more than twice the fee. Check the amount.");
  const name = typeof body.motorist_name === "string" ? body.motorist_name.trim().replace(/\s+/g, " ").slice(0, 80) : "";
  if (name.length < 2) throw new HttpError(400, "motorist_name_required", "Have the motorist print their full name.");
  const signaturePath = typeof body.signature_path === "string" ? body.signature_path.trim() : "";
  if (!signaturePath) throw new HttpError(400, "motorist_signature_required", "Have the motorist sign first.");
  return { amountCents: amount, name, signaturePath };
}

/**
 * The release the motorist signs before the boot comes off. DRAFT: pending review by LotLogic's counsel; change the
 * wording only together with RELEASE_VERSION.
 */
export function motoristReleaseText(
  r: { name: string; amountCents: number; plate: string; bootLabel: string; agent: string; at: Date; method?: "cash" },
): string {
  const when = r.at.toLocaleString("en-US", {
    timeZone: TZ, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const paid = `$${(r.amountCents / 100).toFixed(2)}`;
  return `I, ${r.name}, paid ${paid} in cash to ${r.agent} of LotLogic on ${when} to have boot “${r.bootLabel}” ` +
    `removed from the vehicle with plate ${r.plate}. I confirm the boot was removed in my presence, that I have ` +
    "inspected the vehicle and its wheel, and that I release LotLogic, its agents and the property from any claim " +
    `of damage arising from the boot or its removal. (Release ${RELEASE_VERSION})`;
}
