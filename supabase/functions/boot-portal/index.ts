// boot-portal: the agent / dispatch boot portal API. Public endpoint, own auth. LotLogic fields keyed boots only:
// ordinary numbered boots opened with their key, with no electronics (docs/keyed-boots.md). Boots are not registered or
// assigned: the record is the placement (boot_deployments) and its evidence trail. Nothing here ever talks to a boot.
// Agents sign in with their LotLogic email + password (partner_members.password_hash, bcrypt). Sessions are random
// bearer tokens stored hashed in boot_portal_sessions (12 h).
//
//   POST /boot-portal/login        {email, password}            -> {token, me}
//   POST /boot-portal/logout
//   GET  /boot-portal/me
//   GET  /boot-portal/placements                                -> boots on cars now, and those taken off in the last 24 h
//   GET  /boot-portal/placement?id=                             -> one placement, with the evidence
//   GET  /boot-portal/properties                                -> properties I can boot at
//   POST /boot-portal/photo-url    {content_type, kind, deployment_id?} -> signed upload URL. kind plate | lock | signature:
//                                   for a new placement (no deployment_id); motorist | emergency: for an existing one
//   POST /boot-portal/read-plate   {photo_path}  -> the plate photo read by Plate Recognizer (plate_read.ts): {read: {plate,
//                                   state, make, model, color}}, all null when nothing could be read (the agent types it)
//   POST /boot-portal/lock         {plate_text, plate_state?, property_id?, boot_number?, plate_photo_path?, plate_read?,
//                                   photo_path, signature_path, signed_name, vehicle_*?, lat?, lon?, accuracy_m?, notes?}
//                                   -> place a boot: the photo of the plate, one wide photo of the boot on the car with the
//                                   the plate (read from the photo, checked by the agent), the
//                                   agent's signed attestation, and the number on the boot if they typed it. One open
//                                   placement per plate.
//   POST /boot-portal/unlock       {deployment_id, waive: true, note}  -> admin/dispatch: release without payment
//   POST /boot-portal/cash         {deployment_id, amount_cents, motorist_name, signature_path, lat?, lon?, accuracy_m?}
//                                   -> any agent of the company: the motorist paid them in cash and signed the release
//                                   (_shared/release.ts) on their phone; releases the placement (release_reason cash)
//   GET  /boot-portal/card-recent                              -> card payments on LotLogic's Square in the last 3 h not yet
//                                   tied to a boot, newest first (card.ts): the agent picks one if Square didn't send it back
//   POST /boot-portal/card         {deployment_id, transaction_id? | payment_id?, motorist_name, signature_path, lat?, lon?,
//                                   accuracy_m?} -> any agent of the company: the agent charged the motorist's card on
//                                   LotLogic's Square app (Tap to Pay); the payment is looked up in Square, must be
//                                   completed and unclaimed, and its amount is what is recorded (release_reason paid)
//   POST /boot-portal/fee          {deployment_id, amount_cents} -> any agent of the company: what the boot's pay QR (the
//                                   pay page for this one placement) charges; any amount above zero
//   POST /boot-portal/emergency    {deployment_id, reason, explanation, photo_path?, lat?, lon?, accuracy_m?}
//                                   -> any signed-in user: release now, paid or not; logged permanently for review
//   GET  /boot-portal/tow-requests -> a tow company's boot tow requests at the properties it tows for (open ones, and
//                                  ones cancelled in the last 6 h), with confirm / ETA state. Any signed-in member.
//   POST /boot-portal/tow-confirm  {deployment_id} -> the tow company confirms from its portal (same as texting YES)
//   POST /boot-portal/tow          {deployment_id}  -> texts the property's tow company the boot's details (any agent;
//                                  once per boot, while it is on the car and unpaid)
//   POST /boot-portal/removed      {deployment_id, removed_at, collected_cents, tow_dispatched, note?, lat?, lon?, accuracy_m?}
//                                  -> the agent took the released boot off (time, amount collected and tow required)
//   GET  /boot-portal/payments     LotLogic admins: every Square payment since PAYMENTS_LOG_START (2026-11-15) joined
//                                   to its boot placement, plus cash taken by agents, with the placement GPS matched
//                                   to the nearest property (payments.ts); ?days= narrows it to the last n days
//   GET  /boot-portal/camera-pass  LotLogic admins and agents: a 15-minute pass for the PTZ camera runner (cameras.ts)
//   GET  /boot-portal/strip-malls  LotLogic admins and agents: every strip mall, for its live cameras (a LotLogic driver: his assigned lots)
//   GET  /boot-portal/do-not-tow?property_id=  LotLogic admins: a strip mall's do-not-tow list (do_not_tow.ts)
//   POST /boot-portal/do-not-tow-add     {property_id, plate_text, note?}  LotLogic admins
//   POST /boot-portal/do-not-tow-remove  {property_id, id}                 LotLogic admins
//        lock refuses a plate on the list at a strip mall (409 do_not_tow)
//   GET  /boot-portal/agents       LotLogic admins: LotLogic's boot agents (agents.ts), with the properties to pick from
//   POST /boot-portal/agent-add    {name, email, phone?, role: driver|dispatcher, property_ids}  -> set-password email
//   POST /boot-portal/agent-resend {member_id}                  -> a new set-password email
//   POST /boot-portal/agent-remove {member_id}                  -> removed_at, and their portal sessions ended
// The motorist side (pay by card after signing the release) is boot-pay.
// A LotLogic agent (a portal member of the "LotLogic" company) boots at the properties assigned to them if a driver,
// at any live property if a dispatcher: LotLogic owns no property, it boots at its customers'.
// LotLogic admins (BOOT_ADMIN_EMAILS) can call every route with their main-dashboard session instead of a portal token:
// the backend's /auth/me says who it is (admin.ts). An admin sees and acts on every partner's placements, as role admin. A
// team member signed in to the main dashboard (a LotLogic agent in the Enforcement tab) is the same member a portal
// /login gives, with the same scope.
// Deploy with verify_jwt = false.
import bcrypt from "npm:bcryptjs@2.4.3";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { admin, bytesToHex, CORS, HttpError, json, PHOTO_BUCKET } from "../_shared/boot.ts";
import { agentCardReleaseText, cashReleaseText } from "../_shared/release.ts";
import { attestation, bootNumber, OPEN, openCheck, removeCheck } from "./keyed.ts";
import { cashBody } from "./cash.ts";
import { bootOffBody, bootOffLine, removalBody, removalLine } from "./removal.ts";
import { ETA_TOKEN_TTL_MS, etaMinutes, newEtaToken, sendSms, towCancelText, towRef, towState, towText, validLatLon, usPhone } from "./tow.ts";
import { plateCheck } from "./plate_check.ts";
import { propertyView } from "./property_view.ts";
import { cardBody, checkCardPayment, feeAmount, paymentIdFromOrder, unclaimedCardPayments } from "./card.ts";
import { adminEmails, adminFromAuthMe, DEFAULT_DASHBOARD_API, looksLikeJwt, memberFromAuthMe } from "./admin.ts";
import { addAgent, isLotLogicAgent, listAgents, removeAgent, resendAgent, supabaseStore, type TeamCall } from "./agents.ts";
import { joinSquare, logSince, matchProperty, placementPoint, squareDashboardUrl, squareFeeCents, type PropertyPoint, type SquarePayment } from "./payments.ts";
import { annotatePauses } from "./pause_gate.ts";
import { refuseIfPaused } from "./lock_pause.ts";
import { cameraPass } from "./cameras.ts";
import { dntNote, dntPlate, refuseIfDoNotTow, type DntReads } from "./do_not_tow.ts";
import { readPauses } from "../_shared/pause.ts";
import { NO_READ, readPlate } from "./plate_read.ts";

const SESSION_H = 12;
// bcrypt of a random string: compared against when the email is unknown, so timing doesn't reveal accounts.
const DUMMY_HASH = "$2a$10$laXPKNaVcX4xyuw2SthIfeOzusR3T4Wj6YYIEqzQxb/.8KDv9KD.2";

