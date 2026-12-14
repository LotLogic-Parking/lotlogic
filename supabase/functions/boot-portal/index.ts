// boot-portal: the agent / dispatch boot portal API. Public endpoint, own auth. LotLogic fields keyed boots only:
// ordinary numbered boots opened with their key, with no electronics (docs/keyed-boots.md). Nothing here ever talks to a
// boot: placing, releasing and removing a boot are records of what the agent did, with the evidence trail.
// Agents sign in with their LotLogic email + password (partner_members.password_hash, bcrypt). Sessions are random
// bearer tokens stored hashed in boot_portal_sessions (12 h).
//
//   POST /boot-portal/login        {email, password}            -> {token, me}
//   POST /boot-portal/logout
//   GET  /boot-portal/me
//   GET  /boot-portal/boots                                     -> boots I can use, and the car each is on
//   GET  /boot-portal/boot?id=                                  -> one boot and its latest placement, with the evidence
//   GET  /boot-portal/properties                                -> properties I can boot at
//   POST /boot-portal/photo-url    {boot_id, content_type, kind?} -> signed upload URL (kind: lock | signature | motorist | emergency)
//   POST /boot-portal/lock         {boot_id, plate_text, plate_state?, property_id?, photo_path, signature_path, signed_name,
//                                   vehicle_*?, lat?, lon?, accuracy_m?, notes?}  -> place the boot: one wide photo of the
//                                   boot on the car, the plate typed in, the agent's signed attestation. On the car at once.
//   POST /boot-portal/unlock       {boot_id, waive: true, note}  -> admin/dispatch: release without payment
//   POST /boot-portal/cash         {boot_id, amount_cents, motorist_name, signature_path, lat?, lon?, accuracy_m?}
//                                   -> any agent on the boot: the motorist paid them in cash and signed the release
//                                   (_shared/release.ts) on their phone; releases the placement (release_reason cash)
//   POST /boot-portal/emergency    {boot_id, reason, explanation, photo_path?, lat?, lon?, accuracy_m?}
//                                   -> any signed-in user: release now, paid or not; logged permanently for review
//   POST /boot-portal/removed      {boot_id, lat?, lon?, accuracy_m?}  -> the agent took the released boot off the car
//   POST /boot-portal/boot-add     {label}                      -> LotLogic admins: add a keyed boot (boot_provision);
//                                                                  returns its QR code for the sticker
//   GET  /boot-portal/payments     LotLogic admins: every Square payment since PAYMENTS_LOG_START (2026-11-15) joined
//                                   to its boot placement, plus cash taken by agents, with the placement GPS matched
//                                   to the nearest property (payments.ts); ?days= narrows it to the last n days
//   GET  /boot-portal/agents       LotLogic admins: LotLogic's boot agents (agents.ts), with the properties to pick from
//   POST /boot-portal/agent-add    {name, email, phone?, role: driver|dispatcher, property_ids}  -> set-password email
//   POST /boot-portal/agent-resend {member_id}                  -> a new set-password email
//   POST /boot-portal/agent-remove {member_id}                  -> removed_at, and their portal sessions ended
// The motorist side (pay by card after signing the release) is boot-pay.
// A LotLogic agent (a portal member of the "LotLogic" company) boots at the properties assigned to them if a driver,
// at any live property if a dispatcher: LotLogic owns no property, it boots at its customers'.
// LotLogic admins (BOOT_ADMIN_EMAILS) can call every route with their main-dashboard session instead of a portal token:
// the backend's /auth/me says who it is (admin.ts). An admin sees and acts on every partner's boots, as role admin. A
// team member signed in to the main dashboard (a LotLogic agent in the Enforcement tab) is the same member a portal
// /login gives, with the same scope.
// Deploy with verify_jwt = false.
import bcrypt from "npm:bcryptjs@2.4.3";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { admin, bytesToHex, CORS, HttpError, json, PHOTO_BUCKET } from "../_shared/boot.ts";
import { cashReleaseText } from "../_shared/release.ts";
import { newBootLabel, removeCheck } from "./keyed.ts";
import { cashBody } from "./cash.ts";
import { adminEmails, adminFromAuthMe, DEFAULT_DASHBOARD_API, looksLikeJwt, memberFromAuthMe } from "./admin.ts";
import { addAgent, isLotLogicAgent, listAgents, removeAgent, resendAgent, supabaseStore, type TeamCall } from "./agents.ts";
import { joinSquare, logSince, matchProperty, placementPoint, squareDashboardUrl, squareFeeCents, type PropertyPoint, type SquarePayment } from "./payments.ts";
import { annotatePauses } from "./pause_gate.ts";
import { refuseIfPaused } from "./lock_pause.ts";
import { readPauses } from "../_shared/pause.ts";

const SESSION_H = 12;
// bcrypt of a random string: compared against when the email is unknown, so timing doesn't reveal accounts.
const DUMMY_HASH = "$2a$10$laXPKNaVcX4xyuw2SthIfeOzusR3T4Wj6YYIEqzQxb/.8KDv9KD.2";

