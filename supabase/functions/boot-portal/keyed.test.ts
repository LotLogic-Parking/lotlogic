import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HttpError } from "../_shared/boot.ts";
import { newBootLabel, removeCheck } from "./keyed.ts";

const code = (f: () => unknown) => {
  try { f(); } catch (e) { return (e as HttpError).code; }
  return null;
};

Deno.test("removal only after release", () => {
  assertEquals(code(() => removeCheck(null)), "not_on_car");
  assertEquals(code(() => removeCheck({ status: "active", plate_text: "ABC123" })), "not_released");
  assertEquals(code(() => removeCheck({ status: "release_authorized", plate_text: "ABC123" })), null);
});

Deno.test("newBootLabel: the number on the boot, tidied", () => {
  assertEquals(newBootLabel({ label: "  Boot   07 " }), "Boot 07");
  assertEquals(code(() => newBootLabel({ label: "B" })), "label_required");
  assertEquals(code(() => newBootLabel({})), "label_required");
});
