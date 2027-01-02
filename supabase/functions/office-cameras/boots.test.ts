import { assertEquals } from "jsr:@std/assert@1";
import { BOOT_COLS, motionOffset, objectName, officeBoot } from "./boots.ts";

const row = {
  id: "d1", status: "active", plate_text: "KMD4821", plate_state: "NC", vehicle_make: "Honda", vehicle_model: "Civic", vehicle_color: "white",
  boot_number: "7", applied_at: "2027-01-01T15:00:00Z", created_at: "2027-01-01T14:59:00Z", released_at: null, unlocked_at: null,
  lock_photo_url: "boot-photos/p/b/scene.jpg", plate_photo_path: "boot-photos/p/b/plate.jpg",
  fee_cents: 15000, paid_amount_cents: 15000, release_reason: "cash", payer_phone: "+17045550100",
};

Deno.test("a boot on a car: plate, vehicle, when, photos, and nothing about money", () => {
  const b = officeBoot(row)!;
  assertEquals(b, {
    id: "d1", plate_text: "KMD4821", plate_state: "NC", vehicle: "white Honda Civic", boot_number: "7", state: "on_car",
    placed_at: "2027-01-01T15:00:00Z", removed_at: null, photo_path: "boot-photos/p/b/scene.jpg", plate_photo_path: "boot-photos/p/b/plate.jpg",
  });
  assertEquals(Object.keys(b).filter((k) => /fee|paid|amount|cents|reason|payer/.test(k)), []);
  assertEquals(/fee|paid|cents|payer|reason|square/.test(BOOT_COLS), false);
});

Deno.test("released is still on the car; removed says when; cancelled is not shown", () => {
  assertEquals(officeBoot({ ...row, status: "release_authorized", released_at: "2027-01-01T16:00:00Z" })!.state, "released");
  assertEquals(officeBoot({ ...row, status: "release_authorized", unlocked_at: "x" })!.removed_at, null);
  const off = officeBoot({ ...row, status: "unlocked", unlocked_at: "2027-01-01T17:00:00Z" })!;
  assertEquals([off.state, off.removed_at], ["removed", "2027-01-01T17:00:00Z"]);
  assertEquals(officeBoot({ ...row, status: "cancelled" }), null);
  assertEquals(officeBoot({ ...row, applied_at: null, vehicle_make: null, vehicle_model: null, vehicle_color: null }),
    { ...officeBoot(row)!, placed_at: "2027-01-01T14:59:00Z", vehicle: null });
});

Deno.test("objectName: only a path in the photo bucket", () => {
  assertEquals(objectName("boot-photos/a/b.jpg", "boot-photos"), "a/b.jpg");
  assertEquals(objectName("https://elsewhere/a.jpg", "boot-photos"), null);
  assertEquals(objectName(null, "boot-photos"), null);
});

Deno.test("motionOffset: a whole number of events, else the start", () => {
  assertEquals([motionOffset("60"), motionOffset(null), motionOffset("-1"), motionOffset("1.5"), motionOffset("x"), motionOffset("999999")], [60, 0, 0, 0, 0, 0]);
});
