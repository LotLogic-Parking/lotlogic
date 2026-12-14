import { assertEquals } from "jsr:@std/assert@1";
import { bootDot, bootWhere, buildOps, propertyStatus, type BootRow, type DeploymentRow, type OpsInput } from "./ops.ts";

const NOW = Date.parse("2026-11-16T18:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const boot = (o: Partial<BootRow> = {}): BootRow => ({
  id: "b1", label: "Boot 01", qr_code: "AAAA1111", partner_id: "ll", deployment_id: null, deployment_status: null,
  plate_text: null, assigned_member_id: null, stored_at: null, ...o,
});
const input = (o: Partial<OpsInput> = {}): OpsInput => ({
  now: NOW, boots: [], deployments: [], members: [], partners: { ll: "LotLogic" }, cameras: [], properties: [],
  onSite: {}, passes: {}, bootTexts: [], registrations: [], requests: [], emergencies: [], ...o,
});
const keys = (o: OpsInput) => buildOps(o).needs.map((n) => n.key);

Deno.test("where a boot is: car beats storage beats holder", () => {
  assertEquals(bootWhere(boot({ deployment_id: "d", deployment_status: "active", stored_at: ago(5), assigned_member_id: "m" })), "car");
  assertEquals(bootWhere(boot({ stored_at: ago(5), assigned_member_id: "m" })), "storage");
  assertEquals(bootWhere(boot({ assigned_member_id: "m" })), "agent");
  assertEquals(bootWhere(boot()), "unassigned");
});

const dep = (o: Partial<DeploymentRow> = {}): DeploymentRow => ({
  id: "d1", boot_id: "b1", property_id: "p", status: "active", plate_text: "ABC", applied_at: ago(120), lock_confirmed_at: null,
  paid_at: null, lock_lat: 35.2, lock_lon: -80.9, ...o,
});
const onCar = (o: Partial<BootRow> = {}) => boot({ deployment_id: "d1", deployment_status: "active", ...o });
const MAYFIELD = [{ id: "p", name: "Mayfield", property_type: "apartment", lat: null, lng: null }];

Deno.test("dot colours: red when paid and not removed, grey on a car, green otherwise", () => {
  assertEquals(bootDot(onCar({ deployment_status: "release_authorized" }), dep({ status: "release_authorized", paid_at: ago(15) }), NOW), "red");
  assertEquals(bootDot(onCar({ deployment_status: "release_authorized" }), dep({ status: "release_authorized", paid_at: ago(5) }), NOW), "grey");
  assertEquals(bootDot(onCar(), dep(), NOW), "grey");
  assertEquals(bootDot(boot({ deployment_id: "d", deployment_status: "locking" }), undefined, NOW), "grey");
  assertEquals(bootDot(boot({ assigned_member_id: "m" }), undefined, NOW), "green");
  assertEquals(bootDot(boot(), undefined, NOW), "green");
});

Deno.test("keyed boots with no telemetry at all raise nothing, wherever they are", () => {
  const o = input({
    boots: [
      boot({ id: "free" }),
      boot({ id: "held", assigned_member_id: "m1" }),
      boot({ id: "stored", stored_at: ago(5 * 1440) }),
      onCar({ id: "car" }),
    ],
    deployments: [dep({ boot_id: "car" })],
  });
  const out = buildOps(o);
  assertEquals(out.needs, []);
  const car = out.boots.find((b) => b.id === "car")!;
  assertEquals([car.where, car.dot, car.position?.source], ["car", "grey", "lock"]);
  assertEquals(out.boots.find((b) => b.id === "free")!.position, null);
  for (const b of out.boots) {
    for (const k of ["state", "battery_pct", "csq", "last_report_at", "fault", "tamper", "silent", "pending"]) assertEquals(k in b, false);
  }
});

Deno.test("paid, not removed: fires after 10 min", () => {
  const o = input({
    properties: MAYFIELD,
    boots: [onCar({ deployment_status: "release_authorized" })],
    deployments: [dep({ status: "release_authorized", paid_at: ago(12) })],
  });
  const out = buildOps(o);
  assertEquals(out.needs.map((n) => [n.key, n.severity, n.title, n.detail]), [
    ["paid:b1", "red", "Boot 01 paid, still on the car", "ABC at Mayfield paid 12 min ago; an agent has to take it off."],
  ]);
  assertEquals(out.boots[0].dot, "red");
});

Deno.test("paid, not removed: not before 10 min, not unpaid, not once the boot is off the car", () => {
  const paidRecently = input({ boots: [onCar({ deployment_status: "release_authorized" })], deployments: [dep({ status: "release_authorized", paid_at: ago(8) })] });
  assertEquals(keys(paidRecently), []);
  const unpaid = input({ boots: [onCar()], deployments: [dep({ paid_at: null })] });
  assertEquals(keys(unpaid), []);
  const removed = input({ boots: [boot()], deployments: [dep({ status: "released", paid_at: ago(60) })] });
  assertEquals(keys(removed), []);
});

Deno.test("on a car over a day without payment", () => {
  const o = input({
    boots: [onCar({ id: "old", label: "O" }), onCar({ id: "new", label: "N" })],
    deployments: [
      dep({ id: "d2", boot_id: "old", plate_text: "XYZ", applied_at: ago(25 * 60) }),
      dep({ id: "d3", boot_id: "new", plate_text: "QRS", applied_at: ago(23 * 60) }),
    ],
  });
  assertEquals(keys(o), ["unpaid:old"]);
});

Deno.test("boot texts unanswered between 10 min and 6 h", () => {
  const o = input({
    properties: [{ id: "p", name: "Mayfield", property_type: "apartment", lat: null, lng: null }],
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

Deno.test("emergency releases in the last day; agents count the boots they hold", () => {
  const o = input({
    boots: [
      boot({ id: "b1", assigned_member_id: "m1" }),
      boot({ id: "b2", assigned_member_id: "m1", deployment_id: "d", deployment_status: "active" }),
    ],
    members: [{ id: "m1", partner_id: "ll", name: "Sam", email: "s@x.com", role: "driver", last_login_at: null }],
    emergencies: [{ boot_id: "b1", server_ts: ago(60), reason: "medical" }, { boot_id: "b1", server_ts: ago(30 * 60), reason: "old" }],
  });
  const out = buildOps(o);
  assertEquals(out.needs.map((n) => n.title), ["Emergency release on Boot 01"]);
  assertEquals([out.officers[0].boots_held, out.officers[0].on_cars, out.officers[0].company], [2, 1, "LotLogic"]);
});