type Me = {
  member_id: string | null; partner_id: string | null; role: "admin" | "dispatcher" | "driver"; name: string; email: string; company: string;
  lotlogic?: boolean; // a LotLogic admin on a dashboard session: every partner's boots, no partner_members row
};
const ADMIN_EMAILS = adminEmails(Deno.env.get("BOOT_ADMIN_EMAILS"));
const DASHBOARD_API = (Deno.env.get("LOTLOGIC_API_URL") ?? DEFAULT_DASHBOARD_API).replace(/\/+$/, "");
const PR_TOKEN = Deno.env.get("PLATE_RECOGNIZER_TOKEN") ?? "";
/** Who did it, for the audit details: the admin's email when there is no member id to point at. */
const by = (me: Me) => (me.lotlogic ? { admin_email: me.email } : {});
/** The name part of cash_received_by_admin ("Name <email>"). */
const adminName = (s: string) => s.replace(/\s*<[^>]*>\s*$/, "") || s;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const db = admin();
  const url = new URL(req.url);
  const route = url.pathname.split("/").filter(Boolean).pop();
  try {
    if (route === "login" && req.method === "POST") return json(await login(db, req));
    // The tow truck's location link (no login: the token in the link is the key). See towEta.
    if (route === "tow-eta") return json(await towEta(db, req, url));
    const { me, tokenHash, dashToken } = await requireSession(db, req);
    if (req.method === "GET") {
      if (route === "me") return json({ ok: true, me });
      if (route === "agents") return json(await listAgents(supabaseStore(db), me));
      if (route === "placements") return json(await listPlacements(db, me));
      if (route === "placement") return json(await placementDetail(db, me, url.searchParams.get("id")));
      if (route === "tow-requests") return json(await towRequests(db, me));
      if (route === "properties") return json(annotatePauses(await listProperties(db, me), await readPauses(db, new Date())));
      if (route === "payments") return json(await payments(db, me, url));
      if (route === "camera-pass") return json(await cameraPassFor(db, me));
      if (route === "do-not-tow") return json(await listDoNotTow(db, me, url.searchParams.get("property_id")));
      if (route === "card-recent") return json(await cardRecent(db, me));
      if (route === "strip-malls") return json(await listStripMalls(db, me));
      if (route === "plate-check" || route === "property-view") {
        const [props, pauses] = await Promise.all([listProperties(db, me), readPauses(db, new Date())]);
        // A LotLogic driver sees his own lots only (owner, 2027-01-02: "only seeing the apartments he's at").
        const mine = ownBootsOnly(me) ? props.properties.filter((p) => (p as { assigned?: boolean }).assigned === true) : props.properties;
        const active = pauses.ok ? pauses.active : null;
        if (route === "property-view") {
          return json(await propertyView(db, { propertyId: url.searchParams.get("property_id"), now: new Date(), myProperties: mine, pauses: active }));
        }
        return json(await plateCheck(db, {
          plate: url.searchParams.get("plate"), propertyId: url.searchParams.get("property_id"), now: new Date(),
          myProperties: mine, pauses: active,
        }));
      }
    }
    if (req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      if (route === "logout") {
        if (tokenHash) await db.from("boot_portal_sessions").update({ revoked_at: new Date().toISOString() }).eq("token_hash", tokenHash);
        return json({ ok: true });
      }
      if (route === "photo-url") return json(await photoUrl(db, me, body));
      if (route === "read-plate") return json(await readPlatePhoto(db, me, body));
      if (route === "lock") return json(await lock(db, me, body));
      if (route === "unlock") return json(await unlock(db, me, body));
      if (route === "cash") return json(await cash(db, me, body));
      if (route === "card") return json(await card(db, me, body));
      if (route === "fee") return json(await setFee(db, me, body));
      if (route === "emergency") return json(await emergency(db, me, body, req));
      if (route === "removed") return json(await removed(db, me, body));
      if (route === "boot-off") return json(await bootOff(db, me, body));
      if (route === "tow") return json(await dispatchTow(db, me, body));
      if (route === "tow-confirm") return json(await confirmTow(db, me, body));
      if (route === "agent-add") return json(await addAgent(supabaseStore(db), teamCall(dashToken), me, body));
      if (route === "agent-resend") return json(await resendAgent(supabaseStore(db), teamCall(dashToken), me, body));
      if (route === "agent-remove") return json(await removeAgent(supabaseStore(db), teamCall(dashToken), me, body));
      if (route === "do-not-tow-add") return json(await addDoNotTow(db, me, body));
      if (route === "do-not-tow-remove") return json(await removeDoNotTow(db, me, body));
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

// ---------------------------------------------------------------- placements
// A placement (boot_deployments row) is the record: boots themselves are not registered (docs/keyed-boots.md).
const LIST_COLS = "id, status, plate_text, plate_state, boot_number, property_id, vehicle_make, vehicle_model, vehicle_color, " +
  "applied_at, applied_by, created_at, fee_cents, paid_at, release_reason, released_at, unlocked_at, cancelled_at, partner_id";
const vehicleOf = (d: Record<string, unknown>) => [d.vehicle_color, d.vehicle_make, d.vehicle_model].filter(Boolean).join(" ") || null;

// Owner, 2026-12-26: "for now the twilio text to the tow driver isn't working so instruct him to call". Until the
// TOW_SMS_ENABLED secret is "true", Dispatch tow shows the tow company's line, the agent calls, and taps "I called
// them" to log it (via: "call"); taking off a boot marked for tow tells him to call to cancel. No text is attempted.
const towTexts = () => Deno.env.get("TOW_SMS_ENABLED") === "true";

// Owner, 2026-12-26: a LotLogic driver sees "only the boots he has": the placements he put on (applied_by). Dispatchers
// and admins see every LotLogic boot.
const ownBootsOnly = (me: Me) => !me.lotlogic && me.role === "driver" && isLotLogicAgent(me);

/** One placement the signed-in user may act on: their company's (a LotLogic driver: his own), or any for a LotLogic admin. */
async function myPlacement(db: SupabaseClient, me: Me, id: unknown) {
  if (typeof id !== "string" || !UUID.test(id)) throw new HttpError(400, "placement_required");
  const { data: dep } = await db.from("boot_deployments").select("*").eq("id", id).maybeSingle();
  if (!dep || (!me.lotlogic && dep.partner_id !== me.partner_id) || (ownBootsOnly(me) && dep.applied_by !== me.member_id)) {
    throw new HttpError(404, "unknown_placement", "That placement isn't yours.");
  }
  return dep;
}

/** The company a new placement belongs to: the agent's, or LotLogic's for a LotLogic admin. */
async function placingPartner(db: SupabaseClient, me: Me): Promise<string> {
  if (!me.lotlogic && me.partner_id) return me.partner_id;
  const id = await supabaseStore(db).lotlogicPartnerId();
  if (!id) throw new HttpError(409, "no_lotlogic_company", "There is no active LotLogic company to boot for.");
  return id;
}

/** A short-lived pass for the PTZ camera runner: LotLogic's admins and agents only. */
/** The property ids a tow company's member may see (properties.tow_company_id = their company). */
async function towCompanyPropertyIds(db: SupabaseClient, me: Me): Promise<string[]> {
  const { data, error } = await db.from("properties").select("id").eq("tow_company_id", me.partner_id).is("archived_at", null);
  if (error) throw error;
  return (data ?? []).map((p) => p.id);
}

/** A LotLogic driver's assigned lots (partner_member_properties): his Cameras tab and his camera pass. */
async function assignedPropertyIds(db: SupabaseClient, me: Me): Promise<string[]> {
  const { data, error } = await db.from("partner_member_properties").select("property_id").eq("member_id", me.member_id);
  if (error) throw error;
  return (data ?? []).map((r) => r.property_id);
}

async function cameraPassFor(db: SupabaseClient, me: Me) {
  const env = { url: Deno.env.get("CAMERA_RUNNER_URL"), secret: Deno.env.get("CAMERA_RUNNER_SECRET") };
  if (!me.lotlogic && !isLotLogicAgent(me)) {
    // A tow company: only its properties' cameras, and only once the runner enforces `props` (see cameras.ts).
    if (Deno.env.get("CAMERA_PASS_TOW_COMPANIES") !== "true") {
      throw new HttpError(403, "tow_cameras_off", "Live cameras for your properties aren't switched on yet. LotLogic will let you know.");
    }
    const props = await towCompanyPropertyIds(db, me);
    if (!props.length) throw new HttpError(403, "not_allowed", "No properties are assigned to your company.");
    const pass = await cameraPass(`tow:${me.member_id}`, env, Date.now(), props);
    if (!pass) throw new HttpError(503, "cameras_not_set_up", "The cameras aren't connected yet.");
    return { ok: true, ...pass };
  }
  // A LotLogic driver: his assigned lots only (owner, 2026-12-27: Jeremiah "needs to see the cameras from 3720 and 5015").
  const props = ownBootsOnly(me) ? await assignedPropertyIds(db, me) : undefined;
  if (props && !props.length) throw new HttpError(403, "not_allowed", "No properties are assigned to you yet.");
  const pass = await cameraPass(me.member_id ? `member:${me.member_id}` : `admin:${me.email}`, env, Date.now(), props);
  if (!pass) throw new HttpError(503, "cameras_not_set_up", "The cameras aren't connected yet.");
  return { ok: true, ...pass };
}

// ── A strip mall's do-not-tow list (do_not_tow.ts) ──
// LotLogic's admins only: they keep the list; lock() refuses a listed plate for everyone.
const DNT_COLS = "id, plate_text, note, created_at, created_by";

function dntReads(db: SupabaseClient): DntReads {
  return {
    stripMall: async (pid) => {
      const { data, error } = await db.from("properties").select("is_strip_mall").eq("id", pid).maybeSingle();
      return error ? null : data?.is_strip_mall === true;
    },
    listed: async (pid, plate) => {
      const { data, error } = await db.from("property_do_not_tow").select("id").eq("property_id", pid).eq("plate_text", plate).limit(1);
      return error ? null : (data ?? []).length > 0;
    },
  };
}

/**
 * Every live strip mall, for LotLogic's admins and agents (owner, 2026-12-15: every agent
 * watches every strip mall's cameras, whatever properties they are assigned to).
 */
async function listStripMalls(db: SupabaseClient, me: Me) {
  if (!me.lotlogic && !isLotLogicAgent(me)) {
    // A tow company: the properties it tows for (its Cameras tab).
    const ids = await towCompanyPropertyIds(db, me);
    if (!ids.length) return { ok: true, properties: [] };
    const { data, error } = await db.from("properties").select("id, name, address").in("id", ids).order("name");
    if (error) throw error;
    return { ok: true, properties: data ?? [] };
  }
  if (ownBootsOnly(me)) {
    // A LotLogic driver: the lots assigned to him (his Cameras tab).
    const ids = await assignedPropertyIds(db, me);
    if (!ids.length) return { ok: true, properties: [] };
    const { data, error } = await db.from("properties").select("id, name, address").in("id", ids).is("archived_at", null).order("name");
    if (error) throw error;
    return { ok: true, properties: data ?? [] };
  }
  const { data, error } = await db.from("properties").select("id, name, address")
    .eq("is_strip_mall", true).is("archived_at", null).order("name");
  if (error) throw error;
  return { ok: true, properties: data ?? [] };
}

/** The property id, checked: a strip mall that exists. Only LotLogic's admins get this far. */
async function dntProperty(db: SupabaseClient, me: Me, raw: unknown): Promise<string> {
  if (!me.lotlogic) throw new HttpError(403, "not_allowed", "The do-not-tow list is kept by LotLogic.");
  const pid = typeof raw === "string" ? raw.trim() : "";
  if (!UUID.test(pid)) throw new HttpError(400, "bad_property");
  const { data, error } = await db.from("properties").select("is_strip_mall").eq("id", pid).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "not_found");
  if (data.is_strip_mall !== true) throw new HttpError(409, "not_strip_mall", "Only a strip mall has a do-not-tow list.");
  return pid;
}

async function listDoNotTow(db: SupabaseClient, me: Me, rawId: string | null) {
  const pid = await dntProperty(db, me, rawId);
  const { data, error } = await db.from("property_do_not_tow").select(DNT_COLS).eq("property_id", pid).order("plate_text");
  if (error) throw error;
  return { ok: true, plates: data ?? [] };
}

async function addDoNotTow(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const pid = await dntProperty(db, me, body.property_id);
  const plate = dntPlate(body.plate_text);
  if (!plate) throw new HttpError(400, "plate_required", "Type the plate.");
  const { data, error } = await db.from("property_do_not_tow")
    .upsert({ property_id: pid, plate_text: plate, note: dntNote(body.note), created_by: me.email }, { onConflict: "property_id,plate_text" })
    .select(DNT_COLS).single();
  if (error) throw error;
  return { ok: true, plate: data };
}

async function removeDoNotTow(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const pid = await dntProperty(db, me, body.property_id);
  const id = typeof body.id === "string" ? body.id : "";
  if (!UUID.test(id)) throw new HttpError(400, "bad_id");
  const { error } = await db.from("property_do_not_tow").delete().eq("id", id).eq("property_id", pid);
  if (error) throw error;
  return { ok: true };
}

/** On a car now, plus those taken off in the last 24 h. */
async function listPlacements(db: SupabaseClient, me: Me) {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  let q = db.from("boot_deployments").select(LIST_COLS)
    .or(`status.in.(${OPEN.join(",")}),updated_at.gte.${since}`).order("created_at", { ascending: false }).limit(300);
  if (!me.lotlogic) q = q.eq("partner_id", me.partner_id);
  if (ownBootsOnly(me)) q = q.eq("applied_by", me.member_id);
  const { data, error } = await q;
  if (error) throw error;
  // deno-lint-ignore no-explicit-any
  const rows = (data ?? []) as Record<string, any>[];
  const propIds = [...new Set(rows.map((r) => r.property_id).filter(Boolean))];
  const memberIds = [...new Set(rows.map((r) => r.applied_by).filter(Boolean))];
  const [props, members] = await Promise.all([
    propIds.length ? db.from("properties").select("id, name").in("id", propIds) : Promise.resolve({ data: [] }),
    memberIds.length ? db.from("partner_members").select("id, name").in("id", memberIds) : Promise.resolve({ data: [] }),
  ]);
  const propBy = new Map((props.data ?? []).map((p: { id: string; name: string }) => [p.id, p.name]));
  const memberBy = new Map((members.data ?? []).map((m: { id: string; name: string }) => [m.id, m.name]));
  return {
    ok: true, me,
    placements: rows.map((d) => ({
      id: d.id, status: d.status, plate_text: d.plate_text, plate_state: d.plate_state, boot_number: d.boot_number,
      property_id: d.property_id, property: d.property_id ? propBy.get(d.property_id) ?? null : null, vehicle: vehicleOf(d),
      applied_at: d.applied_at ?? d.created_at, applied_by_name: d.applied_by ? memberBy.get(d.applied_by) ?? null : null,
      fee_cents: d.fee_cents, paid_at: d.paid_at, release_reason: d.release_reason, released_at: d.released_at,
      unlocked_at: d.unlocked_at, cancelled_at: d.cancelled_at,
    })),
  };
}

async function placementDetail(db: SupabaseClient, me: Me, id: string | null) {
  const dep = await myPlacement(db, me, id);
  const [photo_url, plate_photo_url, signature_url, motorist_signature_url] = await Promise.all([
    signedRead(db, dep.lock_photo_url), signedRead(db, dep.plate_photo_path), signedRead(db, dep.driver_signature_path),
    signedRead(db, dep.motorist_release_signature_path),
  ]);
  let cash_received_by_name: string | null = null;
  if (dep.cash_received_by) {
    cash_received_by_name = (await db.from("partner_members").select("name").eq("id", dep.cash_received_by).maybeSingle()).data?.name ?? null;
  } else if (dep.cash_received_by_admin) {
    cash_received_by_name = adminName(dep.cash_received_by_admin);
  }
  let property: string | null = null;
  let tow_company: string | null = null;
  let tow_company_phone: string | null = null; // the agent can call them from Dispatch tow (owner, 2026-12-26)
  if (dep.property_id) {
    const p = (await db.from("properties").select("name, tow_company_id").eq("id", dep.property_id).maybeSingle()).data;
    property = p?.name ?? null;
    if (p?.tow_company_id) {
      const co = (await db.from("enforcement_partners").select("company_name, phone").eq("id", p.tow_company_id).maybeSingle()).data;
      tow_company = co?.company_name ?? null;
      tow_company_phone = co?.phone ?? null;
    }
  }
  const towEvents = (action: string) => db.from("boot_events").select("server_ts, details").eq("deployment_id", dep.id).eq("action", action)
    .order("server_ts", { ascending: false }).limit(1);
  const [dispatched, confirmed, etas] = await Promise.all([towEvents("tow_dispatched"), towEvents("tow_confirmed"), towEvents("tow_eta")]);
  const tow = towState(dispatched.data, confirmed.data, etas.data);
  const point = placementPoint(dep);
  const geo = point ? matchProperty(point.lat, point.lon, await propertyPoints(db)) : null;
  return {
    ok: true, me,
    placement: {
      id: dep.id, status: dep.status, plate_text: dep.plate_text, plate_state: dep.plate_state, boot_number: dep.boot_number ?? null,
      property, property_id: dep.property_id, vehicle: vehicleOf(dep),
      fee_cents: dep.fee_cents, applied_at: dep.applied_at ?? dep.created_at, lock_confirmed_at: dep.lock_confirmed_at,
      paid_at: dep.paid_at, paid_amount_cents: dep.paid_amount_cents, release_reason: dep.release_reason,
      released_at: dep.released_at, unlocked_at: dep.unlocked_at, cancelled_at: dep.cancelled_at, notes: dep.notes, photo_url, plate_photo_url,
      driver_signed_name: dep.driver_signed_name, driver_signed_at: dep.driver_signed_at, driver_attestation: dep.driver_attestation,
      signature_url, cash_received_by: cash_received_by_name, motorist_release_name: dep.motorist_release_name ?? null,
      motorist_release_at: dep.motorist_release_at ?? null, motorist_release_text: dep.motorist_release_text ?? null,
      motorist_release_via: dep.motorist_release_via ?? null, motorist_signature_url,
      emergency_unlocked_at: dep.emergency_unlocked_at, emergency_reason: dep.emergency_reason,
      emergency_reason_label: dep.emergency_reason ? EMERGENCY_REASONS[dep.emergency_reason] ?? dep.emergency_reason : null,
      emergency_explanation: dep.emergency_explanation,
      gps: point ? { ...point, accuracy_m: dep.lock_accuracy_m ?? null } : null,
      geo, tow, tow_company, tow_company_phone, tow_by_text: towTexts(),
    },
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
    // LotLogic owns no property: every LotLogic agent, driver or dispatcher, boots at any live
    // property that isn't paused (owner, 2026-12-15); lock()'s pause check refuses a paused one.
    // Assignments (partner_member_properties) no longer limit where an agent boots. They do say a driver's lots: his
    // boot requests go only to those (owner, 2026-12-26; the backend's boot_sender_property_ids enforces it), so each
    // property carries `assigned` for a driver.
    const { data, error } = await db.from("properties").select("id, name, address, is_strip_mall").is("archived_at", null).order("name");
    if (error) throw error;
    if (me.role !== "driver") return { ok: true, properties: data ?? [] };
    const { data: mine } = await db.from("partner_member_properties").select("property_id").eq("member_id", me.member_id);
    const ids = new Set((mine ?? []).map((r) => r.property_id));
    return { ok: true, properties: (data ?? []).map((p) => ({ ...p, assigned: ids.has(p.id) })) };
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
// The kind asked for -> the file-name prefix checkUpload later insists on. plate: the photo of the plate; lock: the wide
// photo of the boot on the car; sig: the agent's signature (all three before the placement exists, so under
// <partner>/placing/); msig: the motorist's (cash release); emergency: an emergency release (both under
// <partner>/<placement id>/).
type UploadKind = "plate" | "lock" | "sig" | "msig" | "emergency";
const UPLOAD_KIND: Record<string, UploadKind> = { plate: "plate", lock: "lock", signature: "sig", motorist: "msig", emergency: "emergency" };
const PLACING = "placing";
async function photoUrl(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const type = str(body.content_type, 40) ?? "image/jpeg";
  const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" } as Record<string, string>)[type];
  if (!ext) throw new HttpError(400, "bad_photo_type", "Use a JPEG, PNG, WebP or HEIC photo.");
  const kind = UPLOAD_KIND[typeof body.kind === "string" ? body.kind : ""] ?? "lock";
  if ((kind === "sig" || kind === "msig") && type !== "image/png") throw new HttpError(400, "bad_signature_type", "The signature must be a PNG.");
  let folder: string;
  if (kind === "plate" || kind === "lock" || kind === "sig") {
    folder = `${await placingPartner(db, me)}/${PLACING}`;
  } else {
    const dep = await myPlacement(db, me, body.deployment_id);
    folder = `${dep.partner_id}/${dep.id}`;
  }
  const path = `${folder}/${kind}-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  const { data, error } = await db.storage.from(PHOTO_BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new HttpError(500, "photo_upload_unavailable", "Couldn't start the photo upload. Try again.");
  return { ok: true, upload_url: data.signedUrl, photo_path: `${PHOTO_BUCKET}/${path}` };
}

/** The uploaded file exists in the expected folder with the expected kind prefix. */
async function checkUpload(db: SupabaseClient, folder: string, path: string | null, kind: UploadKind) {
  const prefix = `${PHOTO_BUCKET}/${folder}/`;
  if (!path || !path.startsWith(prefix)) return false;
  const name = path.slice(prefix.length);
  if (!name.startsWith(`${kind}-`) || name.includes("/")) return false;
  const { data: objs } = await db.storage.from(PHOTO_BUCKET).list(folder, { search: name });
  return !!objs?.some((o) => o.name === name);
}

// ---------------------------------------------------------------- read the plate photo
// The agent photographs the plate instead of typing it (plate_read.ts). A reader that is down or finds nothing is not
// an error: the screen asks the agent to type the plate.
async function readPlatePhoto(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const folder = `${await placingPartner(db, me)}/${PLACING}`;
  const photo = str(body.photo_path, 300);
  if (!(await checkUpload(db, folder, photo, "plate"))) {
    throw new HttpError(400, "photo_required", "Take the photo of the plate first (or it didn't finish uploading).");
  }
  if (!PR_TOKEN) return { ok: true, read: NO_READ };
  const { data: image } = await db.storage.from(PHOTO_BUCKET).download(photo!.slice(PHOTO_BUCKET.length + 1));
  if (!image) return { ok: true, read: NO_READ };
  try {
    return { ok: true, read: await readPlate(image, { token: PR_TOKEN }) };
  } catch (e) {
    console.error("read-plate", e);
    return { ok: true, read: NO_READ };
  }
}

// ---------------------------------------------------------------- place a boot on a car
async function lock(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const partnerId = await placingPartner(db, me);
  const plate = str(body.plate_text, 12)?.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const plateState = str(body.plate_state, 4)?.toUpperCase() ?? null;
  const number = bootNumber(body.boot_number);
  const photo = str(body.photo_path, 300);
  const sig = str(body.signature_path, 300);
  const platePhoto = str(body.plate_photo_path, 300);
  const plateRead = str(body.plate_read, 12);
  const signedName = str(body.signed_name, 80);
  if (!plate) throw new HttpError(400, "plate_required", "Type the plate.");
  if (!signedName || signedName.length < 2) throw new HttpError(400, "name_required", "Type your name to sign.");
  // The evidence trail: one wide photo with the boot on the wheel and the car in view, and the agent's signature.
  const folder = `${partnerId}/${PLACING}`;
  const [hasPhoto, hasSig, hasPlatePhoto] = await Promise.all([
    checkUpload(db, folder, photo, "lock"), checkUpload(db, folder, sig, "sig"), platePhoto ? checkUpload(db, folder, platePhoto, "plate") : true,
  ]);
  if (!hasPlatePhoto) throw new HttpError(400, "plate_photo_required", "The photo of the plate didn't finish uploading. Take it again.");
  if (!hasPhoto) throw new HttpError(400, "photo_required", "Take the wide photo of the boot on the car first (or it didn't finish uploading).");
  if (!hasSig) throw new HttpError(400, "signature_required", "Sign in the box first.");
  const { data: already } = await db.from("boot_deployments").select("id").eq("plate_text", plate).in("status", OPEN).limit(1).maybeSingle();
  if (already) throw new HttpError(409, "already_booted", `${plate} already has a boot on it.`);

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
  // A strip mall's do-not-tow list (do_not_tow.ts): a listed plate is never booted there.
  await refuseIfDoNotTow(dntReads(db), propertyId, plate);
  // Enforcement pause (lock_pause.ts): no boot at a paused property. The agent's draft is kept by the screen.
  await refuseIfPaused(db, {
    now: new Date(), propertyId, lat: num(body.lat), lon: num(body.lon), plate,
    myProperties: async () => (await listProperties(db, me)).properties, points: () => propertyPoints(db),
  });
  const { data: partner } = await db.from("enforcement_partners").select("boot_fee_cents").eq("id", partnerId).single();
  const fee = partner?.boot_fee_cents ?? 0;
  if (fee <= 0) throw new HttpError(409, "no_boot_fee", "Your company has no boot fee set, so the motorist couldn't pay. Ask LotLogic to set it.");

  const signedAt = new Date();
  const attest = attestation(signedName, number, plate, plateState, signedAt);
  const { data: dep, error } = await db.from("boot_deployments").insert({
    status: "active", lock_confirmed_at: signedAt.toISOString(), applied_at: signedAt.toISOString(),
    boot_id: null, boot_number: number, partner_id: partnerId, property_id: propertyId, plate_text: plate, plate_state: plateState,
    vehicle_make: str(body.vehicle_make, 40), vehicle_model: str(body.vehicle_model, 40), vehicle_color: str(body.vehicle_color, 30),
    lock_photo_url: photo, plate_photo_path: platePhoto, lock_lat: num(body.lat), lock_lon: num(body.lon), lock_accuracy_m: num(body.accuracy_m),
    applied_by: me.member_id, fee_cents: fee, notes: [str(body.notes, 1000), geoNote].filter(Boolean).join("\n") || null,
    driver_signature_path: sig, driver_signed_name: signedName, driver_signed_at: signedAt.toISOString(), driver_attestation: attest,
  }).select("id").single();
  if (error) {
    if (error.code === "23505") throw new HttpError(409, "already_booted", `${plate} already has a boot on it.`);
    throw error;
  }
  await db.from("boot_events").insert({
    boot_id: null, deployment_id: dep.id, source: "server", transport: "web", action: "driver_signed", actor_member_id: me.member_id,
    lat: num(body.lat), lon: num(body.lon), gps_accuracy_m: num(body.accuracy_m), photo_url: photo,
    details: {
      signed_name: signedName, attestation: attest, signature_path: sig, boot_number: number, plate_photo: platePhoto,
      // What Plate Recognizer read, when the agent changed it before signing.
      ...(plateRead && plateRead !== plate ? { plate_read: plateRead } : {}), ...by(me),
    },
  });
  return {
    ok: true, deployment_id: dep.id, attestation: attest,
    message: "Signed. The boot is on the car. Show the motorist your pay QR, or take their card or cash; then take it off and mark it removed.",
  };
}

// ---------------------------------------------------------------- release without payment (admin / dispatch)
async function unlock(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const dep = await myPlacement(db, me, body.deployment_id);
  openCheck(dep);
  if (dep.status === "release_authorized") return { ok: true, message: "Already released. Take the boot off with its key, then mark it removed." };
  if (!body.waive) {
    throw new HttpError(402, "not_paid", "This boot hasn't been paid. The motorist pays by card on the pay page or in cash, or dispatch can waive the fee.");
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
    boot_id: dep.boot_id, deployment_id: dep.id, source: "server", action: "released", actor_member_id: me.member_id,
    details: { reason: "waived", note, role: me.role, ...by(me) },
  });
  return { ok: true, message: "Released. Take the boot off with its key, then mark it removed." };
}

// ---------------------------------------------------------------- the motorist paid the agent in cash
// Any agent of the company may take cash. The motorist signs the release (_shared/release.ts) on the agent's phone
// first; the record is who took how much, where and when, and the signature. Shares are split as boot_mark_paid splits
// a card payment. A Square checkout the motorist had started stays open in Square: if it is paid as well, the payments
// log shows both on the same placement, to be refunded.
async function cash(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const dep = await myPlacement(db, me, body.deployment_id);
  // The cash is recorded against the agent who holds it (boot_deployments.cash_received_by). A LotLogic admin on a
  // dashboard session goes against the company's agent with their email when there is one (owner 2026-12-18), and
  // otherwise by name in cash_received_by_admin (owner 2026-12-30: anyone we give a login to can close a boot out).
  const takerId = me.member_id ?? await adminAgentId(db, me, dep.partner_id);
  const adminTaker = takerId ? null : me.lotlogic ? `${me.name || me.email} <${me.email}>` : null;
  if (!takerId && !adminTaker) throw new HttpError(403, "agent_only", "Sign in as an agent of the company to take cash.");
  openCheck(dep);
  if (dep.status === "release_authorized") {
    throw new HttpError(409, "already_released", `The boot on ${dep.plate_text} is already released (${dep.release_reason}). Don't take cash for it.`);
  }
  if (dep.paid_at) throw new HttpError(409, "already_paid", "The motorist already paid by card. Don't take cash for it.");
  const c = cashBody(body, dep.fee_cents);
  if (!await checkUpload(db, `${dep.partner_id}/${dep.id}`, c.signaturePath, "msig")) {
    throw new HttpError(400, "motorist_signature_required", "Have the motorist sign first (or the signature didn't finish uploading).");
  }
  const at = new Date();
  const text = cashReleaseText({ name: c.name, amountCents: c.amountCents, plate: dep.plate_text, bootNumber: dep.boot_number, agent: me.name, at });
  const { data: partner } = await db.from("enforcement_partners").select("revenue_share").eq("id", dep.partner_id).maybeSingle();
  // numeric arrives as a string; null means the default, as in boot_mark_paid's COALESCE(revenue_share, 0.25).
  const rate = partner?.revenue_share == null ? 0.25 : Number(partner.revenue_share);
  const lotlogicShare = Math.round(c.amountCents * rate);
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  const { data: done, error } = await db.from("boot_deployments").update({
    status: "release_authorized", release_reason: "cash", released_at: at.toISOString(), released_by: takerId,
    paid_at: at.toISOString(), paid_amount_cents: c.amountCents,
    lotlogic_share_cents: lotlogicShare, partner_share_cents: c.amountCents - lotlogicShare,
    cash_received_by: takerId, cash_received_by_admin: adminTaker, cash_lat: lat, cash_lon: lon, cash_accuracy_m: acc,
    motorist_release_name: c.name, motorist_release_signature_path: c.signaturePath, motorist_release_text: text,
    motorist_release_at: at.toISOString(), motorist_release_via: "agent",
  }).eq("id", dep.id).in("status", ["locking", "active"]).is("paid_at", null).select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "changed", "This placement changed while you were on it (it may have just been paid). Reload before taking cash.");
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "paid_cash", actor_member_id: takerId,
    lat, lon, gps_accuracy_m: acc,
    details: {
      amount_cents: c.amountCents, fee_cents: dep.fee_cents, motorist_name: c.name, signature_path: c.signaturePath,
      release_text: text, name: me.name, role: me.role, ...by(me),
    },
  });
  return { ok: true, release_text: text, message: "Cash recorded and released. Take the boot off with its key, then mark it removed." };
}

