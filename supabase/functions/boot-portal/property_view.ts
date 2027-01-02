// A driver's apartments, read only (owner, 2027-01-02: Jake "needs to be able to see the properties for those
// apartments but not be able to make changes … full list of passes and cameras and everything you'd want to see").
//
//   GET /boot-portal/property-view?property_id=<uuid>
//     -> { ok, property: {id, name, address, paused_until}, residents[], visitors[], ended_today[], do_not_tow[] }
//
// Only properties the agent works (index.ts listProperties, a LotLogic driver's assigned ones). Nothing here writes.
// "Resident" / "Visitor" are the owner's words for the driver's screens (CLAUDE.md naming rule).

import { HttpError } from "../_shared/boot.ts";
import { residentLive, visitorEnded, visitorLive, type ResidentRow, type VisitorRow } from "./plate_check.ts";

// deno-lint-ignore no-explicit-any
type Db = { from(table: string): any };
type Named = { id: string; name: string | null; address?: string | null };

const RES_COLS = "id, property_id, plate_text, status, active, created_at, unit_number, holder_name, phone, vehicle_description, vehicle_make, vehicle_model, vehicle_color";
const VIS_COLS = "id, property_id, plate_text, status, valid_from, valid_until, expired_at, cancelled_at, visitor_name, host_unit, host_name, phone, parking_spot, vehicle_make, vehicle_model, vehicle_color, created_at";

const vehicle = (r: { vehicle_color?: string | null; vehicle_make?: string | null; vehicle_model?: string | null; vehicle_description?: string | null }) =>
  [r.vehicle_color, r.vehicle_make, r.vehicle_model].filter(Boolean).join(" ") || r.vehicle_description || null;

export async function propertyView(db: Db, i: {
  propertyId: string | null; now: Date; myProperties: Named[]; pauses: Map<string, { ends_at: string }> | null;
}) {
  const property = i.myProperties.find((p) => p.id === i.propertyId);
  if (!property) throw new HttpError(404, "unknown_property", "That property isn't one of yours.");
  const dayAgo = new Date(i.now.getTime() - 24 * 3_600_000).toISOString();
  const [res, vis, dnt] = await Promise.all([
    db.from("resident_plates").select(RES_COLS).eq("property_id", property.id).in("status", ["approved", "pending"]).order("unit_number").limit(2000),
    db.from("visitor_passes").select(VIS_COLS).eq("property_id", property.id).in("status", ["active", "expired", "cancelled"])
      .gte("valid_until", dayAgo).order("valid_until", { ascending: false }).limit(1000),
    db.from("property_do_not_tow").select("plate_text, note").eq("property_id", property.id).order("plate_text"),
  ]);
  for (const r of [res, vis, dnt]) if (r.error) throw r.error;
  const residents = ((res.data ?? []) as ResidentRow[])
    .map((r) => ({ live: residentLive(r, i.now), r }))
    .filter((x) => x.live)
    .map(({ live, r }) => ({
      id: r.id, plate: r.plate_text, unit: r.unit_number ?? null, name: r.holder_name ?? null, phone: r.phone ?? null,
      vehicle: vehicle(r), pending: live === "pending",
    }));
  const rows = (vis.data ?? []) as VisitorRow[];
  const visitor = (v: VisitorRow) => ({
    id: v.id, plate: v.plate_text, name: v.visitor_name ?? null, host_unit: v.host_unit ?? null, host_name: v.host_name ?? null,
    phone: v.phone ?? null, spot: v.parking_spot ?? null, vehicle: vehicle(v), valid_until: v.valid_until ?? null,
    ended_at: Number.isFinite(visitorEnded(v)) ? new Date(visitorEnded(v)).toISOString() : null,
  });
  const visitors = rows.filter((v) => visitorLive(v, i.now)).map(visitor);
  const endedToday = rows.filter((v) => !visitorLive(v, i.now) && visitorEnded(v) >= Date.parse(dayAgo) && visitorEnded(v) <= i.now.getTime()).map(visitor);
  const pause = i.pauses?.get(property.id) ?? null;
  return {
    ok: true,
    property: { id: property.id, name: property.name, address: property.address ?? null, paused_until: pause?.ends_at ?? null },
    residents, visitors, ended_today: endedToday,
    do_not_tow: (dnt.data ?? []) as { plate_text: string; note: string | null }[],
  };
}
