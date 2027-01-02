// Check a plate (owner, 2027-01-02): "an easy to use license plate lookup function for drivers for apartments so they
// can quickly see who's a resident and who a visitor is … most importantly are they in violation or no and what is it".
//
//   GET /boot-portal/plate-check?plate=ABC1234&property_id=<uuid>
//     -> { ok, plate, property, verdict: {violation, code}, paused, open_boot, residents[], visitors[], elsewhere[] }
//
// Read only. The verdict at the property follows what lock() and pause_gate.ts already treat as protected (a live
// office hold, an approved resident plate, a pending one inside PENDING_PROTECTION_HOURS, a visitor pass before its
// valid_until), plus the strip-mall do-not-tow list. Everything else is a violation, with the reason: the office asked
// for a tow, a visitor pass that ended, a rejected registration, or no parking pass at all. The words "Resident" and
// "Visitor" are the owner's choice for this screen (2027-01-02), as on the office screens.

import { HttpError } from "../_shared/boot.ts";
import { PENDING_PROTECTION_HOURS, type OfficeRequest } from "./pause_gate.ts";

/** How far back an ended visitor pass or a rejected registration is still worth showing as the reason. */
export const ENDED_LOOKBACK_DAYS = 14;

export const norm = (s: unknown) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export type ResidentRow = {
  id: string; property_id: string; plate_text: string | null; normalized_back_plate?: string | null;
  status: string | null; active?: boolean | null; created_at?: string | null; reject_reason?: string | null;
  unit_number?: string | null; holder_name?: string | null; phone?: string | null; email?: string | null;
  vehicle_description?: string | null; vehicle_make?: string | null; vehicle_model?: string | null; vehicle_color?: string | null;
  plate_expiration?: string | null;
};
export type VisitorRow = {
  id: string; property_id: string; plate_text: string | null; normalized_back_plate?: string | null;
  status: string | null; valid_from?: string | null; valid_until?: string | null; expired_at?: string | null; cancelled_at?: string | null;
  visitor_name?: string | null; host_unit?: string | null; host_name?: string | null; phone?: string | null; parking_spot?: string | null;
  vehicle_make?: string | null; vehicle_model?: string | null; vehicle_color?: string | null; created_at?: string | null;
};

export type VerdictCode =
  | "do_not_tow" | "hold" | "resident" | "resident_pending" | "visitor"
  | "tow_requested" | "visitor_ended" | "resident_rejected" | "no_pass";
export const OK_CODES: VerdictCode[] = ["do_not_tow", "hold", "resident", "resident_pending", "visitor"];

const at = (s: string | null | undefined) => { const t = Date.parse(s ?? ""); return Number.isFinite(t) ? t : NaN; };
const samePlate = (want: string, r: { plate_text: string | null; normalized_back_plate?: string | null }) =>
  norm(r.plate_text) === want || norm(r.normalized_back_plate) === want;

export function residentLive(r: ResidentRow, now: Date): "approved" | "pending" | null {
  if (r.status === "approved") return "approved";
  if (r.status !== "pending" || r.active !== true) return null;
  const t = at(r.created_at);
  return Number.isFinite(t) && now.getTime() - t < PENDING_PROTECTION_HOURS * 3_600_000 ? "pending" : null;
}
export function visitorLive(v: VisitorRow, now: Date): boolean {
  if (v.status !== "active") return false;
  const until = at(v.valid_until);
  return Number.isFinite(until) && until > now.getTime();
}
/** When a visitor pass stopped covering the car: cancelled, expired, or its valid_until. */
export function visitorEnded(v: VisitorRow): number {
  const c = at(v.cancelled_at), e = at(v.expired_at), u = at(v.valid_until);
  if (v.status === "cancelled" && Number.isFinite(c)) return c;
  if (Number.isFinite(u)) return u;
  return Number.isFinite(e) ? e : NaN;
}

function liveRequest(kind: string, want: string, propertyId: string, requests: OfficeRequest[], now: Date) {
  return requests.some((r) => r.property_id === propertyId && r.kind === kind && r.status === "active"
    && (norm(r.normalized_plate) === want || norm(r.normalized_back_plate) === want)
    && (r.expires_at == null || at(r.expires_at) > now.getTime()));
}

