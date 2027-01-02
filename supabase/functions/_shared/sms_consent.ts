// SMS consent gate for edge functions that call Twilio directly (tow-dispatch-sms,
// cron-sessions-sweep boot dispatch). Same rules as lotlogic-backend services/sms_consent.py
// (Twilio toll-free verification, 2026-12-16):
//
// * No text to a number unless public.sms_recipients has sms_opt_in = true AND a
//   consent_record_id for it. Any read error blocks the text (fail closed).
// * Every text starts with "LotLogic:"; the first to a number, then every 10th, or the
//   first after 7 days, ends with "Reply STOP to opt out" (unless it already says STOP).
//
// The tables are written only by the backend (the opt-in form, the dashboard toggle, and
// STOP/START on the inbound webhook); this module only reads them and bumps the counter.
/** Any supabase-js client (esm.sh or jsr build): only `.from()` is used. */
// deno-lint-ignore no-explicit-any
export type SmsDb = { from(table: string): any };

export const PREFIX = "LotLogic:";
export const STOP_NOTICE = "Reply STOP to opt out";
export const STOP_NOTICE_EVERY = 10;
export const STOP_NOTICE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export function normalizeE164(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  const d = s.replace(/\D/g, "");
  if (d.length === 10 && /[2-9]/.test(d[0])) return `+1${d}`;
  if (d.length === 11 && d[0] === "1" && /[2-9]/.test(d[1])) return `+${d}`;
  if (s.startsWith("+") && d.length >= 11 && d.length <= 15 && d[0] !== "0") return `+${d}`;
  return null;
}

export function needsStopNotice(messagesSent: number, lastNoticeAt: string | null, now = new Date()): boolean {
  if (messagesSent <= 0 || !lastNoticeAt) return true;
  if (messagesSent % STOP_NOTICE_EVERY === 0) return true;
  return now.getTime() - new Date(lastNoticeAt).getTime() >= STOP_NOTICE_MAX_AGE_MS;
}

export function decorate(body: string, addStopNotice: boolean): string {
  let out = body.trim();
  if (!out.startsWith(PREFIX)) out = `${PREFIX} ${out}`;
  if (addStopNotice && !out.toUpperCase().includes("STOP")) out = `${out}\n${STOP_NOTICE}`;
  return out;
}

export type SmsGate = (to: string, body: string) => Promise<{ to: string; body: string } | null>;

type Row = {
  sms_opt_in: boolean;
  consent_record_id: string | null;
  messages_sent: number | null;
  last_stop_notice_at: string | null;
};

/** A gate over public.sms_recipients through a service-role client. */
export function makeSmsGate(db: SmsDb, now: () => Date = () => new Date()): SmsGate {
  return async (to, body) => {
    const phone = normalizeE164(to);
    if (!phone) {
      console.warn(`sms blocked: not a mobile number (${String(to).slice(0, 20)})`);
      return null;
    }
    try {
      const { data, error } = await db
        .from("sms_recipients")
        .select("sms_opt_in, consent_record_id, messages_sent, last_stop_notice_at")
        .eq("phone_e164", phone)
        .maybeSingle();
      if (error) throw error;
      const row = data as Row | null;
      if (!row || !row.sms_opt_in || !row.consent_record_id) {
        console.log(`sms blocked: no SMS consent for ${phone}`);
        return null;
      }
      const sent = Number(row.messages_sent ?? 0);
      const final = decorate(body, needsStopNotice(sent, row.last_stop_notice_at, now()));
      const patch: Record<string, unknown> = { messages_sent: sent + 1, updated_at: now().toISOString() };
      if (final.toUpperCase().includes("STOP")) patch.last_stop_notice_at = now().toISOString();
      await db.from("sms_recipients").update(patch).eq("phone_e164", phone);
      return { to: phone, body: final };
    } catch (e) {
      console.warn(`sms blocked: consent lookup failed for ${phone}: ${String(e).slice(0, 200)}`);
      return null;
    }
  };
}

/** Read-only check (no counter bump): whether `to` may be texted now. Fails closed. */
export async function hasSmsConsent(db: SmsDb, to: unknown): Promise<boolean> {
  const phone = normalizeE164(to);
  if (!phone) return false;
  try {
    const { data, error } = await db
      .from("sms_recipients")
      .select("sms_opt_in, consent_record_id")
      .eq("phone_e164", phone)
      .maybeSingle();
    if (error) return false;
    return !!(data && (data as Row).sms_opt_in && (data as Row).consent_record_id);
  } catch {
    return false;
  }
}