// ---------------------------------------------------------------- the agent charged the card on Square at the car
// The agent's portal opens LotLogic's Square Point of Sale app with the amount (Tap to Pay). The motorist signs the
// release on the agent's phone first; Square sends the phone back with its transaction id (the order id), or the agent
// picks the payment from card-recent. What is recorded is what Square says was paid, at LotLogic's location, never a
// number from the phone, and one Square payment pays for one boot.
function squareApi() {
  const token = Deno.env.get("SQUARE_ACCESS_TOKEN");
  const location = Deno.env.get("SQUARE_LOCATION_ID") ?? "";
  if (!token || !location) throw new HttpError(503, "square_not_configured", "Square isn't connected. Call dispatch.");
  const base = (Deno.env.get("SQUARE_ENV") ?? "sandbox") === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
  const get = async (path: string): Promise<Record<string, unknown> | null> => {
    let r: Response;
    try {
      r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}`, "Square-Version": "2025-01-23" } });
    } catch {
      throw new HttpError(502, "square_unreachable", "Couldn't reach Square. Check your signal and try again.");
    }
    if (r.status === 404) return null;
    const j = await r.json().catch(() => null) as Record<string, unknown> | null;
    if (!r.ok) throw new HttpError(502, `square_${r.status}`, "Square didn't answer. Try again in a moment.");
    return j;
  };
  const del = async (path: string) => {
    const r = await fetch(`${base}${path}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}`, "Square-Version": "2025-01-23" } });
    if (!r.ok && r.status !== 404) throw new Error(`square_${r.status}`);
  };
  return { location, get, del };
}

/** Which placement already claims each of these Square payments. */
async function claimedPaymentIds(db: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const { data, error } = await db.from("boot_deployments").select("id, square_payment_id").in("square_payment_id", ids);
  if (error) throw error;
  for (const d of data ?? []) if (d.square_payment_id) out.set(d.square_payment_id as string, d.id as string);
  return out;
}

async function cardRecent(db: SupabaseClient, me: Me) {
  if (!me.lotlogic && !me.member_id) throw new HttpError(403, "not_allowed");
  const since = new Date(Date.now() - 3 * 3600_000).toISOString();
  const sq = await listSquarePayments(since);
  if (!sq.ok) throw new HttpError(502, sq.error ?? "square_error", "Couldn't read Square's payments. Try again in a moment.");
  const claimed = await claimedPaymentIds(db, sq.payments.map((p) => p.id));
  const location = Deno.env.get("SQUARE_LOCATION_ID") ?? "";
  return { ok: true, payments: unclaimedCardPayments(sq.payments, new Set(claimed.keys()), location) };
}

async function card(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const dep = await myPlacement(db, me, body.deployment_id);
  const takerId = me.member_id ?? await adminAgentId(db, me, dep.partner_id);
  openCheck(dep);
  if (dep.status === "release_authorized") {
    throw new HttpError(409, "already_released", `The boot on ${dep.plate_text} is already released (${dep.release_reason}).`);
  }
  if (dep.paid_at) throw new HttpError(409, "already_paid", "This boot is already paid. Check Square before charging again.");
  const c = cardBody(body);
  if (!await checkUpload(db, `${dep.partner_id}/${dep.id}`, c.signaturePath, "msig")) {
    throw new HttpError(400, "motorist_signature_required", "Have the motorist sign first (or the signature didn't finish uploading).");
  }
  const sq = squareApi();
  let paymentId = c.paymentId;
  let orderId: string | null = null;
  if (!paymentId && c.transactionId) {
    const o = await sq.get(`/v2/orders/${encodeURIComponent(c.transactionId)}`);
    orderId = o?.order ? c.transactionId : null;
    paymentId = o?.order ? paymentIdFromOrder(o.order) : null;
  }
  const got = paymentId ? await sq.get(`/v2/payments/${encodeURIComponent(paymentId)}`) : null;
  const p = (got?.payment as SquarePayment | undefined) ?? null;
  const claimedBy = p ? (await claimedPaymentIds(db, [p.id])).get(p.id) ?? null : null;
  const { amountCents } = checkCardPayment(p, { location: sq.location, claimedBy, deploymentId: dep.id });
  const pay = p as SquarePayment;
  const at = new Date();
  const text = agentCardReleaseText({ name: c.name, amountCents, plate: dep.plate_text, bootNumber: dep.boot_number, agent: me.name, at });
  const { data: partner } = await db.from("enforcement_partners").select("revenue_share").eq("id", dep.partner_id).maybeSingle();
  // numeric arrives as a string; null means the default, as in boot_mark_paid's COALESCE(revenue_share, 0.25).
  const rate = partner?.revenue_share == null ? 0.25 : Number(partner.revenue_share);
  const lotlogicShare = Math.round(amountCents * rate);
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  const { data: done, error } = await db.from("boot_deployments").update({
    status: "release_authorized", release_reason: "paid", released_at: at.toISOString(), released_by: takerId,
    paid_at: at.toISOString(), paid_amount_cents: amountCents, square_payment_id: pay.id,
    square_order_id: pay.order_id ?? orderId ?? dep.square_order_id ?? null,
    lotlogic_share_cents: lotlogicShare, partner_share_cents: amountCents - lotlogicShare,
    motorist_release_name: c.name, motorist_release_signature_path: c.signaturePath, motorist_release_text: text,
    motorist_release_at: at.toISOString(), motorist_release_via: "agent",
  }).eq("id", dep.id).in("status", ["locking", "active"]).is("paid_at", null).select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "changed", "This placement changed while you were on it (it may have just been paid). Reload.");
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "paid_card_agent", actor_member_id: takerId,
    lat, lon, gps_accuracy_m: acc,
    details: {
      amount_cents: amountCents, fee_cents: dep.fee_cents, square_payment_id: pay.id, square_order_id: pay.order_id ?? null,
      card: pay.card_details?.card ?? null, motorist_name: c.name, signature_path: c.signaturePath, release_text: text,
      name: me.name, role: me.role, ...by(me),
    },
  });
  const last4 = pay.card_details?.card?.last_4;
  return {
    ok: true, amount_cents: amountCents, release_text: text,
    message: `Card payment of $${(amountCents / 100).toFixed(2)}${last4 ? ` (card ending ${last4})` : ""} recorded and released. Take the boot off with its key, then mark it removed.`,
  };
}

// ---------------------------------------------------------------- the amount the pay QR charges
// The agent shows the motorist a QR of the pay page for this one boot (boot-release ?d=<id>); the motorist pays there on
// their own phone. Before that, the agent may change what it charges (any amount, owner 2026-12-24). The pay page and
// boot-pay read the placement's fee_cents, so this sets it; a checkout link made at the old amount is dropped (and
// deactivated in Square) so the next checkout is made at the new one.
async function setFee(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const dep = await myPlacement(db, me, body.deployment_id);
  openCheck(dep);
  if (dep.status === "release_authorized" || dep.paid_at) throw new HttpError(409, "already_paid", "This boot is already paid or released.");
  const amount = feeAmount(body);
  if (amount === dep.fee_cents) return { ok: true, fee_cents: amount, message: "Amount unchanged." };
  const { data: done, error } = await db.from("boot_deployments").update({
    fee_cents: amount, square_checkout_url: null, square_payment_link_id: null, square_order_id: null,
  }).eq("id", dep.id).in("status", ["locking", "active"]).is("paid_at", null).select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "changed", "This placement changed while you were on it (it may have just been paid). Reload.");
  // The old link would still charge the old amount: switch it off in Square (best effort; the payments log flags a stray).
  if (dep.square_payment_link_id) {
    try {
      const sq = squareApi();
      await sq.del(`/v2/online-checkout/payment-links/${encodeURIComponent(dep.square_payment_link_id)}`);
    } catch (e) { console.warn("boot fee: old payment link not deleted", dep.id, e); }
  }
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "fee_changed", actor_member_id: me.member_id,
    details: { from_cents: dep.fee_cents, to_cents: amount, dropped_link: dep.square_payment_link_id ?? null, name: me.name, role: me.role, ...by(me) },
  });
  return { ok: true, fee_cents: amount, message: `The pay QR now charges $${(amount / 100).toFixed(2)}.` };
}

/** A LotLogic admin's own agent row in the placement's company: same email, not removed. Null for anyone else. */
async function adminAgentId(db: SupabaseClient, me: Me, partnerId: string): Promise<string | null> {
  if (!me.lotlogic || !me.email) return null;
  const { data, error } = await db.from("partner_members").select("id, email").eq("partner_id", partnerId).is("removed_at", null);
  if (error) throw error;
  const email = me.email.trim().toLowerCase();
  return (data ?? []).find((m) => (m.email ?? "").trim().toLowerCase() === email)?.id ?? null;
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
  const dep = await myPlacement(db, me, body.deployment_id);
  const reason = typeof body.reason === "string" && EMERGENCY_REASONS[body.reason] ? body.reason : null;
  const explanation = str(body.explanation, 2000);
  if (!reason) throw new HttpError(400, "reason_required", "Pick a reason.");
  if (!explanation || explanation.length < EMERGENCY_MIN_CHARS) {
    throw new HttpError(400, "explanation_required", `Explain what happened, who asked and why it couldn't wait (at least ${EMERGENCY_MIN_CHARS} characters).`);
  }
  openCheck(dep);
  const photo = str(body.photo_path, 300);
  if (photo && !await checkUpload(db, `${dep.partner_id}/${dep.id}`, photo, "emergency")) {
    throw new HttpError(400, "photo_missing", "The photo didn't finish uploading. Take it again or leave it out.");
  }
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  const now = new Date().toISOString();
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
    boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "emergency_release",
    actor_member_id: me.member_id, lat, lon, gps_accuracy_m: acc, photo_url: photo,
    details: {
      reason, reason_label: EMERGENCY_REASONS[reason], explanation, role: me.role, name: me.name,
      plate: dep.plate_text ?? null, paid: !!dep.paid_at,
      ip: (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null,
      user_agent: (req.headers.get("user-agent") ?? "").slice(0, 300), ...by(me),
    },
  });
  console.warn("boot emergency release", dep.id, me.member_id, reason);
  return { ok: true, message: "Emergency release recorded. Open the boot with its key, then mark it removed." };
}

