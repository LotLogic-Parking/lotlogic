// boot-pay: the motorist side, behind the QR pay page (boot-release/index.html). Public (verify_jwt = false).
// LotLogic fields keyed boots only: once paid, an agent comes and takes the boot off (docs/keyed-boots.md). Boots are
// not registered: every boot carries the same QR to the pay page, and the motorist finds their car by its plate.
//   GET  /boot-pay?plate=ABC1234                  the placement on that plate: the one on the car now, else one taken off
//                                                 in the last 6 h. -> what the pay page shows, with `id`
//   GET  /boot-pay?d=<placement id>               the same, by id: the page polls with it and Square sends the payer back
//                                                 with it
//   POST /boot-pay  {d, action:"sign", name, signature}   the motorist signs the release of liability (_shared/
//                                                 release.ts cardReleaseText): signature = a PNG data URL from the pad
//   POST /boot-pay  {d, action:"checkout", phone?, email?}   -> {checkout_url} (Square payment link). Refused until
//                                                 the release is signed on this page.
//   POST /boot-pay/square-webhook                 Square payment.* and refund.* webhooks (signature checked)
//   POST /boot-pay  {d, action:"dev_pay"}         test-only fake payment; refused on production
// Paying moves the placement to release_authorized; the page then says an agent is on the way. A motorist who paid the
// agent in cash sees it released (release_reason "cash"); checkout is refused once it is released.
// Processing: the webhook is the main path. If a webhook is late or lost, the page's status poll asks Square for the
// order directly (at most every 15 s per placement), so a paid motorist is never stuck waiting on a webhook.
// Refunds are issued in the Square dashboard; the refund.* webhooks record them.
//
// Edge secrets:
//   SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID, SQUARE_ENV (production|sandbox, default sandbox)
//   SQUARE_WEBHOOK_SIGNATURE_KEY
//   SQUARE_WEBHOOK_URL  the exact notification URL registered in Square (default: <SUPABASE_URL>/functions/v1/boot-pay/square-webhook)
//   BOOT_PAY_PAGE_URL   where Square sends the payer back: https://boot-release.vercel.app
import { admin, b64ToBytes, CORS, hmac, HttpError, json, PHOTO_BUCKET } from "../_shared/boot.ts";
import { cardReleaseText, cleanName } from "../_shared/release.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";

const PROD_REF = "nzdkoouoaedbbccraoti";
const SQUARE_VERSION = "2025-01-23";
const isProd = () => (Deno.env.get("SUPABASE_URL") ?? "").includes(PROD_REF);
const MAX_SIGNATURE_BYTES = 300_000;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const db = admin();
  const url = new URL(req.url);
  try {
    if (url.pathname.endsWith("/square-webhook")) return await squareWebhook(db, req);
    if (req.method === "GET") return json(await view(db, await findPlacement(db, { d: url.searchParams.get("d"), plate: url.searchParams.get("plate") })));
    if (req.method !== "POST") throw new HttpError(405, "method_not_allowed");
    const body = await req.json().catch(() => ({}));
    if (body.action === "sign") return json(await sign(db, body, req));
    if (body.action === "checkout") return json(await checkout(db, body));
    if (body.action === "dev_pay") return json(await devPay(db, body));
    throw new HttpError(400, "bad_action");
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code, message: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: "internal" }, 500);
  }
});

const OPEN = ["locking", "active", "release_authorized"];
const RECENT_MS = 6 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cleanPlate = (v: unknown) => (typeof v === "string" ? v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) : "");
const NOT_FOUND = "No boot is on a car with that plate. Check the plate, or call the number on the boot.";

/** By id (?d= / body.d), or by plate (?plate=): the placement on the car now, else one taken off in the last 6 h. */
// deno-lint-ignore no-explicit-any
async function findPlacement(db: SupabaseClient, q: { d?: unknown; plate?: unknown }): Promise<Record<string, any>> {
  const id = q.d;
  if (typeof id === "string" && id) {
    if (!UUID.test(id)) throw new HttpError(404, "not_found", NOT_FOUND);
    const { data } = await db.from("boot_deployments").select("*").eq("id", id).maybeSingle();
    if (!data || data.status === "cancelled") throw new HttpError(404, "not_found", NOT_FOUND);
    return data;
  }
  const plate = cleanPlate(q.plate);
  if (plate.length < 2) throw new HttpError(404, "not_found", NOT_FOUND);
  const { data: open } = await db.from("boot_deployments").select("*").eq("plate_text", plate).in("status", OPEN).limit(1).maybeSingle();
  if (open) return open;
  const { data: recent } = await db.from("boot_deployments").select("*").eq("plate_text", plate).eq("status", "unlocked")
    .gte("unlocked_at", new Date(Date.now() - RECENT_MS).toISOString()).order("unlocked_at", { ascending: false }).limit(1).maybeSingle();
  if (recent) return recent;
  throw new HttpError(404, "not_found", NOT_FOUND);
}

