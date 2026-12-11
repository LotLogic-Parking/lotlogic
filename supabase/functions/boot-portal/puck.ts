// boot_00 rules for the portal (docs/boot-00-sensor-puck.md). A boot_00 is a passive boot on a combination lock with
// a sensor puck: it is placed and taken off by hand, never by command, and its 3-digit combination releases it.
// Each boot keeps its own combination, set when the boot is added (POST /boot-add) and changeable by dispatch.
// Pure: no database, so puck.test.ts covers every rule. index.ts does the reads and writes.
import { HttpError, MODEL } from "../_shared/boot.ts";

export const COMBO = /^[0-9]{3}$/;

/** The combination as typed ("4 2-1" -> "421"), or a 400 the screen shows as is. */
export function cleanCombo(v: unknown): string {
  const c = typeof v === "string" ? v.replace(/[\s-]/g, "") : "";
  if (!COMBO.test(c)) throw new HttpError(400, "bad_combo", "Enter the lock's 3-digit combination.");
  return c;
}

/** Routes that move a motor lock. A boot_00 or a keyed boot has none, so each is refused with what to do instead. */
const MOTOR_ONLY: Record<string, string> = {
  open: "This boot has a combination lock. Open it by hand with the combination; there's nothing to send.",
  store: "This boot has a combination lock. Close it by hand; there's nothing to send.",
  "setup-wifi": "This boot has no setup Wi-Fi.",
};
const KEYED_ONLY: Record<string, string> = {
  open: "This boot opens with its key; there's nothing to send.",
  store: "This boot locks with its key; there's nothing to send.",
  "setup-wifi": "This boot has no setup Wi-Fi.",
};
export function refuseMotorOnly(route: string, model: string | null = MODEL.BOOT_00): never {
  if (model === MODEL.KEYED) throw new HttpError(409, "key_lock", KEYED_ONLY[route] ?? "This boot opens with its key.");
  throw new HttpError(409, "combination_lock", MOTOR_ONLY[route] ?? "This boot has a combination lock.");
}

/** Marking a boot removed by hand (boot_00, keyed): only once it is released (paid, cash, waived or emergency). */
export function removeCheck<T extends { status: string; plate_text: string }>(dep: T | null): asserts dep is T {
  if (!dep) throw new HttpError(409, "not_on_car", "This boot isn't on a car.");
  if (dep.status !== "release_authorized") {
    throw new HttpError(402, "not_released",
      `This boot on ${dep.plate_text} hasn't been paid. The motorist pays by scanning the QR code or in cash, or dispatch can waive the fee.`);
  }
}

/** Changing the combination is refused while the boot is on a car: the motorist may already have it. */
export function comboChangeCheck(open: { plate_text: string } | null) {
  if (open) throw new HttpError(409, "boot_in_use", `This boot is on ${open.plate_text}. Change the combination once it's off.`);
}

export type NewBoot = { label: string; model: string; combo: string | null };

/** POST /boot-add's body, checked: a name, a model, and, for a boot_00, the combination if it is known yet.
 *  A puck can go on any boot, so its combination is optional here: dispatch sets it (POST /set-combo) whenever the
 *  puck goes on a boot. It may also be placed with none: then, once paid, an agent removes it (the pay page says so).
 *  A motor boot and a keyed boot have none. */
export function newBoot(body: Record<string, unknown>): NewBoot {
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 60) : "";
  if (label.length < 2) throw new HttpError(400, "label_required", "Name the boot, e.g. Boot 07.");
  const model = body.model === MODEL.MOTOR || body.model === MODEL.KEYED ? body.model
    : body.model === undefined || body.model === MODEL.BOOT_00 ? MODEL.BOOT_00 : null;
  if (!model) throw new HttpError(400, "bad_model", "Pick the kind of boot.");
  const given = body.combo !== undefined && body.combo !== null && body.combo !== "";
  return { label, model, combo: model === MODEL.BOOT_00 && given ? cleanCombo(body.combo) : null };
}
