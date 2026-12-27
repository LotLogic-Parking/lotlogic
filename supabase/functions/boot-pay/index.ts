// boot-pay: the motorist side, behind the QR pay page (boot-release/index.html). Public (verify_jwt = false).
// LotLogic fields keyed boots only: once paid, an agent comes and takes the boot off (docs/keyed-boots.md). Boots are
// not registered. The agent shows a per-boot pay QR (the page at ?d=<id>), or the motorist opens the page and types the
// plate. Either way the motorist must type the plate, and it must match the plate on the boot submission (owner,
// 2026-12-24): every ?d= read and every checkout carries `plate`, checked against the placement.
//   GET  /boot-pay?plate=ABC1234                  the placement on that plate: the one on the car now, else one taken off
//                                                 in the last 6 h. -> what the pay page shows, with `id`
//   GET  /boot-pay?d=<placement id>&plate=ABC1234 the same, by id: the page polls with it and Stripe sends the payer back
//                                                 with it. The plate must match the placement's (404 plate_mismatch).
//   POST /boot-pay  {d, plate, action:"checkout", agree:true, phone?, email?}   -> {checkout_url} (Stripe Checkout).
//                                                 agree = the motorist ticked the Terms and Services (_shared/release.ts
//                                                 cardTermsText); refused without it. No name or signature.
//   POST /boot-pay/stripe-webhook                 Stripe checkout.session.* and refund.* events (signature checked)
//   POST /boot-pay  {d, action:"dev_pay"}         test-only fake payment; refused on production
// Paying moves the placement to release_authorized; the page then says an agent is on the way. A motorist who paid the
// agent in cash sees it released (release_reason "cash"); checkout is refused once it is released.
// Processing: the webhook is the main path. If a webhook is late or lost, the page's status poll asks Stripe for the
// Checkout Session directly (at most every 15 s per placement), so a paid motorist is never stuck waiting on a webhook.
// Refunds are issued in the Stripe Dashboard; the refund.* events record them.
// Square was the processor until 2026-12-27 ("pivoting to stripe because square is done"); see _shared/stripe.ts for
// the Square-named columns that now hold Stripe ids.
//
// Edge secrets:
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET (_shared/stripe.ts)
//   BOOT_PAY_PAGE_URL   where Stripe sends the payer back: https://boot-release.vercel.app
import { admin, CORS, HttpError, json } from "../_shared/boot.ts";
import { INTEGRATION_ID, isStripeSession, refundStatus, Stripe, stripeClient } from "../_shared/stripe.ts";
import { cardTermsText } from "../_shared/release.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";

const PROD_REF = "nzdkoouoaedbbccraoti";
const isProd = () => (Deno.env.get("SUPABASE_URL") ?? "").includes(PROD_REF);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const db = admin();
  const url = new URL(req.url);
  try {
    if (url.pathname.endsWith("/stripe-webhook")) return await stripeWebhook(db, req);
    if (req.method === "GET") return json(await view(db, await findPlacement(db, { d: url.searchParams.get("d"), plate: url.searchParams.get("plate") })));
    if (req.method !== "POST") throw new HttpError(405, "method_not_allowed");
    const body = await req.json().catch(() => ({}));
    if (body.action === "checkout") return json(await checkout(db, body, req));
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
const MISMATCH = "That plate doesn't match the booted car. Check the plate and try again.";

/** By id (?d= / body.d), or by plate (?plate=): the placement on the car now, else one taken off in the last 6 h. */
// deno-lint-ignore no-explicit-any
async function findPlacement(db: SupabaseClient, q: { d?: unknown; plate?: unknown }): Promise<Record<string, any>> {
  const id = q.d;
  if (typeof id === "string" && id) {
    if (!UUID.test(id)) throw new HttpError(404, "not_found", NOT_FOUND);
    const { data } = await db.from("boot_deployments").select("*").eq("id", id).maybeSingle();
    if (!data || data.status === "cancelled") throw new HttpError(404, "not_found", NOT_FOUND);
    // The motorist types the plate even with the id in hand, and it must be the plate the agent submitted.
    const typed = cleanPlate(q.plate);
    if (!typed || typed !== cleanPlate(data.plate_text)) throw new HttpError(404, "plate_mismatch", MISMATCH);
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
/** The Terms and Services were ticked on this page for this placement (a cash release is signed on the agent's phone). */
const agreedHere = (dep: Record<string, any>) => dep.motorist_release_via === "pay_page" && !!dep.motorist_release_at;
const termsFor = (dep: Record<string, any>) =>
  cardTermsText({ feeCents: dep.fee_cents, plate: maskPlate(dep.plate_text), bootNumber: dep.boot_number });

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
    // The Terms and Services the motorist ticks before paying by card.
    terms: onCarUnpaid(dep) ? { text: termsFor(dep) } : null,
    message: dep.status === "unlocked" ? REMOVED : dep.status === "release_authorized" ? AGENT_COMING : null,
  };
}

const AGENT_COMING = "A LotLogic agent is on the way to remove the boot. Please stay with your vehicle.";
const REMOVED = "The boot has been removed. You're free to go.";

/** Ticking the Terms and Services, recorded once per placement with the checkout request that carries it. */
async function recordAgreement(db: SupabaseClient, dep: Record<string, any>, req: Request) {
  if (agreedHere(dep)) return;
  const text = termsFor(dep);
  const { data: done, error } = await db.from("boot_deployments").update({
    motorist_release_name: null, motorist_release_signature_path: null, motorist_release_text: text,
    motorist_release_at: new Date().toISOString(), motorist_release_via: "pay_page",
  }).eq("id", dep.id).in("status", ["locking", "active"]).is("paid_at", null).select("id").maybeSingle();
  if (error) throw error;
  if (!done) throw new HttpError(409, "nothing_to_pay");
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "web", transport: "web", action: "release_signed",
    details: {
      via: "pay_page", method: "terms_tick", release_text: text,
      ip: (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || null,
      user_agent: (req.headers.get("user-agent") ?? "").slice(0, 300),
    },
  });
}

