// Cash paid to the agent at the car (POST /boot-portal/cash). The motorist signs the release (_shared/release.ts
// cashReleaseText) on the agent's phone, the agent says how much they took, and the placement is released with
// release_reason 'cash'. index.ts does the reads and writes; this rule is pure so cash.test.ts covers it.
import { HttpError } from "../_shared/boot.ts";
import { cleanName } from "../_shared/release.ts";

export type CashBody = { amountCents: number; name: string; signaturePath: string };

/**
 * POST /cash's body, checked against the open placement's fee. The amount is what the agent took, in cents: less than
 * the fee is fine (owner, 2026-12-29: "it lets people collect less because sometimes people cant pay enough"); more is
 * allowed up to twice the fee (no change given; past that it is a typo).
 */
export function cashBody(body: Record<string, unknown>, feeCents: number): CashBody {
  const amount = Number(body.amount_cents);
  if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(400, "amount_required", "Enter the cash you took.");
  if (amount > feeCents * 2) throw new HttpError(400, "amount_too_high", "That's more than twice the fee. Check the amount.");
  const name = cleanName(body.motorist_name);
  if (!name) throw new HttpError(400, "motorist_name_required", "Have the motorist print their full name.");
  const signaturePath = typeof body.signature_path === "string" ? body.signature_path.trim() : "";
  if (!signaturePath) throw new HttpError(400, "motorist_signature_required", "Have the motorist sign first.");
  return { amountCents: amount, name, signaturePath };
}
