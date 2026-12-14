import { assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { cardReleaseText, cashReleaseText, cleanName, RELEASE_VERSION } from "./release.ts";

Deno.test("cashReleaseText names the payer, amount, agent, boot, plate, Charlotte time and version", () => {
  const t = cashReleaseText({
    name: "Jane Doe", amountCents: 25000, plate: "ABC1234", bootLabel: "Boot 7", agent: "Sam Lee",
    at: new Date("2026-12-11T20:05:00Z"),
  });
  assertMatch(t, /^I, Jane Doe, paid \$250\.00 in cash to Sam Lee of LotLogic on 12\/11\/2026, 3:05 PM to have boot “Boot 7” removed from the vehicle with plate ABC1234\./);
  assertMatch(t, /I release LotLogic, its agents and the property from any claim of damage/);
  assertMatch(t, new RegExp(`\\(Release ${RELEASE_VERSION}\\)$`));
});

Deno.test("cardReleaseText: fee, boot, the plate as given, no time, version", () => {
  const t = cardReleaseText({ name: "Jane Doe", feeCents: 25000, plate: "AB•••34", bootLabel: "Boot 7" });
  assertMatch(t, /^I, Jane Doe, agree to pay \$250\.00 by card to have boot “Boot 7” removed from the vehicle with plate AB•••34\./);
  assertMatch(t, /a LotLogic agent will come and remove the boot once I have paid/);
  assertMatch(t, new RegExp(`\\(Release ${RELEASE_VERSION}\\)$`));
});

Deno.test("cleanName: trimmed, single spaces, at least 2 characters", () => {
  assertEquals(cleanName("  Jane   Doe "), "Jane Doe");
  assertEquals(cleanName("J"), "");
  assertEquals(cleanName(42), "");
});