/** The answer at one property, first match wins: what protects the car, then why it is a violation. */
export function plateVerdict(i: {
  plate: string; propertyId: string; now: Date; doNotTow: boolean;
  requests: OfficeRequest[]; residents: ResidentRow[]; visitors: VisitorRow[];
}): { violation: boolean; code: VerdictCode; resident_id?: string; visitor_id?: string } {
  const want = norm(i.plate);
  const here = <T extends { property_id: string; plate_text: string | null; normalized_back_plate?: string | null }>(rows: T[]) =>
    rows.filter((r) => r.property_id === i.propertyId && samePlate(want, r));
  const res = here(i.residents), vis = here(i.visitors);
  if (i.doNotTow) return { violation: false, code: "do_not_tow" };
  if (liveRequest("hold", want, i.propertyId, i.requests, i.now)) return { violation: false, code: "hold" };
  const approved = res.find((r) => residentLive(r, i.now) === "approved");
  if (approved) return { violation: false, code: "resident", resident_id: approved.id };
  const pending = res.find((r) => residentLive(r, i.now) === "pending");
  if (pending) return { violation: false, code: "resident_pending", resident_id: pending.id };
  const live = vis.filter((v) => visitorLive(v, i.now)).sort((a, b) => at(b.valid_until) - at(a.valid_until))[0];
  if (live) return { violation: false, code: "visitor", visitor_id: live.id };
  if (liveRequest("tow", want, i.propertyId, i.requests, i.now)) return { violation: true, code: "tow_requested" };
  const floor = i.now.getTime() - ENDED_LOOKBACK_DAYS * 86_400_000;
  const ended = vis.filter((v) => v.status !== "rejected" && visitorEnded(v) >= floor && visitorEnded(v) <= i.now.getTime())
    .sort((a, b) => visitorEnded(b) - visitorEnded(a))[0];
  if (ended) return { violation: true, code: "visitor_ended", visitor_id: ended.id };
  const rejected = res.filter((r) => r.status === "rejected" || r.status === "void").sort((a, b) => at(b.created_at) - at(a.created_at))[0];
  if (rejected) return { violation: true, code: "resident_rejected", resident_id: rejected.id };
  return { violation: true, code: "no_pass" };
}

// ---------------------------------------------------------------- the route
// deno-lint-ignore no-explicit-any
type Db = { from(table: string): any };
type Named = { id: string; name: string | null };

const RES_COLS = "id, property_id, plate_text, normalized_back_plate, status, active, created_at, reject_reason, unit_number, holder_name, phone, email, vehicle_description, vehicle_make, vehicle_model, vehicle_color, plate_expiration";
const VIS_COLS = "id, property_id, plate_text, normalized_back_plate, status, valid_from, valid_until, expired_at, cancelled_at, visitor_name, host_unit, host_name, phone, parking_spot, vehicle_make, vehicle_model, vehicle_color, created_at";

