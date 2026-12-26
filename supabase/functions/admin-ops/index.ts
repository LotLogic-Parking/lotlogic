// admin-ops: the data behind Admin › Today on the main dashboard. Platform admins only.
//
//   GET  /admin-ops   -> {as_of, needs, placements, officers, cameras, properties} (ops.ts decides)
//
// Keyed boots are not registered (owner, 2026-12-14): there is no boot list and nothing to assign. `placements` are
// the open boot_deployments (the boots on cars now).
//
// Auth: the caller sends the main-dashboard session (the backend's JWT). Like boot-portal, this function does not
// trust the token's claims: it asks the backend who the token is (GET /auth/me), then requires
// lot_owners.is_platform_admin for that email. Reads use the service role; this function writes nothing.
// Deploy with verify_jwt = false (the gateway can't verify the backend's token); CI deploys it on merge to main.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { admin, CORS, HttpError, json } from "../_shared/boot.ts";
import { buildOps, T, type CameraRow, type DeploymentRow, type MemberRow, type PropertyRow } from "./ops.ts";

const DASHBOARD_API = (Deno.env.get("LOTLOGIC_API_URL") ?? "https://lotlogic-backend-production.up.railway.app").replace(/\/+$/, "");
const OPEN_DEPLOYMENT = ["locking", "active", "release_authorized"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const db = admin();
  // .../admin-ops
  const parts = new URL(req.url).pathname.split("/").filter(Boolean);
  const rest = parts.slice(parts.indexOf("admin-ops") + 1);
  try {
    await requireAdmin(db, req);
    if (req.method === "GET" && rest.length === 0) return json(await overview(db));
    return json({ ok: false, error: "not_found" }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code, message: e.message }, e.status);
    console.error("admin-ops", e);
    return json({ ok: false, error: "server_error", message: "Something went wrong. Try again." }, 500);
  }
});

