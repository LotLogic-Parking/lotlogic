// The release of liability a motorist signs before a boot comes off, shared by boot-portal (cash, signed on the agent's
// phone) and boot-pay (card, signed on the QR pay page before checkout). Pure, so release.test.ts covers the wording.
// frontend/src/agent/logic.js mirrors cashReleaseText; boot-release/index.html shows cardReleaseText as boot-pay
// returns it. DRAFT: pending review by LotLogic's counsel. Change any wording only together with RELEASE_VERSION:
// every stored release carries the version it was signed under.

export const RELEASE_VERSION = "draft-2026-12-14.2";
const TZ = "America/New_York"; // Charlotte

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** "the boot" or "boot No. 7": keyed boots are not registered, so the number is only there if the agent typed it. */
export const theBoot = (n?: string | null) => (n ? `boot No. ${n}` : "the boot");
const LIABILITY = "I release LotLogic, its agents and the property from any claim of damage arising from the boot or its removal.";

/** Cash paid to the agent at the car: signed on the agent's phone as the boot comes off. */
export function cashReleaseText(
  r: { name: string; amountCents: number; plate: string; bootNumber?: string | null; agent: string; at: Date },
): string {
  const when = r.at.toLocaleString("en-US", {
    timeZone: TZ, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  return `I, ${r.name}, paid ${dollars(r.amountCents)} in cash to ${r.agent} of LotLogic on ${when} to have ${theBoot(r.bootNumber)} ` +
    `removed from the vehicle with plate ${r.plate}. I confirm the boot was removed in my presence and that I have ` +
    `inspected the vehicle and its wheel. ${LIABILITY} (Release ${RELEASE_VERSION})`;
}

/**
 * Card payment on the pay page: signed before checkout. The plate is the masked one the public page shows, so the
 * stored text is exactly what the motorist read. The time is not in the text: motorist_release_at records it.
 */
export function cardReleaseText(r: { name: string; feeCents: number; plate: string; bootNumber?: string | null }): string {
  return `I, ${r.name}, agree to pay ${dollars(r.feeCents)} by card to have ${theBoot(r.bootNumber)} removed from the vehicle ` +
    `with plate ${r.plate}. I understand a LotLogic agent will come and remove the boot once I have paid, and I will ` +
    `inspect the vehicle and its wheel when it is removed. ${LIABILITY} (Release ${RELEASE_VERSION})`;
}

/** The motorist's printed name, tidied; "" when too short to be a name. */
export function cleanName(v: unknown): string {
  const n = typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, 80) : "";
  return n.length >= 2 ? n : "";
}