// ---------------------------------------------------------------- take a boot off a car
async function removed(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const dep = await myPlacement(db, me, body.deployment_id);
  removeCheck(dep);
  const { data: towEv } = await db.from("boot_events").select("details").eq("deployment_id", dep.id).eq("action", "tow_dispatched").limit(1);
  const r = removalBody(body, Date.now(), !!towEv?.length);
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  const now = new Date().toISOString();
  const { data: done, error } = await db.from("boot_deployments")
    .update({ status: "unlocked", unlocked_at: now, unlock_transport: "manual", notes: [dep.notes, removalLine(r)].filter(Boolean).join("\n") })
    .eq("id", dep.id).eq("status", "release_authorized").select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "changed", "This placement changed while you were on it. Reload and try again.");
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "removed", actor_member_id: me.member_id,
    lat, lon, gps_accuracy_m: acc,
    details: { name: me.name, ...by(me), removed_at: r.removedAt, collected_cents: r.collectedCents, tow_dispatched: r.towDispatched, towed: r.towed, note: r.note || null },
  });
  if (r.towed === false) return { ok: true, message: `Marked removed. ${await cancelTow(db, me, dep)}` };
  return { ok: true, message: "Marked removed." };
}

// ---------------------------------------------------------------- Boot off (owner, 2027-01-02)
// One step on a boot still on the car and unpaid: how the motorist paid (card on LotLogic's Square app, or cash), how
// much, and the removal note. Released and taken off together; the motorist signs nothing. A card has no Square id
// here (paid_reported 'card'): the payments log lists it as reported by the agent. Shares are split as cash() splits.
async function bootOff(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const dep = await myPlacement(db, me, body.deployment_id);
  openCheck(dep);
  if (dep.status === "release_authorized" || dep.paid_at) {
    throw new HttpError(409, "already_paid", `The boot on ${dep.plate_text} is already paid or released. Use Mark removed.`);
  }
  const { data: towEv } = await db.from("boot_events").select("details").eq("deployment_id", dep.id).eq("action", "tow_dispatched").limit(1);
  const b = bootOffBody(body, Date.now(), !!towEv?.length);
  const takerId = me.member_id ?? await adminAgentId(db, me, dep.partner_id);
  const adminTaker = takerId ? null : me.lotlogic ? `${me.name || me.email} <${me.email}>` : null;
  if (!takerId && !adminTaker) throw new HttpError(403, "agent_only", "Sign in as an agent of the company to take a boot off.");
  const { data: partner } = await db.from("enforcement_partners").select("revenue_share").eq("id", dep.partner_id).maybeSingle();
  const rate = partner?.revenue_share == null ? 0.25 : Number(partner.revenue_share);
  const lotlogicShare = Math.round(b.collectedCents * rate);
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  const now = new Date().toISOString();
  const cash = b.method === "cash";
  const { data: done, error } = await db.from("boot_deployments").update({
    status: "unlocked", release_reason: cash ? "cash" : "paid", released_at: now, released_by: takerId,
    paid_at: now, paid_amount_cents: b.collectedCents, paid_reported: b.method,
    lotlogic_share_cents: lotlogicShare, partner_share_cents: b.collectedCents - lotlogicShare,
    ...(cash ? { cash_received_by: takerId, cash_received_by_admin: adminTaker, cash_lat: lat, cash_lon: lon, cash_accuracy_m: acc } : {}),
    unlocked_at: now, unlock_transport: "manual", notes: [dep.notes, bootOffLine(b)].filter(Boolean).join("\n"),
  }).eq("id", dep.id).in("status", ["locking", "active"]).is("paid_at", null).select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "changed", "This placement changed while you were on it (it may have just been paid). Reload.");
  const who = { name: me.name, role: me.role, ...by(me) };
  await db.from("boot_events").insert([
    { boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: cash ? "paid_cash" : "paid_card_reported",
      actor_member_id: takerId, lat, lon, gps_accuracy_m: acc,
      details: { amount_cents: b.collectedCents, fee_cents: dep.fee_cents, method: b.method, reported: true, ...who } },
    { boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "removed", actor_member_id: me.member_id,
      lat, lon, gps_accuracy_m: acc,
      details: { ...who, removed_at: b.removedAt, collected_cents: b.collectedCents, tow_dispatched: b.towDispatched, towed: b.towed, note: b.note || null } },
  ]);
  const paid = `$${(b.collectedCents / 100).toFixed(2)} ${b.method}`;
  if (b.towed === false) return { ok: true, message: `Boot off. ${paid} recorded. ${await cancelTow(db, me, dep)}` };
  return { ok: true, message: `Boot off. ${paid} recorded.` };
}