function maskPlate(p: string) {
  return p.length <= 3 ? p : p.slice(0, 2) + "•".repeat(p.length - 4) + p.slice(-2);
}

const onCarUnpaid = (dep: Record<string, any> | null) => !!dep && ["locking", "active"].includes(dep.status) && !dep.paid_at;
/** The release signed on this page for this placement (a cash release is signed on the agent's phone instead). */
const signedHere = (dep: Record<string, any>) => dep.motorist_release_via === "pay_page" && !!dep.motorist_release_signature_path;
const releaseFor = (dep: Record<string, any>, name: string) =>
  cardReleaseText({ name, feeCents: dep.fee_cents, plate: maskPlate(dep.plate_text), bootNumber: dep.boot_number });

async function view(db: SupabaseClient, found: Record<string, any>) {
  let dep = found;
  if (dep.square_order_id && onCarUnpaid(dep)) dep = (await syncPayment(db, dep)) ?? dep;
  const { data: partner } = await db.from("enforcement_partners").select("company_name, phone").eq("id", dep.partner_id).single();
  let property: { name: string } | null = null;
  if (dep.property_id) {
    property = (await db.from("properties").select("name").eq("id", dep.property_id).maybeSingle()).data;
  }
  return {
    ok: true,
    id: dep.id,
    status: dep.status,                          // active | release_authorized | unlocked
    paid: !!dep.paid_at,
    release_reason: dep.release_reason,          // paid (card) | cash | waived | emergency
    boot_number: dep.boot_number ?? null,
    plate: maskPlate(dep.plate_text),
    vehicle: [dep.vehicle_color, dep.vehicle_make, dep.vehicle_model].filter(Boolean).join(" ") || null,
    property: property?.name ?? null,
    company: partner,                            // {company_name, phone}
    fee_cents: dep.fee_cents,
    currency: dep.currency,
    applied_at: dep.applied_at,
    released_at: dep.released_at,
    unlocked_at: dep.unlocked_at,
    // The release to sign before paying by card. `text` has "{name}" where the motorist's printed name goes.
    release: onCarUnpaid(dep) ? {
      signed: signedHere(dep),
      signed_name: signedHere(dep) ? dep.motorist_release_name : null,
      text: signedHere(dep) ? dep.motorist_release_text : releaseFor(dep, "{name}"),
    } : null,
    message: dep.status === "unlocked" ? REMOVED : dep.status === "release_authorized" ? AGENT_COMING : null,
  };
}

const AGENT_COMING = "A LotLogic agent is on the way to remove the boot. Please stay with your vehicle.";
const REMOVED = "The boot has been removed. You're free to go.";

/** The motorist signs the release on this page: printed name and a drawn signature (PNG), before paying by card. */
async function sign(db: SupabaseClient, body: Record<string, unknown>, req: Request) {
  const dep = await findPlacement(db, body);
  if (!onCarUnpaid(dep)) throw new HttpError(409, "nothing_to_sign", "This boot has nothing left to pay.");
  const name = cleanName(body.name);
  if (!name) throw new HttpError(400, "name_required", "Print your full name.");
  const m = typeof body.signature === "string" ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(body.signature) : null;
  if (!m) throw new HttpError(400, "signature_required", "Sign in the box.");
  const png = b64ToBytes(m[1]);
  if (png.length > MAX_SIGNATURE_BYTES || png.length < 100 || PNG_MAGIC.some((x, i) => png[i] !== x)) {
    throw new HttpError(400, "bad_signature", "That signature didn't come through. Clear it and sign again.");
  }
  const path = `${dep.partner_id}/${dep.id}/msig-pay-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID().slice(0, 8)}.png`;
  const up = await db.storage.from(PHOTO_BUCKET).upload(path, png, { contentType: "image/png", upsert: false });
  if (up.error) throw new HttpError(500, "signature_unavailable", "Couldn't save your signature. Try again.");
  const at = new Date().toISOString();
  const text = releaseFor(dep, name);
  const { data: done, error } = await db.from("boot_deployments").update({
    motorist_release_name: name, motorist_release_signature_path: `${PHOTO_BUCKET}/${path}`, motorist_release_text: text,
    motorist_release_at: at, motorist_release_via: "pay_page",
  }).eq("id", dep.id).in("status", ["locking", "active"]).is("paid_at", null).select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "nothing_to_sign", "This boot has nothing left to pay.");
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "web", transport: "web", action: "release_signed",
    details: {
      via: "pay_page", name, release_text: text, signature_path: `${PHOTO_BUCKET}/${path}`,
      ip: (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null,
      user_agent: (req.headers.get("user-agent") ?? "").slice(0, 300),
    },
  });
  return { ok: true, signed: true, signed_name: name, text };
}