type Me = {
  member_id: string | null; partner_id: string | null; role: "admin" | "dispatcher" | "driver"; name: string; email: string; company: string;
  lotlogic?: boolean; // a LotLogic admin on a dashboard session: every partner's boots, no partner_members row
};
const ADMIN_EMAILS = adminEmails(Deno.env.get("BOOT_ADMIN_EMAILS"));
const DASHBOARD_API = (Deno.env.get("LOTLOGIC_API_URL") ?? DEFAULT_DASHBOARD_API).replace(/\/+$/, "");
/** Who did it, for the audit details: the admin's email when there is no member id to point at. */
const by = (me: Me) => (me.lotlogic ? { admin_email: me.email } : {});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const db = admin();
  const url = new URL(req.url);
  const route = url.pathname.split("/").filter(Boolean).pop();
  try {
    if (route === "login" && req.method === "POST") return json(await login(db, req));
    const { me, tokenHash, dashToken } = await requireSession(db, req);
    if (req.method === "GET") {
      if (route === "me") return json({ ok: true, me });
      if (route === "agents") return json(await listAgents(supabaseStore(db), me));
      if (route === "boots") return json(await listBoots(db, me));
      if (route === "boot") return json(await bootDetail(db, me, url.searchParams.get("id")));
      if (route === "properties") return json(annotatePauses(await listProperties(db, me), await readPauses(db, new Date())));
      if (route === "payments") return json(await payments(db, me, url));
    }
    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      if (route === "logout") {
        if (tokenHash) await db.from("boot_portal_sessions").update({ revoked_at: new Date().toISOString() }).eq("token_hash", tokenHash);
        return json({ ok: true });
      }
      if (route === "photo-url") return json(await photoUrl(db, me, body));
      if (route === "lock") return json(await lock(db, me, body));
      if (route === "unlock") return json(await unlock(db, me, body));
      if (route === "cash") return json(await cash(db, me, body));
      if (route === "emergency") return json(await emergency(db, me, body, req));
      if (route === "boot-add") return json(await addBoot(db, me, body));
      if (route === "removed") return json(await removed(db, me, body));
      if (route === "agent-add") return json(await addAgent(supabaseStore(db), teamCall(dashToken), me, body));
      if (route === "agent-resend") return json(await resendAgent(supabaseStore(db), teamCall(dashToken), me, body));
      if (route === "agent-remove") return json(await removeAgent(supabaseStore(db), teamCall(dashToken), me, body));
    }
    throw new HttpError(404, "not_found");
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code, message: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: "internal", message: "Something went wrong. Try again." }, 500);
  }
});

const str = (v: unknown, max = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function sha256Hex(s: string) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
}

// ---------------------------------------------------------------- auth
async function login(db: SupabaseClient, req: Request) {
  const body = await req.json().catch(() => ({}));
  const email = str(body.email, 200)?.toLowerCase();
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) throw new HttpError(400, "email_and_password_required", "Enter your email and password.");
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null;

  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const { count } = await db.from("boot_portal_login_attempts").select("id", { count: "exact", head: true })
    .eq("email", email).eq("ok", false).gte("created_at", since);
  if ((count ?? 0) >= 8) throw new HttpError(429, "too_many_attempts", "Too many tries. Wait 15 minutes and try again.");

  const { data: rows } = await db.from("partner_members")
    .select("id, partner_id, role, name, email, password_hash").is("removed_at", null).ilike("email", email.replace(/[\\%_]/g, "\\$&"));
  const m = (rows ?? []).find((r) => r.email.toLowerCase() === email);
  const ok = bcrypt.compareSync(password, m?.password_hash || DUMMY_HASH) && !!m?.password_hash;
  await db.from("boot_portal_login_attempts").insert({ email, ok, ip });
  if (!ok || !m) throw new HttpError(401, "bad_login", "That email and password don't match. Use your LotLogic login.");

  const { data: partner } = await db.from("enforcement_partners").select("company_name, active").eq("id", m.partner_id).single();
  if (!partner?.active) throw new HttpError(403, "company_inactive", "Your company's account is not active.");

  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const token = bytesToHex(raw);
  await db.from("boot_portal_sessions").insert({
    token_hash: await sha256Hex(token), member_id: m.id, partner_id: m.partner_id,
    expires_at: new Date(Date.now() + SESSION_H * 3600_000).toISOString(),
    user_agent: (req.headers.get("user-agent") ?? "").slice(0, 300),
  });
  const me: Me = { member_id: m.id, partner_id: m.partner_id, role: m.role, name: m.name, email: m.email, company: partner.company_name };
  return { ok: true, token, expires_in_s: SESSION_H * 3600, me };
}