/** The boot came off a car marked for tow that was not towed: text the tow company to cancel. Never blocks the removal;
 * a failure tells the agent to call. */
// deno-lint-ignore no-explicit-any
async function cancelTow(db: SupabaseClient, me: Me, dep: Record<string, any>): Promise<string> {
  const prop = dep.property_id
    ? (await db.from("properties").select("name, address, tow_company_id").eq("id", dep.property_id).maybeSingle()).data
    : null;
  const co = prop?.tow_company_id
    ? (await db.from("enforcement_partners").select("company_name, phone").eq("id", prop.tow_company_id).maybeSingle()).data
    : null;
  const who = co?.company_name ?? "the tow company";
  const sid = Deno.env.get("TWILIO_ACCOUNT_SID"), token = Deno.env.get("TWILIO_AUTH_TOKEN"), from = Deno.env.get("TWILIO_FROM_NUMBER");
  let messageSid: string | null = null;
  if (!towTexts()) {
    await db.from("boot_events").insert({
      boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "tow_cancel_failed",
      actor_member_id: me.member_id, details: { name: me.name, ...by(me), tow_company: co?.company_name ?? null, via: "call" },
    });
    return `Call ${who}${co?.phone ? ` at ${usPhone(co.phone)}` : ""} now to cancel the tow.`;
  }
  if (co?.phone && sid && token && from) {
    try {
      messageSid = await sendSms({ sid, token, from, to: co.phone, body: towCancelText({
        plate: dep.plate_text, state: dep.plate_state, vehicle: vehicleOf(dep), property: prop?.name, address: prop?.address, bootNumber: dep.boot_number,
      }) });
    } catch (e) { console.error("tow cancel sms", e); }
  }
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: messageSid ? "tow_cancelled" : "tow_cancel_failed",
    actor_member_id: me.member_id, details: { name: me.name, ...by(me), tow_company: co?.company_name ?? null, message_sid: messageSid },
  });
  return messageSid
    ? `Tow cancellation texted to ${who}.`
    : `The tow cancellation to ${who} didn't send. Call them${co?.phone ? ` at ${co.phone}` : ""} to cancel the tow.`;
}

