// ── Boot approval by the property office (spec 2026-11-29) ───────────────
//
// At a property whose properties.boot_approval_emails is non-empty, a car
// bootDispatch would text to our boot team today is not texted. It gets a
// boot_approval_requests row (pending) and one email to the office with
// Approve boot / Deny links to the backend (GET shows a confirm page, POST
// decides; the raw token is the only credential and only its sha256 is
// stored). Approved: the next tick texts the boot team through bootDispatch's
// own claim + text path. Denied, expired, or no longer needed: never texted.
//
// Tick order (bootDispatch): cancel moot pending -> expire overdue pending ->
// act on approved (text, or cancel / expire) -> new requests for fresh cars.
// A visit with any request is left out of the fresh pick, so waiting cars
// never take one of the tick's slots.
//
// Before the migration is applied the column or table is missing: that reads
// as "no approval properties" (logged once per tick). Any other failed read
// holds boot texts at every property whose approval step is unknown, for
// this tick: a car is never texted without an approval its property needs.
// A property with emails set but no requests table is held too (the two ship
// in one migration, so that is never expected).

import type { SupabaseClient } from "@supabase/supabase-js";
import { clockETFrom } from "./clock_et.ts";

export const BOOT_APPROVAL_HOURS_DEFAULT = 3;
export const BOOT_APPROVAL_TABLE = "boot_approval_requests";
export const BACKEND_URL_DEFAULT = "https://lotlogic-backend-production.up.railway.app";
export const FROM_EMAIL_DEFAULT = "dispatch@lotlogicparking.com";

/** BOOT_APPROVAL_HOURS: a positive number of hours; anything else is the default (3). */
export function approvalHours(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(String(raw ?? "").trim() || NaN);
  return Number.isFinite(n) && n > 0 ? n : BOOT_APPROVAL_HOURS_DEFAULT;
}

export type ApprovalCounters = { requested: number; sent_after_ok: number; expired: number; cancelled: number; email_failed: number };
export const newApprovalCounters = (): ApprovalCounters => ({ requested: 0, sent_after_ok: 0, expired: 0, cancelled: 0, email_failed: 0 });

export type EmailMessage = { to: string[]; subject: string; html: string; text: string };
export type EmailSender = (m: EmailMessage) => Promise<{ ok: boolean; error?: string }>;

export type ApprovalDeps = {
  /** Filled in by bootDispatch; index.ts reports them in the sweep JSON. */
  counters?: ApprovalCounters;
  hours?: number;
  backendUrl?: string;
  /** Resend credentials (RESEND_API_KEY, FROM_EMAIL). Absent = every email fails with no_resend_key. */
  resend?: { apiKey: string; from: string } | null;
  /** EMAIL_OVERRIDE_TO: every approval email goes here instead (testing). */
  overrideTo?: string | null;
  /** DISPATCH_EMAILS_DISABLED: no email is sent; the request records why. */
  emailsDisabled?: boolean;
  /** Tests inject this; otherwise Resend. */
  sendEmail?: EmailSender;
};

// ── token ────────────────────────────────────────────────────────────────

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Lowercase hex sha256 of the string's UTF-8 bytes (what token_hash stores). */
export async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** 32 random bytes, base64url without padding, and its sha256 hex. */
export async function newApprovalToken(): Promise<{ token: string; hash: string }> {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  return { token, hash: await sha256Hex(token) };
}

export function approvalLinks(backendUrl: string | undefined, token: string): { approve: string; deny: string } {
  const base = String(backendUrl || BACKEND_URL_DEFAULT).replace(/\/+$/, "");
  const t = encodeURIComponent(token);
  return { approve: `${base}/boot-approvals/action?t=${t}&d=approve`, deny: `${base}/boot-approvals/action?t=${t}&d=deny` };
}

// ── email ────────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export type ApprovalEmailInput = {
  propertyName: string; plate: string; enteredAt: string; now: Date; expiresAt: string;
  photoUrl: string | null; approveUrl: string; denyUrl: string;
};