function markPaid(db: SupabaseClient, sessionId: string, paymentIntent: string, amountCents: number) {
  return db.rpc("boot_mark_paid", { p_order_id: sessionId, p_payment_id: paymentIntent, p_amount_cents: amountCents, p_fee_cents: null });
}

const piId = (pi: string | Stripe.PaymentIntent | null) => (typeof pi === "string" ? pi : pi?.id ?? "");

/** Fallback when a webhook is late: ask Stripe whether this placement's Checkout Session has been paid. */
async function syncPayment(db: SupabaseClient, dep: Record<string, any>) {
  if (dep.last_payment_check_at && Date.now() - new Date(dep.last_payment_check_at).getTime() < 15_000) return null;
  if (!Deno.env.get("STRIPE_SECRET_KEY") || !isStripeSession(dep.square_order_id)) return null;
  await db.from("boot_deployments").update({ last_payment_check_at: new Date().toISOString() }).eq("id", dep.id);
  const session = await stripeClient().checkout.sessions.retrieve(dep.square_order_id);
  if (session.payment_status !== "paid") return null;
  const { data, error } = await markPaid(db, session.id, piId(session.payment_intent), session.amount_total ?? 0);
  if (error) { console.error("boot_mark_paid (sync)", error); return null; }
  console.log("payment found by sync, not webhook", dep.id);
  return data;
}

async function checkout(db: SupabaseClient, body: Record<string, unknown>, req: Request) {
  const dep = await findPlacement(db, body);
  if (!["locking", "active"].includes(dep.status)) throw new HttpError(409, "nothing_to_pay");
  if (dep.paid_at) throw new HttpError(409, "already_paid");
  if (body.agree !== true) throw new HttpError(409, "terms_required", "Tick the box to agree to the Terms and Services.");
  await recordAgreement(db, dep, req);
  const stripe = stripeClient();
  // The open session for this amount, if there is one (a motorist who backs out and taps Pay again gets the same one).
  if (isStripeSession(dep.square_order_id) && dep.square_checkout_url) {
    const prior = await stripe.checkout.sessions.retrieve(dep.square_order_id).catch(() => null);
    if (prior?.status === "open" && prior.amount_total === dep.fee_cents) return { ok: true, checkout_url: prior.url };
  }

  const phone = typeof body.phone === "string" ? body.phone.replace(/[^\d+]/g, "").slice(0, 16) : null;
  const email = typeof body.email === "string" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email) ? body.email.slice(0, 120) : null;
  const pageUrl = (Deno.env.get("BOOT_PAY_PAGE_URL") ?? "https://boot-release.vercel.app").replace(/\/+$/, "");
  const meta = { boot_deployment_id: dep.id, plate: maskPlate(dep.plate_text) };
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: { currency: String(dep.currency ?? "usd").toLowerCase(), unit_amount: dep.fee_cents, product_data: { name: `Boot release (${maskPlate(dep.plate_text)})` } },
      }],
      success_url: `${pageUrl}/?d=${dep.id}&paid=1`,
      cancel_url: `${pageUrl}/?d=${dep.id}`,
      client_reference_id: dep.id,
      customer_email: email ?? undefined,
      metadata: meta,
      payment_intent_data: { metadata: meta, description: `LotLogic boot release ${maskPlate(dep.plate_text)}` },
      integration_identifier: INTEGRATION_ID,
    } as Stripe.Checkout.SessionCreateParams, {
      // The amount is in the key: an agent who changes it (boot-portal POST /fee) gets a new session, not the old one.
      idempotencyKey: `boot-${dep.id}-${dep.fee_cents}-${Math.floor(Date.now() / 3_600_000)}`,
    });
  } catch (e) {
    console.error("stripe checkout", e);
    throw new HttpError(502, "payment_provider_error", "The payment page didn't open. Try again in a moment.");
  }
  await db.from("boot_deployments").update({
    square_order_id: session.id, square_checkout_url: session.url, square_payment_link_id: null, payer_phone: phone, payer_email: email,
  }).eq("id", dep.id);
  await db.from("boot_events").insert({
    boot_id: dep.boot_id, deployment_id: dep.id, source: "web", transport: "web", action: "checkout_started",
    details: { stripe_checkout_session: session.id },
  });
  return { ok: true, checkout_url: session.url };
}