/** A main-dashboard session: a LotLogic admin (every boot), or a team member (their company's, as /login gives). */
async function dashboardSession(db: SupabaseClient, token: string): Promise<{ me: Me; dashToken: string }> {
  let r: Response;
  try {
    r = await fetch(`${DASHBOARD_API}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  } catch {
    throw new HttpError(503, "auth_unavailable", "Couldn't check your sign-in. Try again.");
  }
  if (r.status === 401 || r.status === 403) throw new HttpError(401, "signed_out", "Please sign in again.");
  if (!r.ok) throw new HttpError(503, "auth_unavailable", "Couldn't check your sign-in. Try again.");
  const body = await r.json().catch(() => null);
  const adminMe = adminFromAuthMe(body, ADMIN_EMAILS);
  if (adminMe) return { me: adminMe, dashToken: token };
  const member = memberFromAuthMe(body);
  if (!member) throw new HttpError(403, "not_allowed", "Enforcement is for LotLogic admins and agents.");
  return { me: await memberMe(db, member.member_id, member.partner_id), dashToken: "" };
}

/** The signed-in team member, or 401 when they were removed or moved company; 403 when the company is off. */
async function memberMe(db: SupabaseClient, memberId: string, partnerId: string): Promise<Me> {
  const { data: m } = await db.from("partner_members").select("id, partner_id, role, name, email, removed_at")
    .eq("id", memberId).maybeSingle();
  if (!m || m.removed_at || m.partner_id !== partnerId) throw new HttpError(401, "signed_out", "Please sign in again.");
  const { data: p } = await db.from("enforcement_partners").select("company_name, active").eq("id", m.partner_id).single();
  if (!p?.active) throw new HttpError(403, "company_inactive", "Your company's account is not active.");
  return { member_id: m.id, partner_id: m.partner_id, role: m.role, name: m.name, email: m.email, company: p.company_name };
}

/** The backend's team routes, called as the signed-in LotLogic admin (agents.ts). No dashboard session, no call. */
function teamCall(dashToken: string): TeamCall {
  return async (method, path, body) => {
    if (!dashToken) throw new HttpError(403, "not_allowed", "Managing agents is for LotLogic admins.");
    const r = await fetch(`${DASHBOARD_API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${dashToken}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
}

async function requireSession(db: SupabaseClient, req: Request): Promise<{ me: Me; tokenHash: string; dashToken: string }> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (looksLikeJwt(token)) return { ...(await dashboardSession(db, token)), tokenHash: "" };
  if (!/^[0-9a-f]{64}$/.test(token)) throw new HttpError(401, "signed_out", "Please sign in.");
  const tokenHash = await sha256Hex(token);
  const { data: s } = await db.from("boot_portal_sessions").select("member_id, partner_id, expires_at, revoked_at, last_seen_at")
    .eq("token_hash", tokenHash).maybeSingle();
  if (!s || s.revoked_at || new Date(s.expires_at) < new Date()) throw new HttpError(401, "signed_out", "Please sign in again.");
  const me = await memberMe(db, s.member_id, s.partner_id);
  if (Date.now() - new Date(s.last_seen_at).getTime() > 60_000) {
    await db.from("boot_portal_sessions").update({ last_seen_at: new Date().toISOString() }).eq("token_hash", tokenHash);
  }
  return { me, tokenHash, dashToken: "" };
}

const canManage = (me: Me) => me.role === "admin" || me.role === "dispatcher";

// ---------------------------------------------------------------- boots
async function myBoot(db: SupabaseClient, me: Me, bootId: unknown) {
  if (typeof bootId !== "string" || !UUID.test(bootId)) throw new HttpError(400, "boot_required");
  const { data: b } = await db.from("boots").select("*").eq("id", bootId).maybeSingle();
  if (!b || !b.active) throw new HttpError(404, "unknown_boot", "That boot isn't in your company.");
  if (me.lotlogic) return b;
  if (b.partner_id !== me.partner_id) throw new HttpError(404, "unknown_boot", "That boot isn't in your company.");
  if (me.role === "driver" && b.assigned_member_id && b.assigned_member_id !== me.member_id) {
    throw new HttpError(403, "not_your_boot", "That boot is assigned to someone else.");
  }
  return b;
}

async function listBoots(db: SupabaseClient, me: Me) {
  let bq = db.from("boot_health").select("id, label, qr_code, partner_id, deployment_id, deployment_status, plate_text, assigned_member_id, stored_at").order("label");
  if (!me.lotlogic) bq = bq.eq("partner_id", me.partner_id);
  const { data, error } = await bq;
  if (error) throw error;
  const rows = (data ?? []).filter((r) => me.role !== "driver" || !r.assigned_member_id || r.assigned_member_id === me.member_id);
  return {
    ok: true, me,
    boots: rows.map((r) => ({
      id: r.id, label: r.label, qr_code: r.qr_code, partner_id: r.partner_id,
      deployment_id: r.deployment_id, deployment_status: r.deployment_status, plate_text: r.plate_text, stored_at: r.stored_at,
    })),
  };
}

async function bootDetail(db: SupabaseClient, me: Me, id: string | null) {
  const b = await myBoot(db, me, id);
  const { data: dep } = await db.from("boot_deployments").select("*").eq("boot_id", b.id)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  const [photo_url, signature_url, motorist_signature_url] = await Promise.all([
    signedRead(db, dep?.lock_photo_url), signedRead(db, dep?.driver_signature_path), signedRead(db, dep?.motorist_release_signature_path),
  ]);
  let cash_received_by_name: string | null = null;
  if (dep?.cash_received_by) {
    cash_received_by_name = (await db.from("partner_members").select("name").eq("id", dep.cash_received_by).maybeSingle()).data?.name ?? null;
  }
  let property: string | null = null;
  if (dep?.property_id) property = (await db.from("properties").select("name").eq("id", dep.property_id).maybeSingle()).data?.name ?? null;
  const point = dep ? placementPoint(dep) : null;
  const geo = point ? matchProperty(point.lat, point.lon, await propertyPoints(db)) : null;
  return {
    ok: true, me,
    boot: { id: b.id, label: b.label, qr_code: b.qr_code, stored_at: b.stored_at },
    deployment: dep ? {
      id: dep.id, status: dep.status, plate_text: dep.plate_text, plate_state: dep.plate_state, property,
      vehicle: [dep.vehicle_color, dep.vehicle_make, dep.vehicle_model].filter(Boolean).join(" ") || null,
      fee_cents: dep.fee_cents, applied_at: dep.applied_at, lock_confirmed_at: dep.lock_confirmed_at,
      paid_at: dep.paid_at, paid_amount_cents: dep.paid_amount_cents, release_reason: dep.release_reason,
      released_at: dep.released_at, unlocked_at: dep.unlocked_at, cancelled_at: dep.cancelled_at, notes: dep.notes, photo_url,
      driver_signed_name: dep.driver_signed_name, driver_signed_at: dep.driver_signed_at, driver_attestation: dep.driver_attestation,
      signature_url, cash_received_by: cash_received_by_name, motorist_release_name: dep.motorist_release_name ?? null,
      motorist_release_at: dep.motorist_release_at ?? null, motorist_release_text: dep.motorist_release_text ?? null,
      motorist_release_via: dep.motorist_release_via ?? null, motorist_signature_url,
      emergency_unlocked_at: dep.emergency_unlocked_at, emergency_reason: dep.emergency_reason,
      emergency_reason_label: dep.emergency_reason ? EMERGENCY_REASONS[dep.emergency_reason] ?? dep.emergency_reason : null,
      emergency_explanation: dep.emergency_explanation,
      gps: point ? { ...point, accuracy_m: dep.lock_accuracy_m ?? null } : null,
      geo,
    } : null,
    emergency_reasons: EMERGENCY_REASONS,
  };
}

async function signedRead(db: SupabaseClient, path: string | null | undefined) {
  if (!path?.startsWith(`${PHOTO_BUCKET}/`)) return null;
  const { data: s } = await db.storage.from(PHOTO_BUCKET).createSignedUrl(path.slice(PHOTO_BUCKET.length + 1), 3600);
  return s?.signedUrl ?? null;
}

async function listProperties(db: SupabaseClient, me: Me) {
  if (me.lotlogic) {
    const { data, error } = await db.from("properties").select("id, name, address").is("archived_at", null).order("name");
    if (error) throw error;
    return { ok: true, properties: data ?? [] };
  }
  if (isLotLogicAgent(me)) {
    // LotLogic owns no property: a dispatcher works at any live one, a driver only at the ones assigned to them.
    let q = db.from("properties").select("id, name, address").is("archived_at", null).order("name");
    if (me.role === "driver") {
      const { data: mine } = await db.from("partner_member_properties").select("property_id").eq("member_id", me.member_id);
      const assigned = (mine ?? []).map((r) => r.property_id);
      if (!assigned.length) return { ok: true, properties: [] };
      q = q.in("id", assigned);
    }
    const { data, error } = await q;
    if (error) throw error;
    return { ok: true, properties: data ?? [] };
  }
  let ids: string[] | null = null;
  if (me.role === "driver") {
    const { data } = await db.from("partner_member_properties").select("property_id").eq("member_id", me.member_id);
    ids = (data ?? []).map((r) => r.property_id);
  }
  let q = db.from("properties").select("id, name, address").or(`partner_id.eq.${me.partner_id},tow_company_id.eq.${me.partner_id}`)
    .is("archived_at", null).order("name");
  if (ids && ids.length) q = q.in("id", ids);
  const { data, error } = await q;
  if (error) throw error;
  return { ok: true, properties: data ?? [] };
}

// ---------------------------------------------------------------- photo
// The kind asked for -> the file-name prefix checkUpload later insists on. lock: the wide photo of the boot on the car;
// sig: the agent's signature; msig: the motorist's (cash release); emergency: an emergency release.
type UploadKind = "lock" | "sig" | "msig" | "emergency";
const UPLOAD_KIND: Record<string, UploadKind> = { lock: "lock", signature: "sig", motorist: "msig", emergency: "emergency" };
async function photoUrl(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const b = await myBoot(db, me, body.boot_id);
  const type = str(body.content_type, 40) ?? "image/jpeg";
  const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" } as Record<string, string>)[type];
  if (!ext) throw new HttpError(400, "bad_photo_type", "Use a JPEG, PNG, WebP or HEIC photo.");
  const kind = UPLOAD_KIND[typeof body.kind === "string" ? body.kind : ""] ?? "lock";
  if ((kind === "sig" || kind === "msig") && type !== "image/png") throw new HttpError(400, "bad_signature_type", "The signature must be a PNG.");
  const path = `${b.partner_id}/${b.id}/${kind}-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  const { data, error } = await db.storage.from(PHOTO_BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new HttpError(500, "photo_upload_unavailable", "Couldn't start the photo upload. Try again.");
  return { ok: true, upload_url: data.signedUrl, photo_path: `${PHOTO_BUCKET}/${path}` };
}

// ---------------------------------------------------------------- shared checks
const ATTEST_TZ = "America/New_York"; // Charlotte

async function openDeployment(db: SupabaseClient, bootId: string) {
  const { data } = await db.from("boot_deployments").select("*").eq("boot_id", bootId)
    .in("status", ["locking", "active", "release_authorized"]).maybeSingle();
  return data;
}
/** The uploaded file exists and belongs to this boot, with the expected kind prefix. */
async function checkUpload(db: SupabaseClient, partnerId: string, bootId: string, path: string | null, kind: UploadKind) {
  const prefix = `${PHOTO_BUCKET}/${partnerId}/${bootId}/`;
  if (!path || !path.startsWith(prefix)) return false;
  const name = path.slice(prefix.length);
  if (!name.startsWith(`${kind}-`) || name.includes("/")) return false;
  const { data: objs } = await db.storage.from(PHOTO_BUCKET).list(`${partnerId}/${bootId}`, { search: name });
  return !!objs?.some((o) => o.name === name);
}
function attestation(name: string, bootLabel: string, plate: string, state: string | null, at: Date) {
  const when = at.toLocaleString("en-US", {
    timeZone: ATTEST_TZ, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  });
  return `I, ${name}, placed boot “${bootLabel}” on the vehicle with plate ${plate}${state ? ` (${state})` : ""} on ${when}. ` +
    "The plate, photo and location I submitted are accurate.";
}

// ---------------------------------------------------------------- place a boot on a car
async function lock(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const b = await myBoot(db, me, body.boot_id);
  const plate = str(body.plate_text, 12)?.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const plateState = str(body.plate_state, 4)?.toUpperCase() ?? null;
  const photo = str(body.photo_path, 300);
  const sig = str(body.signature_path, 300);
  const signedName = str(body.signed_name, 80);
  if (!plate) throw new HttpError(400, "plate_required", "Type the plate.");
  if (!signedName || signedName.length < 2) throw new HttpError(400, "name_required", "Type your name to sign.");
  // The evidence trail: one wide photo with the boot on the wheel and the car in view, and the agent's signature.
  const [hasPhoto, hasSig] = await Promise.all([
    checkUpload(db, b.partner_id, b.id, photo, "lock"), checkUpload(db, b.partner_id, b.id, sig, "sig"),
  ]);
  if (!hasPhoto) throw new HttpError(400, "photo_required", "Take the wide photo of the boot on the car first (or it didn't finish uploading).");
  if (!hasSig) throw new HttpError(400, "signature_required", "Sign in the box first.");
  const open = await openDeployment(db, b.id);
  if (open) throw new HttpError(409, "boot_in_use", `This boot is already on ${open.plate_text}.`);

  let propertyId = str(body.property_id, 36);
  let geoNote: string | null = null;
  if (!propertyId && num(body.lat) != null && num(body.lon) != null) {
    // No property picked: take the one the phone's GPS puts the car at, if any (payments.ts).
    const { properties: mine } = await listProperties(db, me);
    const ids = new Set(mine.map((p: { id: string }) => p.id));
    const m = matchProperty(num(body.lat), num(body.lon), (await propertyPoints(db)).filter((p) => ids.has(p.id)));
    if (m.at_property && m.property_id) {
      propertyId = m.property_id;
      geoNote = `property set from GPS: ${m.property} (${m.distance_m} m)`;
    }
  }
  if (propertyId) {
    if (!UUID.test(propertyId)) throw new HttpError(400, "bad_property");
    const { properties } = await listProperties(db, me);
    if (!properties.some((p: { id: string }) => p.id === propertyId)) throw new HttpError(403, "property_not_yours", "You can't boot at that property.");
  }
  // Enforcement pause (lock_pause.ts): no boot at a paused property. The agent's draft is kept by the screen.
  await refuseIfPaused(db, {
    now: new Date(), propertyId, lat: num(body.lat), lon: num(body.lon), plate,
    myProperties: async () => (await listProperties(db, me)).properties, points: () => propertyPoints(db),
  });
  const { data: partner } = await db.from("enforcement_partners").select("boot_fee_cents").eq("id", b.partner_id).single();
  const fee = partner?.boot_fee_cents ?? 0;
  if (fee <= 0) throw new HttpError(409, "no_boot_fee", "Your company has no boot fee set, so the motorist couldn't pay. Ask LotLogic to set it.");

  const signedAt = new Date();
  const attest = attestation(signedName, b.label, plate, plateState, signedAt);
  const { data: dep, error } = await db.from("boot_deployments").insert({
    status: "active", lock_confirmed_at: signedAt.toISOString(),
    boot_id: b.id, partner_id: b.partner_id, property_id: propertyId, plate_text: plate, plate_state: plateState,
    vehicle_make: str(body.vehicle_make, 40), vehicle_model: str(body.vehicle_model, 40), vehicle_color: str(body.vehicle_color, 30),
    lock_photo_url: photo, lock_lat: num(body.lat), lock_lon: num(body.lon), lock_accuracy_m: num(body.accuracy_m),
    applied_by: me.member_id, fee_cents: fee, notes: [str(body.notes, 1000), geoNote].filter(Boolean).join("\n") || null,
    driver_signature_path: sig, driver_signed_name: signedName, driver_signed_at: signedAt.toISOString(), driver_attestation: attest,
  }).select("id").single();
  if (error) {
    if (error.code === "23505") throw new HttpError(409, "boot_in_use", "This boot is already on a car.");
    throw error;
  }
  await db.from("boot_events").insert({
    boot_id: b.id, deployment_id: dep.id, source: "server", transport: "web", action: "driver_signed", actor_member_id: me.member_id,
    lat: num(body.lat), lon: num(body.lon), gps_accuracy_m: num(body.accuracy_m), photo_url: photo,
    details: { signed_name: signedName, attestation: attest, signature_path: sig, ...by(me) },
  });
  return {
    ok: true, deployment_id: dep.id, attestation: attest,
    message: "Signed. The boot is on the car. The motorist pays by scanning the QR code or in cash; then take it off and mark it removed.",
  };
}

// ---------------------------------------------------------------- release without payment (admin / dispatch)
async function unlock(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const b = await myBoot(db, me, body.boot_id);
  const dep = await openDeployment(db, b.id);
  if (!dep) throw new HttpError(409, "not_on_car", "This boot isn't on a car.");
  if (dep.status === "release_authorized") return { ok: true, message: "Already released. Take the boot off with its key, then mark it removed." };
  if (!body.waive) {
    throw new HttpError(402, "not_paid", "This boot hasn't been paid. The motorist pays by scanning the QR code or in cash, or dispatch can waive the fee.");
  }
  if (!canManage(me)) throw new HttpError(403, "dispatch_only", "Only dispatch or an admin can waive the fee.");
  const note = str(body.note, 500);
  if (!note) throw new HttpError(400, "reason_required", "Say why you're waiving the fee.");
  const { error } = await db.from("boot_deployments").update({
    status: "release_authorized", release_reason: "waived", released_at: new Date().toISOString(), released_by: me.member_id,
    notes: [dep.notes, `waived: ${note}`].filter(Boolean).join("\n"),
  }).eq("id", dep.id).in("status", ["locking", "active"]);
  if (error) throw error;
  await db.from("boot_events").insert({
    boot_id: b.id, deployment_id: dep.id, source: "server", action: "released", actor_member_id: me.member_id,
    details: { reason: "waived", note, role: me.role, ...by(me) },
  });
  return { ok: true, message: "Released. Take the boot off with its key, then mark it removed." };
}

// ---------------------------------------------------------------- the motorist paid the agent in cash
// Any agent who can see the boot may take cash. The motorist signs the release (_shared/release.ts) on the agent's
// phone first; the record is who took how much, where and when, and the signature. Shares are split as boot_mark_paid
// splits a card payment. A Square checkout the motorist had started stays open in Square: if it is paid as well, the
// payments log shows both on the same placement, to be refunded.
async function cash(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  // The cash is recorded against the agent who holds it (boot_deployments.cash_received_by).
  if (!me.member_id) throw new HttpError(403, "agent_only", "Cash is recorded against the agent who took it. Sign in as that agent.");
  const b = await myBoot(db, me, body.boot_id);
  const dep = await openDeployment(db, b.id);
  if (!dep) throw new HttpError(409, "not_on_car", "This boot isn't on a car.");
  if (dep.status === "release_authorized") {
    throw new HttpError(409, "already_released", `This boot on ${dep.plate_text} is already released (${dep.release_reason}). Don't take cash for it.`);
  }
  if (dep.paid_at) throw new HttpError(409, "already_paid", "The motorist already paid by card. Don't take cash for it.");
  const c = cashBody(body, dep.fee_cents);
  if (!await checkUpload(db, b.partner_id, b.id, c.signaturePath, "msig")) {
    throw new HttpError(400, "motorist_signature_required", "Have the motorist sign first (or the signature didn't finish uploading).");
  }
  const at = new Date();
  const text = cashReleaseText({ name: c.name, amountCents: c.amountCents, plate: dep.plate_text, bootLabel: b.label, agent: me.name, at });
  const { data: partner } = await db.from("enforcement_partners").select("revenue_share").eq("id", dep.partner_id).maybeSingle();
  // numeric arrives as a string; null means the default, as in boot_mark_paid's COALESCE(revenue_share, 0.25).
  const rate = partner?.revenue_share == null ? 0.25 : Number(partner.revenue_share);
  const lotlogicShare = Math.round(c.amountCents * rate);
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  const { data: done, error } = await db.from("boot_deployments").update({
    status: "release_authorized", release_reason: "cash", released_at: at.toISOString(), released_by: me.member_id,
    paid_at: at.toISOString(), paid_amount_cents: c.amountCents,
    lotlogic_share_cents: lotlogicShare, partner_share_cents: c.amountCents - lotlogicShare,
    cash_received_by: me.member_id, cash_lat: lat, cash_lon: lon, cash_accuracy_m: acc,
    motorist_release_name: c.name, motorist_release_signature_path: c.signaturePath, motorist_release_text: text,
    motorist_release_at: at.toISOString(), motorist_release_via: "agent",
  }).eq("id", dep.id).in("status", ["locking", "active"]).is("paid_at", null).select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "changed", "This placement changed while you were on it (it may have just been paid). Reload before taking cash.");
  await db.from("boot_events").insert({
    boot_id: b.id, deployment_id: dep.id, source: "server", transport: "web", action: "paid_cash", actor_member_id: me.member_id,
    lat, lon, gps_accuracy_m: acc,
    details: {
      amount_cents: c.amountCents, fee_cents: dep.fee_cents, motorist_name: c.name, signature_path: c.signaturePath,
      release_text: text, name: me.name, role: me.role, ...by(me),
    },
  });
  return { ok: true, release_text: text, message: "Cash recorded and released. Take the boot off with its key, then mark it removed." };
}