/** The office email. Copy rules: no resident/visitor/guest/permanent/temporary/driver, no fees. */
export function approvalEmail(c: ApprovalEmailInput): { subject: string; html: string; text: string } {
  const minutes = Math.max(0, Math.round((c.now.getTime() - new Date(c.enteredAt).getTime()) / 60_000));
  const cameIn = clockETFrom(c.enteredAt, c.now);
  const expires = clockETFrom(c.expiresAt, c.now);
  const hereFor = `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const subject = `Boot request: ${c.plate} at ${c.propertyName}`;
  const ifNothing = `If you do nothing, the car will not be booted. This request expires at ${expires}.`;
  const text = [
    `Boot request: ${c.plate} at ${c.propertyName}`,
    "",
    `Plate: ${c.plate}`,
    `Came in: ${cameIn}`,
    `Here for: ${hereFor}`,
    "No parking pass on file.",
    ...(c.photoUrl ? [`Photo: ${c.photoUrl}`] : []),
    "",
    `Approve boot: ${c.approveUrl}`,
    `Deny: ${c.denyUrl}`,
    "",
    ifNothing,
  ].join("\n");
  const button = (href: string, label: string, bg: string) =>
    `<a href="${esc(href)}" style="display:block;padding:16px 0;background:${bg};color:#ffffff;font-size:18px;font-weight:700;text-align:center;text-decoration:none;border-radius:8px;">${esc(label)}</a>`;
  const row = (k: string, v: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;">${esc(k)}</td><td style="padding:4px 0;color:#111827;font-weight:600;">${esc(v)}</td></tr>`;
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;">
<tr><td style="padding:24px 24px 8px;">
<div style="font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:0.05em;">Boot request</div>
<div style="font-size:22px;font-weight:700;color:#111827;margin-top:4px;">${esc(c.plate)} at ${esc(c.propertyName)}</div>
</td></tr>
${c.photoUrl ? `<tr><td style="padding:8px 24px;"><img src="${esc(c.photoUrl)}" alt="Entry photo of ${esc(c.plate)}" width="472" style="display:block;width:100%;max-width:472px;height:auto;border-radius:8px;"></td></tr>` : ""}
<tr><td style="padding:8px 24px;"><table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px;">
${row("Plate", c.plate)}${row("Came in", cameIn)}${row("Here for", hereFor)}
</table>
<div style="margin-top:8px;font-size:15px;color:#b91c1c;font-weight:700;">No parking pass on file</div></td></tr>
<tr><td style="padding:16px 24px 8px;">${button(c.approveUrl, "Approve boot", "#b91c1c")}</td></tr>
<tr><td style="padding:8px 24px 16px;">${button(c.denyUrl, "Deny", "#374151")}</td></tr>
<tr><td style="padding:0 24px 24px;font-size:14px;color:#374151;">${esc(ifNothing)}</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, html, text };
}

/** The addresses an approval email goes to: EMAIL_OVERRIDE_TO when it looks like an address, else the property's. */
export function approvalRecipients(emails: string[], overrideTo: string | null | undefined): string[] {
  return overrideTo && overrideTo.includes("@") ? [overrideTo.trim()] : emails;
}

/** Resend, called the way tow-dispatch-email calls it. */
export function makeResendSender(apiKey: string, from: string): EmailSender {
  return async (m) => {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: m.to, subject: m.subject, html: m.html, text: m.text }),
    });
    const text = await res.text().catch(() => "");
    return res.ok ? { ok: true } : { ok: false, error: `${res.status} ${text}`.slice(0, 300) };
  };
}