async function stripeWebhook(db: SupabaseClient, req: Request) {
  const raw = await req.text();
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!secret) return json({ ok: false, error: "webhook_not_configured" }, 503);
  let evt: Stripe.Event;
  try {
    evt = await stripeClient().webhooks.constructEventAsync(raw, req.headers.get("stripe-signature") ?? "", secret, undefined,
      Stripe.createSubtleCryptoProvider());
  } catch {
    return json({ ok: false, error: "bad_signature" }, 400);
  }

  if (evt.type === "checkout.session.completed" || evt.type === "checkout.session.async_payment_succeeded") {
    const session = evt.data.object as Stripe.Checkout.Session;
    if (session.payment_status !== "paid") return json({ ok: true, ignored: session.payment_status });
    const depId = session.metadata?.boot_deployment_id ?? session.client_reference_id;
    if (!depId) return json({ ok: true, ignored: "not_a_boot_session" });
    // Normally the session is the placement's current one. If the agent changed the amount after the motorist opened
    // the page, the placement no longer points at it: point it back so boot_mark_paid finds it (it refuses less than
    // the fee).
    const { data: dep } = await db.from("boot_deployments").select("id, square_order_id, paid_at").eq("id", depId).maybeSingle();
    if (!dep) return json({ ok: true, ignored: "unknown_placement" });
    if (dep.square_order_id !== session.id && !dep.paid_at) {
      await db.from("boot_deployments").update({ square_order_id: session.id }).eq("id", dep.id).is("paid_at", null);
    }
    const { error } = await markPaid(db, session.id, piId(session.payment_intent), session.amount_total ?? 0);
    if (error) {
      // e.g. paid an older, lower amount: logged for a refund or follow-up; a retry would not change it.
      console.error("boot_mark_paid", depId, session.id, error);
      return json({ ok: true, error: "mark_paid_failed" });
    }
    return json({ ok: true });
  }

  if (evt.type.startsWith("refund.")) {
    const r = evt.data.object as Stripe.Refund;
    const pi = piId(r.payment_intent as string | Stripe.PaymentIntent | null);
    if (!r.id || !pi) return json({ ok: true, ignored: true });
    const { data, error } = await db.rpc("boot_record_refund", {
      p_refund_id: r.id, p_payment_id: pi, p_amount_cents: r.amount ?? 0, p_status: refundStatus(r.status), p_reason: r.reason ?? null,
    });
    if (error) { console.error("boot_record_refund", error); return json({ ok: false, error: "refund_failed" }, 500); }
    return json({ ok: true, ignored: data ? undefined : "not_a_boot_payment" });
  }

  return json({ ok: true, ignored: evt.type });
}

async function devPay(db: SupabaseClient, body: Record<string, unknown>) {
  if (isProd() || Deno.env.get("BOOT_DEV_PAY") !== "1") throw new HttpError(403, "not_available");
  const dep = await findPlacement(db, body);
  if (!["locking", "active"].includes(dep.status)) throw new HttpError(409, "nothing_to_pay");
  const order = `dev-${dep.id}`;  // a fake order id (not cs_): syncPayment never asks Stripe about it
  await db.from("boot_deployments").update({ square_order_id: order }).eq("id", dep.id);
  const { error } = await db.rpc("boot_mark_paid", {
    p_order_id: order, p_payment_id: `dev-pay-${dep.id}`, p_amount_cents: dep.fee_cents, p_fee_cents: null,
  });
  if (error) throw error;
  return { ok: true, dev: true };
}