async function requireAdmin(db: SupabaseClient, req: Request): Promise<string> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new HttpError(401, "signed_out", "Please sign in.");
  let r: Response;
  try {
    r = await fetch(`${DASHBOARD_API}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  } catch {
    throw new HttpError(503, "auth_unavailable", "Couldn't check your sign-in. Try again.");
  }
  if (r.status === 401 || r.status === 403) throw new HttpError(401, "signed_out", "Please sign in again.");
  if (!r.ok) throw new HttpError(503, "auth_unavailable", "Couldn't check your sign-in. Try again.");
  const me = await r.json().catch(() => null) as { email?: unknown } | null;
  const email = typeof me?.email === "string" ? me.email.trim().toLowerCase() : "";
  if (!email) throw new HttpError(403, "not_allowed", "Today is for platform admins.");
  const { data } = await db.from("lot_owners").select("email, is_platform_admin").eq("is_platform_admin", true);
  if (!(data ?? []).some((o) => String(o.email ?? "").trim().toLowerCase() === email)) {
    throw new HttpError(403, "not_allowed", "Today is for platform admins.");
  }
  return email;
}

const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const H = 3_600_000;

function countBy(rows: { property_id: string | null }[] | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows ?? []) if (r.property_id) out[r.property_id] = (out[r.property_id] ?? 0) + 1;
  return out;
}

async function overview(db: SupabaseClient) {
  const must = <D>(res: { data: D | null; error: { message: string } | null }, what: string): D => {
    if (res.error) throw new Error(`${what}: ${res.error.message}`);
    return (res.data ?? []) as D;
  };
  const [depsR, camsR, propsR, sessR, vpR, rpR, pendVpR, pendRpR, textsR, reqR, emR] = await Promise.all([
    db.from("boot_deployments").select("id, partner_id, boot_number, property_id, status, plate_text, applied_at, lock_confirmed_at, paid_at, released_at, applied_by, lock_lat, lock_lon")
      .in("status", OPEN_DEPLOYMENT).order("applied_at", { ascending: false }),
    db.from("alpr_cameras").select("id, name, property_id, last_seen_at").eq("active", true),
    db.from("properties").select("id, name, property_type, lat, lng, active").is("archived_at", null).order("name"),
    db.from("plate_sessions").select("property_id").is("exited_at", null).gte("last_detected_at", iso(24 * H)),
    db.from("visitor_passes").select("property_id").eq("status", "active"),
    db.from("resident_plates").select("property_id").eq("status", "approved"),
    db.from("visitor_passes").select("property_id, created_at").eq("status", "pending"),
    db.from("resident_plates").select("property_id, created_at").eq("status", "pending"),
    db.from("alpr_violations").select("id, property_id, plate_text, dispatched_at").eq("action_channel", "boot_sms").eq("status", "dispatched").is("action_taken", null).gte("dispatched_at", iso(T.BOOT_TEXT_MAX_H * H)),
    db.from("tow_requests").select("id, property_id, kind, plate_text, created_at, partner_ack_at").eq("status", "active").in("kind", ["tow", "photo"]),
    db.from("boot_events").select("deployment_id, server_ts, details").in("action", ["emergency_release", "emergency_unlock"]).gte("server_ts", iso(T.EMERGENCY_H * H)),
  ]);
  const deployments = must(depsR, "boot_deployments") as DeploymentRow[];
  const emergencies = must(emR, "boot_events") as { deployment_id: string | null; server_ts: string; details: { reason?: string } | null }[];
  // The plate of an emergency release whose boot is already off the car (not among the open placements).
  const openIds = new Set(deployments.map((d) => d.id));
  const closedIds = [...new Set(emergencies.map((e) => e.deployment_id).filter((id): id is string => !!id && !openIds.has(id)))];
  const plateById = new Map(deployments.map((d) => [d.id, d.plate_text]));
  if (closedIds.length) {
    for (const d of must(await db.from("boot_deployments").select("id, plate_text").in("id", closedIds), "boot_deployments") as { id: string; plate_text: string | null }[]) {
      plateById.set(d.id, d.plate_text);
    }
  }
  const cams = must(camsR, "alpr_cameras") as Omit<CameraRow, "last_read_at">[];
  const properties = (must(propsR, "properties") as (PropertyRow & { active: boolean | null })[]).filter((p) => p.active !== false);

  // The latest plate read per camera, last 7 days: one indexed lookup each (a handful of cameras).
  const since = iso(7 * 24 * H);
  const reads = await Promise.all(cams.map((c) =>
    db.from("plate_events").select("created_at").eq("camera_id", c.id).gte("created_at", since).order("created_at", { ascending: false }).limit(1)
  ));
  const cameras: CameraRow[] = cams.map((c, i) => ({ ...c, last_read_at: (reads[i].data?.[0]?.created_at as string | undefined) ?? null }));

  // Agents: the members of LotLogic (the company that owns its boots) and of any company with a boot on a car.
  const { data: ll } = await db.from("enforcement_partners").select("id").ilike("company_name", "LotLogic");
  const partnerIds = [...new Set([...(ll ?? []).map((p: { id: string }) => p.id), ...deployments.map((d) => d.partner_id).filter((x): x is string => !!x)])];
  const [membersR, partnersR] = partnerIds.length
    ? await Promise.all([
      db.from("partner_members").select("id, partner_id, name, email, role, last_login_at").in("partner_id", partnerIds).is("removed_at", null).order("name"),
      db.from("enforcement_partners").select("id, company_name").in("id", partnerIds),
    ])
    : [{ data: [], error: null }, { data: [], error: null }];
  const partners: Record<string, string> = {};
  for (const p of must(partnersR, "enforcement_partners") as { id: string; company_name: string }[]) partners[p.id] = p.company_name;

  return buildOps({
    now: Date.now(),
    deployments,
    members: must(membersR, "partner_members") as MemberRow[],
    partners,
    cameras,
    properties,
    onSite: countBy(must(sessR, "plate_sessions")),
    passes: (() => {
      const a = countBy(must(vpR, "visitor_passes")), b = countBy(must(rpR, "resident_plates"));
      for (const [k, v] of Object.entries(b)) a[k] = (a[k] ?? 0) + v;
      return a;
    })(),
    bootTexts: must(textsR, "alpr_violations"),
    registrations: [...must(pendVpR, "visitor_passes"), ...must(pendRpR, "resident_plates")].filter((r: { property_id: string | null }) => r.property_id),
    requests: must(reqR, "tow_requests"),
    emergencies: emergencies.map((e) => ({
      deployment_id: e.deployment_id, plate_text: e.deployment_id ? plateById.get(e.deployment_id) ?? null : null,
      server_ts: e.server_ts, reason: e.details?.reason ?? null,
    })),
  });
}
