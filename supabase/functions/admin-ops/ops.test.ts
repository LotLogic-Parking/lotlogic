import { assertEquals } from "jsr:@std/assert@1";
import { buildOps, placementDot, propertyStatus, type DeploymentRow, type OpsInput } from "./ops.ts";

const NOW = Date.parse("2026-11-16T18:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const input = (o: Partial<OpsInput> = {}): OpsInput => ({
  now: NOW, deployments: [], members: [], partners: { ll: "LotLogic" }, cameras: [], properties: [],
  onSite: {}, passes: {}, bootTexts: [], registrations: [], requests: [], emergencies: [], ...o,
});
const keys = (o: OpsInput) => buildOps(o).needs.map((n) => n.key);

// Keyed boots are not registered: a placement (boot_deployments row) is the whole record.
const dep = (o: Partial<DeploymentRow> = {}): DeploymentRow => ({
  id: "d1", partner_id: "ll", boot_number: null, property_id: "p", status: "active", plate_text: "ABC", applied_at: ago(120),
  lock_confirmed_at: null, paid_at: null, released_at: null, applied_by: null, lock_lat: 35.2, lock_lon: -80.9, ...o,
});
const MAYFIELD = [{ id: "p", name: "Mayfield", property_type: "apartment", lat: null, lng: null }];

Deno.test("dot colours: red when paid and not removed, amber when released, grey on a car", () => {
  assertEquals(placementDot(dep({ status: "release_authorized", paid_at: ago(15) }), NOW), "red");
  assertEquals(placementDot(dep({ status: "release_authorized", paid_at: ago(5) }), NOW), "amber");
  assertEquals(placementDot(dep({ status: "release_authorized" }), NOW), "amber");      // waived or emergency
  assertEquals(placementDot(dep(), NOW), "grey");
});

Deno.test("placements: the open ones only, with plate, boot number, property, who placed it and where", () => {
  const o = input({
    properties: MAYFIELD,
    members: [{ id: "m1", partner_id: "ll", name: "Sam", email: "s@x.com", role: "driver", last_login_at: null }],
    deployments: [
      dep({ boot_number: "7", applied_by: "m1", lock_confirmed_at: ago(118) }),
      dep({ id: "d2", status: "unlocked", plate_text: "OFF" }),
      dep({ id: "d3", status: "cancelled", plate_text: "GONE" }),
    ],
  });
  const out = buildOps(o);
  assertEquals(out.needs, []);
  assertEquals(out.placements.map((p) => p.id), ["d1"]);
  const p = out.placements[0];
  assertEquals([p.plate_text, p.boot_number, p.property, p.status, p.applied_at, p.applied_by, p.company, p.dot],
    ["ABC", "7", "Mayfield", "active", ago(118), "Sam", "LotLogic", "grey"]);
  assertEquals(p.position, { lat: 35.2, lon: -80.9 });
  assertEquals(buildOps(input({ deployments: [dep({ lock_lat: null, lock_lon: null })] })).placements[0].position, null);
  assertEquals("boots" in out, false);
  for (const k of ["label", "qr_code", "holder", "where", "battery_pct", "last_report_at"]) assertEquals(k in p, false);
});

Deno.test("paid, not removed: fires after 10 min", () => {
  const o = input({ properties: MAYFIELD, deployments: [dep({ status: "release_authorized", paid_at: ago(12) })] });
  const out = buildOps(o);
  assertEquals(out.needs.map((n) => [n.key, n.severity, n.title, n.detail, n.action]), [
    ["paid:d1", "red", "ABC paid, boot still on the car", "At Mayfield, paid 12 min ago; an agent has to take it off.", { type: "placement", id: "d1" }],
  ]);
  assertEquals(out.placements[0].dot, "red");
});

Deno.test("paid, not removed: not before 10 min, not unpaid, not once the boot is off the car", () => {
  assertEquals(keys(input({ deployments: [dep({ status: "release_authorized", paid_at: ago(8) })] })), []);
  assertEquals(keys(input({ deployments: [dep({ paid_at: null })] })), []);
  assertEquals(keys(input({ deployments: [dep({ status: "unlocked", paid_at: ago(60) })] })), []);
});

Deno.test("on a car over a day without payment", () => {
  const o = input({
    deployments: [
      dep({ id: "old", plate_text: "XYZ", applied_at: ago(25 * 60) }),
      dep({ id: "new", plate_text: "QRS", applied_at: ago(23 * 60) }),
      dep({ id: "waived", plate_text: "WVD", status: "release_authorized", applied_at: ago(26 * 60) }),
    ],
  });
  const out = buildOps(o);
  assertEquals(out.needs.map((n) => [n.key, n.title]), [["unpaid:old", "XYZ booted for over a day"]]);
});