// ---------------------------------------------------------------- dispatch tow (owner, 2026-12-24)
// Any agent, on a boot that is on the car and unpaid, once. Texts the property's tow company from the Twilio number.
async function dispatchTow(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const dep = await myPlacement(db, me, body.deployment_id);
  openCheck(dep);
  if (dep.status === "release_authorized" || dep.paid_at) throw new HttpError(409, "already_released", "This boot is already paid or released.");
  const { data: prior } = await db.from("boot_events").select("id").eq("deployment_id", dep.id).eq("action", "tow_dispatched").limit(1);
  if (prior?.length) throw new HttpError(409, "already_dispatched", "A tow was already dispatched for this boot.");
  const prop = dep.property_id
    ? (await db.from("properties").select("name, address, tow_company_id").eq("id", dep.property_id).maybeSingle()).data
    : null;
  if (!prop?.tow_company_id) {
    throw new HttpError(409, "no_tow_company", `No tow company is set for ${prop?.name ?? "this property"}. Call dispatch.`);
  }
  const { data: co } = await db.from("enforcement_partners").select("company_name, phone").eq("id", prop.tow_company_id).maybeSingle();
  if (!co?.phone) throw new HttpError(409, "no_tow_phone", `${co?.company_name ?? "The tow company"} has no phone number on file. Call them.`);
  if (!towTexts()) {
    if (body.called !== true) {
      throw new HttpError(409, "call_instead", `Texts to the tow company aren't working. Call ${co.company_name} at ${usPhone(co.phone)}, then tap I called them.`);
    }
    await db.from("boot_events").insert({
      boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "tow_dispatched", actor_member_id: me.member_id,
      lat: num(body.lat), lon: num(body.lon), gps_accuracy_m: num(body.accuracy_m),
      details: { name: me.name, ...by(me), tow_company: co.company_name, via: "call", eta_token: newEtaToken() },
    });
    const at = new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
    await db.from("boot_deployments").update({ notes: [dep.notes, `Tow called in ${at} to ${co.company_name} by ${me.name}`].filter(Boolean).join("\n") })
      .eq("id", dep.id);
    return { ok: true, message: `Logged: you called ${co.company_name} for the tow.` };
  }
  const sid = Deno.env.get("TWILIO_ACCOUNT_SID"), token = Deno.env.get("TWILIO_AUTH_TOKEN"), from = Deno.env.get("TWILIO_FROM_NUMBER");
  if (!sid || !token || !from) throw new HttpError(500, "sms_off", `Texting is not set up. Call ${co.company_name} at ${co.phone}.`);
  const point = placementPoint(dep);
  const text = towText({
    plate: dep.plate_text, state: dep.plate_state, vehicle: vehicleOf(dep), property: prop.name, address: prop.address,
    bootNumber: dep.boot_number, placedAt: dep.lock_confirmed_at ?? dep.applied_at ?? dep.created_at,
    agent: dep.driver_signed_name ?? me.name, lat: point?.lat ?? null, lon: point?.lon ?? null, ref: towRef(dep.id),
  });
  const photo = dep.lock_photo_url
    ? (await db.storage.from(PHOTO_BUCKET).createSignedUrl(String(dep.lock_photo_url).slice(PHOTO_BUCKET.length + 1), 7 * 24 * 3600)).data?.signedUrl ?? null
    : null;
  let messageSid: string;
  try {
    messageSid = await sendSms({ sid, token, from, to: co.phone, body: text, mediaUrl: photo });
  } catch (e) {
    console.error("tow sms", e);
    throw new HttpError(502, "sms_failed", `The text to ${co.company_name} didn't send. Call them at ${co.phone}.`);
  }
  const lat = num(body.lat), lon = num(body.lon), acc = num(body.accuracy_m);
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "server", transport: "web", action: "tow_dispatched", actor_member_id: me.member_id,
    lat, lon, gps_accuracy_m: acc,
    // eta_token: the key in the location link the backend texts back once the tow company replies YES.
    details: { name: me.name, ...by(me), tow_company: co.company_name, message_sid: messageSid, eta_token: newEtaToken() },
  });
  const at = new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  await db.from("boot_deployments").update({ notes: [dep.notes, `Tow dispatched ${at} to ${co.company_name} by ${me.name}`].filter(Boolean).join("\n") })
    .eq("id", dep.id);
  return { ok: true, message: `Tow request texted to ${co.company_name}.` };
}