// ---------------------------------------------------------------- emergency release (any signed-in user, always logged)
const EMERGENCY_REASONS: Record<string, string> = {
  police_fire_ems: "Police, fire or EMS ordered the car moved",
  medical: "Medical emergency",
  safety: "Safety risk (crowd, threat, traffic)",
  wrong_vehicle: "Wrong vehicle booted",
  boot_fault: "Boot or lock damaged or stuck",
  other: "Other",
};
const EMERGENCY_MIN_CHARS = 20;

async function emergency(db: SupabaseClient, me: Me, body: Record<string, unknown>, req: Request) {
  const b = await myBoot(db, me, body.boot_id);
  const reason = typeof body.reason === "string" && EMERGENCY_REASONS[body.reason] ? body.reason : null;
  const explanation = str(body.explanation, 2000);
  if (!reason) throw new HttpError(400, "reason_required", "Pick a reason.");
  if (!explanation || explanation.length < EMERGENCY_MIN_CHARS) {
    throw new HttpError(400, "explanation_required", `Explain what happened, who asked and why it couldn't wait (at least ${EMERGENCY_MIN_CHARS} characters).`);
  }
  const photo = str(body.photo_path, 300);
  if (photo && !await checkUpload(db, b.partner_id, b.id, photo, "emergency")) throw new HttpError(400, "photo_missing", "The photo didn't finish uploading. Take it again or leave it out.");
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  const now = new Date().toISOString();
  const dep = await openDeployment(db, b.id);
  if (!dep) throw new HttpError(409, "not_on_car", "This boot isn't on a car.");
  const patch: Record<string, unknown> = {
    emergency_unlocked_at: now, emergency_unlocked_by: me.member_id, emergency_reason: reason,
    emergency_explanation: explanation, emergency_photo_path: photo, emergency_lat: lat, emergency_lon: lon,
  };
  if (dep.status !== "release_authorized") {
    Object.assign(patch, { status: "release_authorized", release_reason: "emergency", released_at: now, released_by: me.member_id });
  }
  const { error } = await db.from("boot_deployments").update(patch).eq("id", dep.id);
  if (error) throw error;
  await db.from("boot_events").insert({
    boot_id: b.id, deployment_id: dep.id, source: "server", transport: "web", action: "emergency_release",
    actor_member_id: me.member_id, lat, lon, gps_accuracy_m: acc, photo_url: photo,
    details: {
      reason, reason_label: EMERGENCY_REASONS[reason], explanation, role: me.role, name: me.name,
      plate: dep.plate_text ?? null, paid: !!dep.paid_at,
      ip: (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null,
      user_agent: (req.headers.get("user-agent") ?? "").slice(0, 300), ...by(me),
    },
  });
  console.warn("boot emergency release", b.id, me.member_id, reason);
  return { ok: true, message: "Emergency release recorded. Open the boot with its key, then mark it removed." };
}

// ---------------------------------------------------------------- add a keyed boot, take one off a car
async function addBoot(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  if (!me.lotlogic) throw new HttpError(403, "not_allowed", "Adding boots is for LotLogic admins.");
  const label = newBootLabel(body);
  const partnerId = await supabaseStore(db).lotlogicPartnerId();
  if (!partnerId) throw new HttpError(409, "no_lotlogic_company", "There is no active LotLogic company to add the boot to.");
  const { data, error } = await db.rpc("boot_provision", {
    p_label: label, p_partner_id: partnerId, p_ble_mac: null, p_model: "keyed", p_combo: null,
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return {
    ok: true, boot_id: row.boot_id, qr_code: row.qr_code,
    message: `${label} added. Print its QR sticker and put it on the boot.`,
  };
}

async function removed(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const b = await myBoot(db, me, body.boot_id);
  const dep = await openDeployment(db, b.id);
  removeCheck(dep);
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  const now = new Date().toISOString();
  const { data: done, error } = await db.from("boot_deployments")
    .update({ status: "unlocked", unlocked_at: now, unlock_transport: "manual" })
    .eq("id", dep.id).eq("status", "release_authorized").select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "changed", "This placement changed while you were on it. Reload and try again.");
  await db.from("boots").update({ stored_at: now }).eq("id", b.id);
  await db.from("boot_events").insert({
    boot_id: b.id, deployment_id: dep.id, source: "server", transport: "web", action: "removed", actor_member_id: me.member_id,
    lat, lon, gps_accuracy_m: acc, details: { name: me.name, ...by(me) },
  });
  return { ok: true, message: "Marked removed. The boot is ready for the next car." };
}

// ---------------------------------------------------------------- payments log (LotLogic admins)
async function propertyPoints(db: SupabaseClient): Promise<PropertyPoint[]> {
  const { data, error } = await db.from("properties").select("id, name, lat, lng").is("archived_at", null);
  if (error) throw error;
  return (data ?? []) as PropertyPoint[];
}

async function listSquarePayments(sinceIso: string): Promise<{ ok: boolean; error?: string; payments: SquarePayment[] }> {
  const token = Deno.env.get("SQUARE_ACCESS_TOKEN");
  const location = Deno.env.get("SQUARE_LOCATION_ID");
  if (!token || !location) return { ok: false, error: "square_not_configured", payments: [] };
  const base = (Deno.env.get("SQUARE_ENV") ?? "sandbox") === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
  const out: SquarePayment[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ location_id: location, begin_time: sinceIso, sort_order: "DESC", limit: "100" });
    if (cursor) qs.set("cursor", cursor);
    let r: Response;
    try {
      r = await fetch(`${base}/v2/payments?${qs}`, { headers: { Authorization: `Bearer ${token}`, "Square-Version": "2025-01-23" } });
    } catch {
      return { ok: false, error: "square_unreachable", payments: out };
    }
    const j = await r.json().catch(() => null) as { payments?: SquarePayment[]; cursor?: string } | null;
    if (!r.ok) return { ok: false, error: `square_${r.status}`, payments: out };
    out.push(...(j?.payments ?? []));
    cursor = j?.cursor;
    if (!cursor) break;
  }
  return { ok: true, payments: out };
}

