// A property office's view of the boots LotLogic placed at its property (office-cameras GET /boots): what is on
// which car and since when, with the agent's two photos. Never a fee, an amount, how it was released or who paid:
// office screens show no money (CLAUDE.md, boot system rules). Pure; tested in boots.test.ts.

/** The placement columns the office's list is built from. No money column is read. */
export const BOOT_COLS =
  "id, status, plate_text, plate_state, vehicle_make, vehicle_model, vehicle_color, boot_number, applied_at, created_at, released_at, unlocked_at, lock_photo_url, plate_photo_path";

/** Statuses the office is shown. A cancelled placement was an agent's mistake: it never went on a car. */
export const SHOWN = ["locking", "active", "release_authorized", "unlocked"];

export type OfficeBoot = {
  id: string; plate_text: string | null; plate_state: string | null; vehicle: string | null; boot_number: string | null;
  /** on_car: the boot is on. released: it is cleared to come off, an agent is on the way. removed: it is off. */
  state: "on_car" | "released" | "removed";
  placed_at: string | null; removed_at: string | null;
  photo_path: string | null; plate_photo_path: string | null;
};

const STATE: Record<string, OfficeBoot["state"]> = { locking: "on_car", active: "on_car", release_authorized: "released", unlocked: "removed" };

/** One placement as the office sees it, or null for a status it is not shown. */
export function officeBoot(d: Record<string, unknown>): OfficeBoot | null {
  const state = STATE[String(d.status)];
  if (!state) return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    id: String(d.id), plate_text: str(d.plate_text), plate_state: str(d.plate_state),
    vehicle: [d.vehicle_color, d.vehicle_make, d.vehicle_model].filter(Boolean).join(" ") || null,
    boot_number: str(d.boot_number), state,
    placed_at: str(d.applied_at) ?? str(d.created_at),
    removed_at: state === "removed" ? str(d.unlocked_at) : null,
    photo_path: str(d.lock_photo_url), plate_photo_path: str(d.plate_photo_path),
  };
}

/** The storage object name for a stored photo path (`<bucket>/<name>`), or null when it is not in that bucket. */
export function objectName(path: string | null, bucket: string): string | null {
  return path?.startsWith(`${bucket}/`) ? path.slice(bucket.length + 1) : null;
}

/** ?offset= for the motion list, in events: a whole number from 0 to 5000, else 0. */
export function motionOffset(v: string | null): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 5000 ? n : 0;
}
