import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HttpError } from "../_shared/boot.ts";
import { cleanCombo, comboChangeCheck, newBoot, refuseMotorOnly, removeCheck } from "./puck.ts";

const code = (f: () => unknown) => {
  try { f(); } catch (e) { return (e as HttpError).code; }
  return null;
};

Deno.test("cleanCombo: exactly 3 digits, spaces and dashes ignored", () => {
  assertEquals(cleanCombo("4 2-1"), "421");
  assertEquals(cleanCombo("007"), "007");
});

Deno.test("cleanCombo refuses anything but 3 digits", () => {
  for (const bad of ["12", "1234", "12a", "", null, 123]) assertEquals(code(() => cleanCombo(bad)), "bad_combo");
});

Deno.test("motor-only routes are refused for a boot_00", () => {
  for (const r of ["open", "store", "setup-wifi"]) assertEquals(code(() => refuseMotorOnly(r)), "combination_lock");
});

Deno.test("motor-only routes are refused for a keyed boot, saying to use its key", () => {
  for (const r of ["open", "store", "setup-wifi"]) assertEquals(code(() => refuseMotorOnly(r, "keyed")), "key_lock");
  assertEquals(assertThrows(() => refuseMotorOnly("open", "keyed"), HttpError).message, "This boot opens with its key; there's nothing to send.");
});

Deno.test("newBoot: a keyed boot has no combination", () => {
  assertEquals(newBoot({ label: "Boot 12", model: "keyed", combo: "482" }), { label: "Boot 12", model: "keyed", combo: null });
});

Deno.test("removal only after release", () => {
  assertEquals(code(() => removeCheck(null)), "not_on_car");
  assertEquals(code(() => removeCheck({ status: "active", plate_text: "ABC123" })), "not_released");
  assertEquals(code(() => removeCheck({ status: "release_authorized", plate_text: "ABC123" })), null);
});

Deno.test("no combination change while on a car", () => {
  assertEquals(code(() => comboChangeCheck({ plate_text: "ABC123" })), "boot_in_use");
  assertEquals(code(() => comboChangeCheck(null)), null);
});

Deno.test("newBoot: a boot_00 needs its 3-digit combination; a motor boot has none", () => {
  assertEquals(newBoot({ label: " Boot 07 ", combo: "482" }), { label: "Boot 07", model: "boot_00", combo: "482" });
  assertEquals(newBoot({ label: "Boot 08", model: "motor", combo: "482" }), { label: "Boot 08", model: "motor", combo: null });
  // A puck can go on any boot: no combination yet is fine; one given must be 3 digits.
  assertEquals(newBoot({ label: "Puck 01" }), { label: "Puck 01", model: "boot_00", combo: null });
  assertEquals(newBoot({ label: "Puck 01", combo: "" }), { label: "Puck 01", model: "boot_00", combo: null });
  assertEquals(code(() => newBoot({ label: "Boot 07", combo: "4821" })), "bad_combo");
  assertEquals(code(() => newBoot({ label: "B", combo: "482" })), "label_required");
  assertEquals(code(() => newBoot({ label: "Boot 07", model: "tank", combo: "482" })), "bad_model");
});

Deno.test("refusals carry a status for the screen", () => {
  assertEquals(assertThrows(() => comboChangeCheck({ plate_text: "ABC123" }), HttpError).status, 409);
});
