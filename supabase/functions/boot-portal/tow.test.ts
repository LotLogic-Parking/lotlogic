import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { towCancelText, towRef, towState, towText } from "./tow.ts";

Deno.test("towText: the boot's details, one per line, skipping what is unknown", () => {
  assertEquals(towText({
    plate: "VFH3749", state: "NC", vehicle: "Black Nissan Altima", property: "5015 North Tryon", address: "5015 North Tryon, Charlotte NC",
    bootNumber: "4", placedAt: "2026-12-24T22:40:00Z", agent: "Dana Reyes", lat: 35.25, lon: -80.8, ref: towRef("247902bb-dfd7-4484-944a-86da30a0fdd0"),
  }), [
    "LotLogic TOW REQUEST",
    "Plate: VFH3749 (NC)",
    "Vehicle: Black Nissan Altima",
    "Property: 5015 North Tryon, 5015 North Tryon, Charlotte NC",
    "Boot No. 4",
    "Booted: 12/24, 5:40 PM",
    "Agent: Dana Reyes",
    "Map: https://www.google.com/maps/search/?api=1&query=35.25,-80.8",
    "Reply TOW-247902BBDFD7 to confirm.",
  ].join("\n"));
  assertEquals(towText({ plate: "ABC123" }), "LotLogic TOW REQUEST\nPlate: ABC123\nProperty: unknown");
});

Deno.test("towState: the newest tow_dispatched event, or null", () => {
  assertEquals(towState([]), null);
  assertEquals(towState(null), null);
  assertEquals(towState([{ server_ts: "2026-12-24T22:41:00Z", details: { name: "Dana Reyes", tow_company: "Advance Towing CLT" } }]),
    { at: "2026-12-24T22:41:00Z", by: "Dana Reyes", company: "Advance Towing CLT", confirmed_at: null });
  assertEquals(towState([{ server_ts: "2026-12-24T22:41:00Z" }], [{ server_ts: "2026-12-24T22:45:00Z" }])?.confirmed_at, "2026-12-24T22:45:00Z");
});

Deno.test("towCancelText: says do not tow, with the car", () => {
  assertEquals(towCancelText({ plate: "VFH3749", state: "NC", vehicle: "Black Nissan Altima", property: "5015 North Tryon", bootNumber: "4" }), [
    "LotLogic TOW CANCELLED - do not tow", "Plate: VFH3749 (NC)", "Vehicle: Black Nissan Altima", "Property: 5015 North Tryon", "Boot No. 4",
    "The boot is off and the car is released.",
  ].join("\n"));
});
