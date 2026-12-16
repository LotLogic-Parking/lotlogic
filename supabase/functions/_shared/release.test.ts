import { assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { CARD_TERMS_VERSION, cardTermsText, cashReleaseText, cleanName, RELEASE_VERSION } from "./release.ts";

Deno.test("cashReleaseText names the payer, amount, agent, boot, plate, Charlotte time and version", () => {
  const t = cashReleaseText({
    name: "Jane Doe", amountCents: 25000, plate: "ABC1234", bootNumber: "7", agent: "Sam Lee",
    at: new Date("2026-12-11T20:05:00Z"),
  });
  assertMatch(t, /^I, Jane Doe, paid \$250\.00 in cash to Sam Lee of LotLogic on 12\/11\/2026, 3:05 PM to have boot No\. 7 removed from the vehicle with plate ABC1234\./);
  assertMatch(t, /I release LotLogic, its agents and the property from any claim of damage/);
  assertMatch(t, new RegExp(`\\(Release ${RELEASE_VERSION}\\)$`));
});

Deno.test("cardTermsText: no name, fee, the boot (no number), the plate as given, no time, Terms version", () => {
  const t = cardTermsText({ feeCents: 25000, plate: "AB•••34" });
  assertMatch(t, /^By ticking this box and paying, I agree to pay \$250\.00 by card to have the boot removed from the vehicle with plate AB•••34\./);
  assertMatch(t, /a LotLogic agent will come and remove the boot once I have paid/);
  assertMatch(t, /I release LotLogic, its agents and the property from any claim of damage/);
  assertMatch(t, new RegExp(`\\(Terms and Services ${CARD_TERMS_VERSION}\\)$`));
});

Deno.test("cleanName: trimmed, single spaces, at least 2 characters", () => {
  assertEquals(cleanName("  Jane   Doe "), "Jane Doe");
  assertEquals(cleanName("J"), "");
  assertEquals(cleanName(42), "");
});
