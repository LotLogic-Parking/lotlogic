import { assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HttpError } from "../_shared/boot.ts";
import { attestation, bootNumber, openCheck, removeCheck } from "./keyed.ts";

const code = (f: () => unknown) => {
  try { f(); } catch (e) { return (e as HttpError).code; }
  return null;
};

Deno.test("removal only after release", () => {
  assertEquals(code(() => removeCheck(null)), "not_on_car");
  assertEquals(code(() => removeCheck({ status: "unlocked", plate_text: "ABC123" })), "not_on_car");
  assertEquals(code(() => removeCheck({ status: "active", plate_text: "ABC123" })), "not_released");
  assertEquals(code(() => removeCheck({ status: "release_authorized", plate_text: "ABC123" })), null);
});

Deno.test("openCheck: only a placement still on the car", () => {
  assertEquals(code(() => openCheck({ status: "active" })), null);
  assertEquals(code(() => openCheck({ status: "cancelled" })), "not_on_car");
});

Deno.test("bootNumber: optional, tidied", () => {
  assertEquals(bootNumber("  07 "), "07");
  assertEquals(bootNumber("Boot #12"), "12");
  assertEquals(bootNumber("No. 3"), "3");
  assertEquals(bootNumber(""), null);
  assertEquals(bootNumber(undefined), null);
});

Deno.test("attestation: with and without a boot number", () => {
  const at = new Date("2026-12-14T20:05:09Z");
  assertMatch(attestation("Sam Lee", "7", "ABC123", "NC", at), /^I, Sam Lee, placed boot No\. 7 on the vehicle with plate ABC123 \(NC\) on 12\/14\/2026, 3:05:09 PM\. The plate, photo and location I submitted are accurate\.$/);
  assertMatch(attestation("Sam Lee", null, "ABC123", null, at), /^I, Sam Lee, placed a boot on the vehicle with plate ABC123 on /);
});