// ---------------------------------------------------------------- the tow truck's ETA (public, by token)
// GET  /tow-eta?t=<token>              -> {plate, property, address, eta} for the page at lotlogicparking.com/eta
// POST /tow-eta {t, lat, lon, accuracy_m?} -> the tow truck shared its location: an ETA estimate, kept as a "tow_eta"
//                                        event the agent's screen shows. The token is the dispatch's eta_token; it
//                                        works for 12 h and only while the boot is on the car.
async function towEta(db: SupabaseClient, req: Request, url: URL) {
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  const t = String((req.method === "POST" ? body.t : url.searchParams.get("t")) ?? "");
  const gone = new HttpError(404, "link_expired", "This link has expired. Call LotLogic for the location.");
  if (!/^[0-9a-f]{32}$/.test(t)) throw gone;
  const { data: ev } = await db.from("boot_events").select("deployment_id, boot_id, server_ts, details")
    .eq("action", "tow_dispatched").eq("details->>eta_token", t).limit(1).maybeSingle();
  if (!ev || Date.now() - Date.parse(ev.server_ts) > ETA_TOKEN_TTL_MS) throw gone;
  const { data: dep } = await db.from("boot_deployments").select("*").eq("id", ev.deployment_id).maybeSingle();
  if (!dep || !OPEN.includes(dep.status)) throw new HttpError(409, "boot_off", "That boot is already off. Do not tow.");
  const prop = dep.property_id ? (await db.from("properties").select("name, address, lat, lng").eq("id", dep.property_id).maybeSingle()).data : null;
  const point = placementPoint(dep) ?? (prop?.lat != null && prop?.lng != null ? { lat: Number(prop.lat), lon: Number(prop.lng) } : null);
  const facts = { ok: true, plate: dep.plate_text, property: prop?.name ?? null, address: prop?.address ?? null };
  if (req.method !== "POST") return facts;
  if (!validLatLon(body.lat, body.lon)) throw new HttpError(400, "location_required", "We couldn't read your location. Try again.");
  if (!point) throw new HttpError(409, "no_boot_location", "We don't have the boot's location. Call LotLogic.");
  const minutes = etaMinutes({ lat: body.lat, lon: body.lon }, point);
  const arrive_at = new Date(Date.now() + minutes * 60_000).toISOString();
  await db.from("boot_events").insert({
    boot_id: ev.boot_id, deployment_id: ev.deployment_id, source: "web", transport: "web", action: "tow_eta",
    lat: body.lat, lon: body.lon, gps_accuracy_m: num(body.accuracy_m),
    details: { tow_company: ev.details?.tow_company ?? null, eta_minutes: minutes, arrive_at },
  });
  return { ...facts, eta_minutes: minutes, arrive_at };
}