async function payments(db: SupabaseClient, me: Me, url: URL) {
  if (!me.lotlogic) throw new HttpError(403, "not_allowed", "The payments log is for LotLogic admins.");
  const asked = Number(url.searchParams.get("days"));
  const days = asked > 0 ? Math.min(730, asked) : null;
  const since = logSince(Date.now(), days); // never before the log start: earlier payments were tests
  const [deps, props, boots, partners, refunds, square, members] = await Promise.all([
    db.from("boot_deployments").select("*").gte("created_at", new Date(Date.parse(since) - 30 * 86400_000).toISOString())
      .order("created_at", { ascending: false }).limit(2000),
    propertyPoints(db),
    db.from("boots").select("id, label, qr_code"),
    db.from("enforcement_partners").select("id, company_name"),
    db.from("boot_refunds").select("deployment_id, square_refund_id, amount_cents, status, reason, created_at"),
    listSquarePayments(since),
    db.from("partner_members").select("id, name"),
  ]);
  if (deps.error) throw deps.error;
  const memberBy = new Map((members.data ?? []).map((m) => [m.id, m.name]));
  const bootBy = new Map((boots.data ?? []).map((b) => [b.id, b]));
  const partnerBy = new Map((partners.data ?? []).map((p) => [p.id, p.company_name]));
  const propBy = new Map(props.map((p) => [p.id, p.name]));
  const refundsBy = new Map<string, unknown[]>();
  for (const r of refunds.data ?? []) refundsBy.set(r.deployment_id, [...(refundsBy.get(r.deployment_id) ?? []), r]);

  const placement = (d: Record<string, unknown>) => {
    const point = placementPoint(d);
    const geo = point ? matchProperty(point.lat, point.lon, props) : null;
    const declared = typeof d.property_id === "string" ? propBy.get(d.property_id) ?? null : null;
    const b = bootBy.get(d.boot_id as string);
    return {
      id: d.id, status: d.status, boot: b?.label ?? null, boot_qr: b?.qr_code ?? null, company: partnerBy.get(d.partner_id as string) ?? null,
      plate: d.plate_text, plate_state: d.plate_state,
      vehicle: [d.vehicle_color, d.vehicle_make, d.vehicle_model].filter(Boolean).join(" ") || null,
      property: declared, gps: point ? { ...point, accuracy_m: d.lock_accuracy_m ?? null } : null, geo,
      property_mismatch: !!(declared && geo?.at_property && geo.property_id !== d.property_id),
      applied_at: d.applied_at, driver: d.driver_signed_name, paid_at: d.paid_at, released_at: d.released_at,
      release_reason: d.release_reason, unlocked_at: d.unlocked_at, cancelled_at: d.cancelled_at,
      fee_cents: d.fee_cents, paid_amount_cents: d.paid_amount_cents, square_fee_cents: d.square_fee_cents,
      lotlogic_share_cents: d.lotlogic_share_cents, partner_share_cents: d.partner_share_cents,
      refunded_amount_cents: d.refunded_amount_cents, refunds: refundsBy.get(d.id as string) ?? [],
      payer_phone: d.payer_phone, payer_email: d.payer_email, partner_paid_out_at: d.partner_paid_out_at,
      square_payment_id: d.square_payment_id, square_order_id: d.square_order_id,
      cash_received_by: typeof d.cash_received_by === "string" ? memberBy.get(d.cash_received_by) ?? null : null,
      motorist_release_name: d.motorist_release_name ?? null,
    };
  };

  const { pairs, paidNotInSquare } = joinSquare(square.payments, (deps.data ?? []) as Array<Record<string, unknown> & { id: string }>);
  const rows = [];
  for (const { square: p, deployment: d } of pairs) {
    const fee = squareFeeCents(p);
    // Keep the deployment's record of Square in step: the payment id, and the processing fee, which the
    // payment webhook does not carry when it first fires (both paid tests on 2026-11-11 recorded 0).
    // Only a completed payment is written back: a declined card that was retried must not claim the placement.
    if (d && p.status === "COMPLETED" && ((fee != null && fee > 0 && !d.square_fee_cents) || !d.square_payment_id)) {
      const patch: Record<string, unknown> = {};
      if (fee != null && fee > 0 && !d.square_fee_cents) { patch.square_fee_cents = fee; d.square_fee_cents = fee; }
      if (!d.square_payment_id) { patch.square_payment_id = p.id; d.square_payment_id = p.id; }
      await db.from("boot_deployments").update(patch).eq("id", d.id);
    }
    const amount = p.amount_money?.amount ?? null;
    rows.push({
      kind: d ? "boot" : "other",
      square: {
        id: p.id, created_at: p.created_at, status: p.status, amount_cents: amount, currency: p.amount_money?.currency ?? "USD",
        fee_cents: fee, net_cents: amount != null ? amount - (fee ?? 0) - (p.refunded_money?.amount ?? 0) : null,
        refunded_cents: p.refunded_money?.amount ?? 0, card_brand: p.card_details?.card?.card_brand ?? null,
        card_last4: p.card_details?.card?.last_4 ?? null, receipt_url: p.receipt_url ?? null, receipt_number: p.receipt_number ?? null,
        buyer_email: p.buyer_email_address ?? null, source: p.source_type ?? null, note: p.note ?? null,
        dashboard_url: squareDashboardUrl(p.id),
      },
      placement: d ? placement(d) : null,
    });
  }
  // Placements marked paid in this period that Square did not list. Only a claim when Square answered;
  // deployments are read 30 days further back than Square so a late payment still joins.
  // Cash taken by an agent is never in Square: it is listed as cash, not as missing.
  for (const d of paidNotInSquare) {
    if (typeof d.paid_at !== "string" || d.paid_at < since) continue;
    const isCash = d.release_reason === "cash";
    rows.push({ kind: "boot", square: null, placement: placement(d), cash: isCash, not_in_square: !isCash && square.ok });
  }
  return { ok: true, days, since, square_ok: square.ok, square_error: square.error ?? null, rows };
}