Deno.test("boot texts unanswered between 10 min and 6 h", () => {
  const o = input({
    properties: MAYFIELD,
    bootTexts: [
      { id: "new", property_id: "p", plate_text: "A", dispatched_at: ago(5) },
      { id: "due", property_id: "p", plate_text: "B", dispatched_at: ago(15) },
      { id: "old", property_id: "p", plate_text: "C", dispatched_at: ago(7 * 60) },
    ],
  });
  const out = buildOps(o);
  assertEquals(out.needs.map((n) => n.key), ["text:due"]);
  assertEquals(out.needs[0].title, "Boot text unanswered: B at Mayfield");
});

Deno.test("cameras and property status", () => {
  const cams = [
    { id: "c1", name: "Gate", property_id: "p", last_seen_at: ago(5), last_read_at: ago(90) },
    { id: "c2", name: "Exit", property_id: "p", last_seen_at: ago(45), last_read_at: ago(40) },
  ];
  assertEquals(propertyStatus([], NOW).status, "No camera");
  assertEquals(propertyStatus([cams[0]], NOW).status, "Working");
  assertEquals(propertyStatus(cams, NOW).status, "1 camera silent");
  assertEquals(propertyStatus([cams[1]], NOW).status, "Cameras silent");
  const out = buildOps(input({ cameras: cams, properties: [{ id: "p", name: "Mayfield", property_type: null, lat: null, lng: null }], onSite: { p: 4 } }));
  assertEquals(out.needs.map((n) => n.key), ["camera:c2"]);
  assertEquals([out.properties[0].on_site, out.properties[0].last_read_at], [4, ago(40)]);
});

Deno.test("registrations over 4 h, one line per property; requests over 1 h without acknowledgement", () => {
  const o = input({
    properties: [{ id: "p", name: "Mayfield", property_type: null, lat: null, lng: null }],
    registrations: [{ property_id: "p", created_at: ago(300) }, { property_id: "p", created_at: ago(500) }, { property_id: "p", created_at: ago(10) }],
    requests: [
      { id: "r1", property_id: "p", kind: "tow", plate_text: "T1", created_at: ago(90), partner_ack_at: null },
      { id: "r2", property_id: "p", kind: "tow", plate_text: "T2", created_at: ago(90), partner_ack_at: ago(80) },
      { id: "r3", property_id: "p", kind: "photo", plate_text: "T3", created_at: ago(20), partner_ack_at: null },
    ],
  });
  const out = buildOps(o);
  assertEquals(out.needs.map((n) => n.key).sort(), ["reg:p", "req:r1"]);
  assertEquals(out.needs.find((n) => n.key === "reg:p")?.title, "2 registrations waiting over 4 h");
  assertEquals([out.properties[0].to_review, out.properties[0].requests], [3, 2]);
});

Deno.test("emergency releases in the last day, by placement and plate; agents count the boots they put on cars", () => {
  const o = input({
    deployments: [
      dep({ id: "d1", plate_text: "KMD4821", applied_by: "m1", status: "release_authorized" }),
      dep({ id: "d2", plate_text: "RHT3307", applied_by: "m1" }),
    ],
    members: [{ id: "m1", partner_id: "ll", name: "Sam", email: "s@x.com", role: "driver", last_login_at: null }],
    emergencies: [
      { deployment_id: "d1", plate_text: null, server_ts: ago(60), reason: "medical" },
      { deployment_id: "d9", plate_text: "OFF123", server_ts: ago(90), reason: null },          // boot already off the car
      { deployment_id: "d1", plate_text: null, server_ts: ago(30 * 60), reason: "old" },
    ],
  });
  const out = buildOps(o);
  assertEquals(out.needs.map((n) => [n.key, n.title, n.detail, n.action]), [
    [`emergency:d1:${ago(60)}`, "Emergency release on KMD4821", "Reason: medical. Review it.", { type: "placement", id: "d1" }],
    [`emergency:d9:${ago(90)}`, "Emergency release on OFF123", "Review it.", { type: "placement", id: "d9" }],
  ]);
  assertEquals([out.officers[0].on_cars, out.officers[0].company], [2, "LotLogic"]);
  assertEquals("boots_held" in out.officers[0], false);
});