/** properties.boot_approval_emails -> trimmed, de-duplicated addresses; junk dropped. */
export function cleanEmails(raw: unknown): string[] {
  const out: string[] = [];
  for (const e of Array.isArray(raw) ? raw : []) {
    const s = String(e ?? "").trim();
    if (s.includes("@") && !out.some(o => o.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out;
}

// ── reading the approval state ───────────────────────────────────────────

/** The column or table is not there yet (migration not applied). */
export function isMissingSchema(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const o = e as { code?: string; message?: string };
  return ["42703", "42P01", "PGRST204", "PGRST205"].includes(String(o.code ?? "")) || /boot_approval/i.test(String(o.message ?? ""));
}

/**
 * The settings read may fail open (no approval properties, dispatch as before)
 * ONLY when Postgres itself says the column does not exist: before the
 * migration nobody can have set boot_approval_emails. A PostgREST schema-cache
 * error (PGRST2xx) can also happen just AFTER the migration, when the setting
 * may already be on, so it holds boot texts like any other failed read.
 */
export function isMissingApprovalColumn(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const o = e as { code?: string; message?: string };
  return String(o.code ?? "") === "42703" && /boot_approval_emails/.test(String(o.message ?? ""));
}

const errText = (e: unknown) => {
  const o = (e ?? {}) as { code?: string; message?: string };
  return [o.code, o.message].filter(Boolean).join(" ").slice(0, 200) || String(e).slice(0, 200);
};

export type ApprovalRequestRow = {
  id: string; property_id: string; session_id: string; status: string; plate_text: string;
  entered_at: string; expires_at: string; decided_at: string | null; violation_id: string | null;
};

export type ApprovalState = {
  /** Property -> office addresses, for properties that need approval. */
  emails: Map<string, string[]>;
  /** Properties whose approval step could not be read: nothing is texted there this tick. */
  held: Set<string>;
  /** Visits that already have a request: left out of the fresh pick. */
  excludedSessions: Set<string>;
  /** Pending, and approved with no violation yet. */
  open: ApprovalRequestRow[];
};

/**
 * One tick's approval reads: the setting for the bootable properties (its own
 * query, never inside the grace-visit embed), the visits that already have a
 * request (entered at or after `floorIso`, the oldest entry the fresh pick
 * can read), and the open requests.
 */
export async function readApprovalState(db: SupabaseClient, bootable: string[], floorIso: string): Promise<ApprovalState> {
  const st: ApprovalState = { emails: new Map(), held: new Set(), excludedSessions: new Set(), open: [] };
  const notes: string[] = [];
  const holdApproval = () => { for (const p of st.emails.keys()) st.held.add(p); };

  if (bootable.length > 0) {
    const cfg = await db.from("properties").select("id,boot_approval_emails").in("id", bootable);
    if (cfg.error) {
      if (isMissingApprovalColumn(cfg.error)) notes.push(`boot_approval_setup_missing (properties.boot_approval_emails: ${errText(cfg.error)}); no approval properties`);
      else {
        for (const p of bootable) st.held.add(p);
        notes.push(`boot_approval_config_read_failed err=${errText(cfg.error)}; holding boot texts at ${bootable.length} properties`);
      }
    } else {
      for (const r of (cfg.data ?? []) as Array<{ id: string; boot_approval_emails?: unknown }>) {
        const list = cleanEmails(r.boot_approval_emails);
        if (list.length > 0) st.emails.set(r.id, list);
      }
    }

    const ex = await db.from(BOOT_APPROVAL_TABLE).select("session_id").in("property_id", bootable).gte("entered_at", floorIso);
    if (ex.error) {
      if (!isMissingSchema(ex.error)) notes.push(`boot_approval_requests_read_failed err=${errText(ex.error)}`);
      else notes.push(`boot_approval_setup_missing (${BOOT_APPROVAL_TABLE}: ${errText(ex.error)})`);
      holdApproval();
    } else {
      for (const r of (ex.data ?? []) as Array<{ session_id: string }>) st.excludedSessions.add(r.session_id);
    }
  }

  const open = await db.from(BOOT_APPROVAL_TABLE)
    .select("id,property_id,session_id,status,plate_text,entered_at,expires_at,decided_at,violation_id")
    .in("status", ["pending", "approved"]).is("violation_id", null)
    .order("requested_at", { ascending: true }).limit(200);
  if (open.error) {
    if (!isMissingSchema(open.error)) notes.push(`boot_approval_open_read_failed err=${errText(open.error)}`);
    holdApproval();
  } else {
    st.open = (open.data ?? []) as ApprovalRequestRow[];
  }

  if (notes.length > 0 || st.held.size > 0) {
    console.warn(`boot_approval ${notes.join("; ")}${st.held.size > 0 ? ` held=${[...st.held].join(",")}` : ""}`);
  }
  return st;
}

// ── settling open requests ───────────────────────────────────────────────

export type ApprovalSession = {
  id: string; property_id: string; state: string; exited_at: string | null; exit_hinted_at?: string | null; violation_id: string | null;
};

/** Why a visit no longer needs a decision, or null while it is still an unregistered car on the lot. */
export function mootReason(s: ApprovalSession | null | undefined): "registered" | "left" | "gone" | null {
  if (!s) return "gone";
  if (s.state === "registered" || s.state === "resident") return "registered";
  if (s.exited_at || s.exit_hinted_at) return "left";
  if (s.state !== "grace" || s.violation_id) return "gone";
  return null;
}

/**
 * Link an approved request to the boot violation it was texted under. Called
 * right after the violation is recorded, before the text (claimAndDispatch),
 * and again after. It also sets the request back to approved: another tick
 * may have read the claimed visit as gone and cancelled or expired the
 * request in between, and the text is going out (review 2026-11-29). A
 * denied request is never touched.
 */
export async function linkViolation(db: SupabaseClient, requestId: string, violationId: string, nowIso: string) {
  return await db.from(BOOT_APPROVAL_TABLE)
    .update({ violation_id: violationId, status: "approved", cancel_reason: null, updated_at: nowIso })
    .eq("id", requestId).in("status", ["approved", "cancelled", "expired"]);
}

/** What to do with an approved request whose visit is still open, decided by bootDispatch's gates. */
export type ApprovedGate = { kind: "hold" } | { kind: "late" } | { kind: "send"; pauseEndedAt: string | null };

export async function settleRequests<S extends ApprovalSession>(a: {
  db: SupabaseClient;
  now: Date;
  open: ApprovalRequestRow[];
  counters: ApprovalCounters;
  sessions: Map<string, S>;
  gate: (req: ApprovalRequestRow, s: S) => ApprovedGate;
  /** Claim + text through bootDispatch's own path; the violation id, or null if the claim was lost. */
  send: (req: ApprovalRequestRow, s: S, pauseEndedAt: string | null) => Promise<{ violationId: string; sent: boolean } | null>;
  /**
   * The boot violation already recorded for this visit, if any: a run that
   * texted it but died before linking the request, or one still mid-text in
   * an overlapping tick. "unknown" when it could not be read.
   */
  bootViolationFor?: (s: S) => Promise<string | null | "unknown">;
}): Promise<void> {
  const { db, now, counters } = a;
  const nowIso = now.toISOString();
  const close = async (req: ApprovalRequestRow, status: "cancelled" | "expired", reason: string | null) => {
    const upd = await db.from(BOOT_APPROVAL_TABLE)
      .update({ status, cancel_reason: reason, updated_at: nowIso })
      .eq("id", req.id).eq("status", req.status).is("violation_id", null)
      .select("id");
    if (upd.error) throw upd.error;
    if (upd.data && upd.data.length > 0) {
      counters[status]++;
      console.log(`boot_approval_${status} request=${req.id} session=${req.session_id}${reason ? ` reason=${reason}` : ""}`);
    }
  };

  for (const req of a.open) {
    const s = a.sessions.get(req.session_id) ?? null;
    const moot = mootReason(s);
    if (req.status === "pending") {
      if (moot) await close(req, "cancelled", moot);
      else if (!Number.isFinite(Date.parse(req.expires_at)) || Date.parse(req.expires_at) <= now.getTime()) await close(req, "expired", null);
      continue;
    }
    if (req.status !== "approved") continue;
    if (moot && s && a.bootViolationFor) {
      // Already texted under this approval: done, not moot. Link it; never tell the office "will not be booted".
      const v = await a.bootViolationFor(s);
      if (v === "unknown") continue; // decide next tick
      if (v) {
        const link = await linkViolation(db, req.id, v, nowIso);
        if (link.error) throw link.error;
        console.log(`boot_approval_linked request=${req.id} session=${req.session_id} violation=${v}`);
        continue;
      }
    }
    if (moot) { await close(req, "cancelled", moot); continue; }
    const g = a.gate(req, s!);
    if (g.kind === "hold") continue;
    if (g.kind === "late") { await close(req, "expired", "late"); continue; }
    const r = await a.send(req, s!, g.pauseEndedAt);
    if (!r) continue; // the visit moved under us; next tick it reads as moot
    const link = await linkViolation(db, req.id, r.violationId, nowIso);
    if (link.error) throw link.error;
    if (r.sent) counters.sent_after_ok++;
  }
}

// ── a new request ────────────────────────────────────────────────────────

export type FreshCar = { id: string; property_id: string; plate_text: string; entered_at: string; entry_plate_event_id: string | null };

/**
 * Insert the request first (unique session_id: once per visit, ever), then
 * one email, then record emailed_at or email_error. A failed email is not
 * retried and no second request is made: no approval means no boot.
 */
export async function requestApproval(a: {
  db: SupabaseClient; now: Date; approval: ApprovalDeps; counters: ApprovalCounters;
  car: FreshCar; propertyName: string; emails: string[];
}): Promise<"requested" | "exists"> {
  const { db, now, approval, counters, car } = a;
  const nowIso = now.toISOString();
  let photoUrl: string | null = null;
  if (car.entry_plate_event_id) {
    const { data: ev } = await db.from("plate_events").select("image_url").eq("id", car.entry_plate_event_id).maybeSingle();
    photoUrl = (ev as { image_url?: string | null } | null)?.image_url ?? null;
  }
  const { token, hash } = await newApprovalToken();
  const expiresAt = new Date(now.getTime() + approvalHours(approval.hours) * 3_600_000).toISOString();
  const ins = await db.from(BOOT_APPROVAL_TABLE).insert({
    property_id: car.property_id,
    session_id: car.id,
    plate_text: car.plate_text,
    entry_plate_event_id: car.entry_plate_event_id,
    photo_url: photoUrl,
    entered_at: car.entered_at,
    status: "pending",
    token_hash: hash,
    requested_at: nowIso,
    expires_at: expiresAt,
    updated_at: nowIso,
  }).select("id").single();
  if (ins.error) {
    if ((ins.error as { code?: string }).code === "23505") return "exists";
    throw ins.error;
  }
  const requestId = (ins.data as { id: string }).id;
  counters.requested++;

  const links = approvalLinks(approval.backendUrl, token);
  const mail = approvalEmail({
    propertyName: a.propertyName, plate: car.plate_text, enteredAt: car.entered_at, now, expiresAt,
    photoUrl, approveUrl: links.approve, denyUrl: links.deny,
  });
  const to = approvalRecipients(a.emails, approval.overrideTo);
  let error: string | null = null;
  if (approval.emailsDisabled) error = "suppressed: DISPATCH_EMAILS_DISABLED";
  else {
    const sender = approval.sendEmail ?? (approval.resend?.apiKey ? makeResendSender(approval.resend.apiKey, approval.resend.from || FROM_EMAIL_DEFAULT) : null);
    if (!sender) error = "no_resend_key";
    else {
      try {
        const r = await sender({ to, ...mail });
        if (!r.ok) error = (r.error ?? "unknown").slice(0, 300);
      } catch (e) {
        error = String(e).slice(0, 300);
      }
    }
  }
  const upd = await db.from(BOOT_APPROVAL_TABLE)
    .update(error ? { email_error: error, updated_at: nowIso } : { emailed_at: nowIso, email_error: null, updated_at: nowIso })
    .eq("id", requestId);
  if (upd.error) console.warn(`boot_approval_email_record_failed request=${requestId} err=${errText(upd.error)}`);
  if (error) {
    counters.email_failed++;
    console.warn(`boot_approval_email_failed request=${requestId} session=${car.id} err=${error}`);
  } else {
    console.log(`boot_approval_requested request=${requestId} session=${car.id} to=${to.length}`);
  }
  return "requested";
}