function squareBase() {
  return (Deno.env.get("SQUARE_ENV") ?? "sandbox") === "production"
    ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com";
}

async function square(path: string, init: { method?: string; body?: unknown } = {}) {
  const token = Deno.env.get("SQUARE_ACCESS_TOKEN");
  if (!token) throw new HttpError(503, "payments_not_configured");
  const res = await fetch(`${squareBase()}${path}`, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, "Square-Version": SQUARE_VERSION, "Content-Type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) console.error("square", init.method ?? "GET", path, res.status, JSON.stringify(out.errors ?? out));
  return { ok: res.ok, status: res.status, out };
}

/** Square's processing fee in cents, once Square has computed it (it can arrive on a later payment.updated). */
function processingFee(payment: any): number | null {
  const fees = payment?.processing_fee;
  if (!Array.isArray(fees) || !fees.length) return null;
  return fees.reduce((n: number, f: any) => n + Number(f?.amount_money?.amount ?? 0), 0);
}

async function markPaid(db: SupabaseClient, payment: any) {
  return db.rpc("boot_mark_paid", {
    p_order_id: payment.order_id, p_payment_id: payment.id,
    p_amount_cents: Number(payment.amount_money?.amount ?? 0), p_fee_cents: processingFee(payment),
  });
}

/** Fallback when a webhook is late: ask Square whether this placement's order has been paid. */
async function syncPayment(db: SupabaseClient, dep: Record<string, any>) {
  if (dep.last_payment_check_at && Date.now() - new Date(dep.last_payment_check_at).getTime() < 15_000) return null;
  if (!Deno.env.get("SQUARE_ACCESS_TOKEN") || String(dep.square_order_id).startsWith("dev-")) return null;
  await db.from("boot_deployments").update({ last_payment_check_at: new Date().toISOString() }).eq("id", dep.id);
  const o = await square(`/v2/orders/${encodeURIComponent(dep.square_order_id)}`);
  const tenders: any[] = o.out?.order?.tenders ?? [];
  for (const t of tenders) {
    if (!t.payment_id) continue;
    const p = await square(`/v2/payments/${encodeURIComponent(t.payment_id)}`);
    const payment = p.out?.payment;
    if (payment?.status === "COMPLETED" && payment.order_id === dep.square_order_id) {
      const { data, error } = await markPaid(db, payment);
      if (error) { console.error("boot_mark_paid (sync)", error); return null; }
      console.log("payment found by sync, not webhook", dep.id);
      return data;
    }
  }
  return null;
}

async function checkout(db: SupabaseClient, body: Record<string, unknown>) {
  const dep = await findPlacement(db, body);
  if (!["locking", "active"].includes(dep.status)) throw new HttpError(409, "nothing_to_pay");
  if (dep.paid_at) throw new HttpError(409, "already_paid");
  if (!signedHere(dep)) throw new HttpError(409, "release_required", "Read and sign the release before paying.");
  if (dep.square_checkout_url) return { ok: true, checkout_url: dep.square_checkout_url };

  const location = Deno.env.get("SQUARE_LOCATION_ID");
  if (!Deno.env.get("SQUARE_ACCESS_TOKEN") || !location) throw new HttpError(503, "payments_not_configured");
  const phone = typeof body.phone === "string" ? body.phone.replace(/[^\d+]/g, "").slice(0, 16) : null;
  const email = typeof body.email === "string" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email) ? body.email.slice(0, 120) : null;
  const pageUrl = Deno.env.get("BOOT_PAY_PAGE_URL");

  const res = await square("/v2/online-checkout/payment-links", {
    method: "POST",
    body: {
      idempotency_key: `boot-${dep.id}`,
      quick_pay: {
        name: `Boot release (${maskPlate(dep.plate_text)})`,
        price_money: { amount: dep.fee_cents, currency: dep.currency },
        location_id: location,
      },
      checkout_options: {
        redirect_url: pageUrl ? `${pageUrl}?d=${dep.id}&paid=1` : undefined,
        accepted_payment_methods: { apple_pay: true, google_pay: true },
        allow_tipping: false,
        ask_for_shipping_address: false,
      },
      pre_populated_data: { buyer_phone_number: phone ?? undefined, buyer_email: email ?? undefined },
      payment_note: `boot_deployment:${dep.id}`,
    },
  });
  if (!res.ok || !res.out.payment_link) throw new HttpError(502, "payment_provider_error");
  const link = res.out.payment_link;
  await db.from("boot_deployments").update({
    square_payment_link_id: link.id, square_order_id: link.order_id, square_checkout_url: link.url,
    payer_phone: phone, payer_email: email,
  }).eq("id", dep.id);
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "web", transport: "web", action: "checkout_started",
    details: { square_order_id: link.order_id },
  });
  return { ok: true, checkout_url: link.url };
}

