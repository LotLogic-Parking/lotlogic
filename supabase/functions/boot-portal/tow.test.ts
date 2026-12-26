import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { etaMinutes, newEtaToken, towCancelText, towRef, towState, towText, usPhone, validLatLon } from "./tow.ts";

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
    "Reply YES to confirm, or open your tow requests: https://lotlogicparking.com/app?tab=boottows",
  ].join("\n"));
  assertEquals(towText({ plate: "ABC123" }), "LotLogic TOW REQUEST\nPlate: ABC123\nProperty: unknown\nReply YES to confirm, or open your tow requests: https://lotlogicparking.com/app?tab=boottows");
});

Deno.test("towState: the newest tow_dispatched event, or null", () => {
  assertEquals(towState([]), null);
  assertEquals(towState(null), null);
  assertEquals(towState([{ server_ts: "2026-12-24T22:41:00Z", details: { name: "Dana Reyes", tow_company: "Advance Towing CLT" } }]),
    { at: "2026-12-24T22:41:00Z", by: "Dana Reyes", company: "Advance Towing CLT", via: "text", confirmed_at: null, eta: null });
  assertEquals(towState([{ server_ts: "2026-12-24T22:41:00Z" }], [{ server_ts: "2026-12-24T22:45:00Z" }])?.confirmed_at, "2026-12-24T22:45:00Z");
});

Deno.test("towCancelText: says do not tow, with the car", () => {
  assertEquals(towCancelText({ plate: "VFH3749", state: "NC", vehicle: "Black Nissan Altima", property: "5015 North Tryon", bootNumber: "4" }), [
    "LotLogic TOW CANCELLED - do not tow", "Plate: VFH3749 (NC)", "Vehicle: Black Nissan Altima", "Property: 5015 North Tryon", "Boot No. 4",
    "The boot is off and the car is released.",
  ].join("\n"));
});

Deno.test("etaMinutes: straight line x1.3, city then highway speed, plus 3, at least 5", () => {
  const boot = { lat: 35.2551, lon: -80.8019 };               // North Tryon
  assertEquals(etaMinutes(boot, boot), 5);
  assertEquals(etaMinutes({ lat: 35.2271, lon: -80.8431 }, boot), 11);   // uptown, ~5 km
  assertEquals(etaMinutes({ lat: 35.0527, lon: -80.8507 }, boot), 29);   // Ballantyne, ~23 km
});

Deno.test("towState: the ETA from the newest tow_eta event", () => {
  const t = towState([{ server_ts: "2026-12-24T22:41:00Z" }], [], [{ server_ts: "2026-12-24T22:46:00Z", details: { eta_minutes: 14, arrive_at: "2026-12-24T23:00:00Z" } }]);
  assertEquals(t?.eta, { at: "2026-12-24T22:46:00Z", minutes: 14, arrive_at: "2026-12-24T23:00:00Z" });
});

Deno.test("validLatLon and newEtaToken", () => {
  assertEquals(validLatLon(35.2, -80.8), true);
  assertEquals(validLatLon(0, 0), false);
  assertEquals(validLatLon("35", -80), false);
  assertEquals(validLatLon(95, -80), false);
  assertEquals(newEtaToken().length, 32);
});

Deno.test("towState: a called-in tow says so; usPhone formats a US number", () => {
  const t = towState([{ server_ts: "2026-12-26T15:00:00Z", details: { name: "Jeremiah", tow_company: "Advance Towing CLT", via: "call" } }]);
  assertEquals(t?.via, "call");
  assertEquals(usPhone("+19805295237"), "(980) 529-5237");
  assertEquals(usPhone("9805295237"), "(980) 529-5237");
  assertEquals(usPhone("+44 20 7946 0000"), "+44 20 7946 0000");
});