// ---------------------------------------------------------------- the tow company's side (owner, 2026-12-24)
// "we want marcus to get a link to respond to the open tow requests for the property for his account". A tow
// company's member signs in to the dashboard; its Boot tows tab reads these. Scope: properties whose tow_company_id is
// the member's company (a LotLogic admin sees every company's).
const CANCEL_SHOW_MS = 6 * 3600 * 1000;

async function towRequests(db: SupabaseClient, me: Me) {
  let pq = db.from("properties").select("id, name, address, tow_company_id").not("tow_company_id", "is", null);
  if (!me.lotlogic) pq = pq.eq("tow_company_id", me.partner_id);
  const { data: props, error } = await pq;
  if (error) throw error;
  const byProp = new Map((props ?? []).map((p) => [p.id, p]));
  if (!byProp.size) return { ok: true, requests: [] };
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: deps } = await db.from("boot_deployments").select("*").in("property_id", [...byProp.keys()])
    .or(`status.in.(${OPEN.join(",")}),unlocked_at.gte.${since}`).order("applied_at", { ascending: false }).limit(100);
  const ids = (deps ?? []).map((d) => d.id);
  if (!ids.length) return { ok: true, requests: [] };
  const { data: evs } = await db.from("boot_events").select("deployment_id, action, server_ts, details").in("deployment_id", ids)
    .in("action", ["tow_dispatched", "tow_confirmed", "tow_eta", "tow_cancelled", "tow_cancel_failed"]).order("server_ts", { ascending: false });
  const ev = (id: string, action: string) => (evs ?? []).filter((e) => e.deployment_id === id && e.action === action);
  const requests = [];
  for (const d of deps ?? []) {
    const dispatched = ev(d.id, "tow_dispatched");
    if (!dispatched.length) continue;
    const open = OPEN.includes(d.status);
    const cancel = [...ev(d.id, "tow_cancelled"), ...ev(d.id, "tow_cancel_failed")][0];
    if (!open && !(cancel && Date.now() - Date.parse(cancel.server_ts) < CANCEL_SHOW_MS)) continue;
    const p = byProp.get(d.property_id)!;
    const point = placementPoint(d);
    requests.push({
      id: d.id, plate: d.plate_text, plate_state: d.plate_state, vehicle: vehicleOf(d), boot_number: d.boot_number ?? null,
      property: p.name, address: p.address, booted_at: d.lock_confirmed_at ?? d.applied_at ?? d.created_at,
      map_url: point ? `https://www.google.com/maps/search/?api=1&query=${point.lat},${point.lon}` : null,
      state: open ? "open" : "cancelled",
      tow: towState(dispatched, ev(d.id, "tow_confirmed"), ev(d.id, "tow_eta")),
      // the key the ETA page uses; only while the boot is on (boot-portal /tow-eta refuses once it is off)
      eta_token: open ? (dispatched[0].details?.eta_token ?? null) : null,
    });
  }
  return { ok: true, requests };
}

async function confirmTow(db: SupabaseClient, me: Me, body: Record<string, unknown>) {
  const id = String(body.deployment_id ?? "");
  const { data: dep } = await db.from("boot_deployments").select("id, boot_id, plate_text, status, property_id").eq("id", id).maybeSingle();
  const prop = dep?.property_id ? (await db.from("properties").select("tow_company_id").eq("id", dep.property_id).maybeSingle()).data : null;
  if (!dep || !prop?.tow_company_id || (!me.lotlogic && prop.tow_company_id !== me.partner_id)) {
    throw new HttpError(404, "unknown_request", "That tow request isn't yours.");
  }
  const { data: dispatched } = await db.from("boot_events").select("id").eq("deployment_id", id).eq("action", "tow_dispatched").limit(1);
  if (!dispatched?.length) throw new HttpError(404, "unknown_request", "That tow request isn't yours.");
  if (!OPEN.includes(dep.status)) throw new HttpError(409, "boot_off", `That boot (${dep.plate_text}) is already off. Do not tow.`);
  const { data: prior } = await db.from("boot_events").select("id").eq("deployment_id", id).eq("action", "tow_confirmed").limit(1);
  if (prior?.length) return { ok: true, message: `Already confirmed: ${dep.plate_text}.` };
  const { data: co } = await db.from("enforcement_partners").select("company_name").eq("id", prop.tow_company_id).maybeSingle();
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: id, source: "web", transport: "web", action: "tow_confirmed", actor_member_id: me.member_id,
    details: { via: "portal", name: me.name, ...by(me), tow_company: co?.company_name ?? null },
  });
  return { ok: true, message: `Tow confirmed: ${dep.plate_text}. Now send your location for the ETA.` };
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
  const [deps, props, partners, refunds, square, members] = await Promise.all([
    db.from("boot_deployments").select("*").gte("created_at", new Date(Date.parse(since) - 30 * 86400_000).toISOString())
      .order("created_at", { ascending: false }).limit(2000),
    propertyPoints(db),
    db.from("enforcement_partners").select("id, company_name"),
    db.from("boot_refunds").select("deployment_id, square_refund_id, amount_cents, status, reason, created_at"),
    listSquarePayments(since),
    db.from("partner_members").select("id, name"),
  ]);
  if (deps.error) throw deps.error;
  const memberBy = new Map((members.data ?? []).map((m) => [m.id, m.name]));
  const partnerBy = new Map((partners.data ?? []).map((p) => [p.id, p.company_name]));
  const propBy = new Map(props.map((p) => [p.id, p.name]));
  const refundsBy = new Map<string, unknown[]>();
  for (const r of refunds.data ?? []) refundsBy.set(r.deployment_id, [...(refundsBy.get(r.deployment_id) ?? []), r]);

  const placement = (d: Record<string, unknown>) => {
    const point = placementPoint(d);
    const geo = point ? matchProperty(point.lat, point.lon, props) : null;
    const declared = typeof d.property_id === "string" ? propBy.get(d.property_id) ?? null : null;
    return {
      id: d.id, status: d.status, boot: d.boot_number ?? null, company: partnerBy.get(d.partner_id as string) ?? null,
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
      cash_received_by: typeof d.cash_received_by === "string" ? memberBy.get(d.cash_received_by) ?? null
        : typeof d.cash_received_by_admin === "string" ? adminName(d.cash_received_by_admin) : null,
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
    const reportedCard = !isCash && d.paid_reported === "card";
    rows.push({ kind: "boot", square: null, placement: placement(d), cash: isCash, reported_card: reportedCard, not_in_square: !isCash && !reportedCard && square.ok });
  }
  return { ok: true, days, since, square_ok: square.ok, square_error: square.error ?? null, rows };
}