async function squareWebhook(db: SupabaseClient, req: Request) {
  const raw = await req.text();
  const key = Deno.env.get("SQUARE_WEBHOOK_SIGNATURE_KEY");
  const notifUrl = Deno.env.get("SQUARE_WEBHOOK_URL") ?? `${Deno.env.get("SUPABASE_URL")}/functions/v1/boot-pay/square-webhook`;
  if (!key) return json({ ok: false, error: "webhook_not_configured" }, 503);
  const given = req.headers.get("x-square-hmacsha256-signature") ?? "";
  const expect = btoa(String.fromCharCode(...await hmac(new TextEncoder().encode(key), new TextEncoder().encode(notifUrl + raw))));
  if (!timingSafe(given, expect)) return json({ ok: false, error: "bad_signature" }, 401);

  const evt = JSON.parse(raw);
  const type: string = evt?.type ?? "";
  const obj = evt?.data?.object ?? {};

  if (type.startsWith("payment.")) {
    const payment = obj.payment;
    if (!payment?.order_id || payment.status !== "COMPLETED") return json({ ok: true, ignored: payment?.status ?? true });
    const { data: dep } = await db.from("boot_deployments").select("id").eq("square_order_id", payment.order_id).maybeSingle();
    if (!dep) return json({ ok: true, ignored: "not_a_boot_order" });   // e.g. a plaza payment on the same Square account
    const { error } = await markPaid(db, payment);
    if (error) { console.error("boot_mark_paid", error); return json({ ok: false, error: "mark_paid_failed" }, 500); }
    return json({ ok: true });
  }

  if (type.startsWith("refund.")) {
    const r = obj.refund;
    if (!r?.id || !r?.payment_id) return json({ ok: true, ignored: true });
    const { data, error } = await db.rpc("boot_record_refund", {
      p_refund_id: r.id, p_payment_id: r.payment_id, p_amount_cents: Number(r.amount_money?.amount ?? 0),
      p_status: String(r.status ?? "PENDING"), p_reason: r.reason ?? null,
    });
    if (error) { console.error("boot_record_refund", error); return json({ ok: false, error: "refund_failed" }, 500); }
    return json({ ok: true, ignored: data ? undefined : "not_a_boot_payment" });
  }

  return json({ ok: true, ignored: type });
}

function timingSafe(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function devPay(db: SupabaseClient, body: Record<string, unknown>) {
  if (isProd() || Deno.env.get("BOOT_DEV_PAY") !== "1") throw new HttpError(403, "not_available");
  const dep = await findPlacement(db, body);
  if (!["locking", "active"].includes(dep.status)) throw new HttpError(409, "nothing_to_pay");
  const order = `dev-${dep.id}`;
  await db.from("boot_deployments").update({ square_order_id: order }).eq("id", dep.id);
  const { error } = await db.rpc("boot_mark_paid", {
    p_order_id: order, p_payment_id: `dev-pay-${dep.id}`, p_amount_cents: dep.fee_cents, p_fee_cents: null,
  });
  if (error) throw error;
  return { ok: true, dev: true };
}