export async function plateCheck(db: Db, i: {
  plate: string | null; propertyId: string | null; now: Date;
  /** The properties this agent works (index.ts listProperties). */
  myProperties: Named[];
  /** readPauses(...).active, or null when the pause read failed. */
  pauses: Map<string, { ends_at: string }> | null;
}) {
  const want = norm(i.plate);
  if (want.length < 2 || want.length > 10) throw new HttpError(400, "plate_required", "Type the plate (letters and numbers).");
  const property = i.myProperties.find((p) => p.id === i.propertyId);
  if (!property) throw new HttpError(400, "property_required", "Pick the property you're at.");
  const ids = i.myProperties.map((p) => p.id);
  const names = new Map(i.myProperties.map((p) => [p.id, p.name]));
  // plate_text is stored as typed, so match its letters and digits in order and compare normalized here.
  const loose = `plate_text.ilike.*${want.split("").join("*")}*,normalized_back_plate.eq.${want}`;
  // A visitor pass runs a few days at most, so one made before the lookback can't be live or recently ended.
  const floorCreated = new Date(i.now.getTime() - (ENDED_LOOKBACK_DAYS + 30) * 86_400_000).toISOString();
  const [res, vis, req, dnt, boot] = await Promise.all([
    db.from("resident_plates").select(RES_COLS).in("property_id", ids).or(loose).limit(50),
    db.from("visitor_passes").select(VIS_COLS).in("property_id", ids).or(loose).gte("created_at", floorCreated)
      .order("valid_until", { ascending: false }).limit(50),
    db.from("tow_requests").select("property_id, kind, status, normalized_plate, normalized_back_plate, created_at, expires_at")
      .eq("status", "active").in("kind", ["tow", "hold"]).eq("property_id", property.id),
    db.from("property_do_not_tow").select("plate_text").eq("property_id", property.id),
    db.from("boot_deployments").select("id, status, boot_number, created_at, property_id, plate_text")
      .in("status", ["locking", "active", "release_authorized"]).ilike("plate_text", want).limit(1),
  ]);
  for (const r of [res, vis, req, dnt, boot]) if (r.error) throw r.error;
  const residents = ((res.data ?? []) as ResidentRow[]).filter((r) => samePlate(want, r));
  const visitors = ((vis.data ?? []) as VisitorRow[]).filter((v) => samePlate(want, v));
  const doNotTow = ((dnt.data ?? []) as { plate_text: string }[]).some((d) => norm(d.plate_text) === want);
  const verdict = plateVerdict({ plate: want, propertyId: property.id, now: i.now, doNotTow, requests: (req.data ?? []) as OfficeRequest[], residents, visitors });

  const vehicle = (r: { vehicle_color?: string | null; vehicle_make?: string | null; vehicle_model?: string | null; vehicle_description?: string | null }) =>
    [r.vehicle_color, r.vehicle_make, r.vehicle_model].filter(Boolean).join(" ") || r.vehicle_description || null;
  const resident = (r: ResidentRow) => ({
    id: r.id, property_id: r.property_id, property: names.get(r.property_id) ?? null, plate: r.plate_text,
    status: r.status, live: residentLive(r, i.now), unit: r.unit_number ?? null, name: r.holder_name ?? null,
    phone: r.phone ?? null, email: r.email ?? null, vehicle: vehicle(r), reject_reason: r.reject_reason ?? null,
    registered_at: r.created_at ?? null, plate_expiration: r.plate_expiration ?? null,
  });
  const visitor = (v: VisitorRow) => ({
    id: v.id, property_id: v.property_id, property: names.get(v.property_id) ?? null, plate: v.plate_text,
    status: v.status, live: visitorLive(v, i.now), name: v.visitor_name ?? null, host_unit: v.host_unit ?? null,
    host_name: v.host_name ?? null, phone: v.phone ?? null, spot: v.parking_spot ?? null, vehicle: vehicle(v),
    valid_from: v.valid_from ?? null, valid_until: v.valid_until ?? null,
    ended_at: Number.isFinite(visitorEnded(v)) ? new Date(visitorEnded(v)).toISOString() : null,
  });
  const here = (r: { property_id: string }) => r.property_id === property.id;
  const openBoot = ((boot.data ?? []) as { id: string; status: string; boot_number: string | null; property_id: string | null; created_at: string }[])[0] ?? null;
  const pause = i.pauses === null ? null : i.pauses.get(property.id) ?? null;
  return {
    ok: true, plate: want, property: { id: property.id, name: property.name },
    verdict,
    paused: pause ? { ends_at: pause.ends_at } : null,
    pause_unknown: i.pauses === null,
    open_boot: openBoot ? { id: openBoot.id, status: openBoot.status, boot_number: openBoot.boot_number, property: names.get(openBoot.property_id ?? "") ?? null, placed_at: openBoot.created_at } : null,
    residents: residents.filter(here).map(resident),
    visitors: visitors.filter(here).map(visitor),
    // A pass at another of the agent's properties does not cover this one, but says who the car belongs to.
    elsewhere: [...residents.filter((r) => !here(r) && residentLive(r, i.now)).map((r) => ({ kind: "resident", ...resident(r) })),
      ...visitors.filter((v) => !here(v) && visitorLive(v, i.now)).map((v) => ({ kind: "visitor", ...visitor(v) }))],
  };
}
