import { assert, assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { pausesFromRows, type PauseRead } from "../_shared/pause.ts";
import { bootDispatch } from "./boot_dispatch.ts";
import {
  approvalEmail, approvalHours, approvalLinks, approvalRecipients, type EmailMessage, isMissingApprovalColumn, isMissingSchema, readApprovalState, mootReason, newApprovalCounters, sha256Hex,
} from "./boot_approval.ts";
import { fakeDb, type Row } from "./fake_db.ts";

// Boot approval by the property office (spec 2026-11-29). NOW is 3:23 PM
// Eastern; the car came in at 3:12 PM, 11 minutes ago, past the 10-minute
// dispatch minute.
const NOW = new Date("2026-11-11T20:23:00Z");
const at = (iso: string) => new Date(iso);
const OFFICE = "office@norman.test";
const APT = { property_type: "apartment", name: "Norman Lofts", address: "1 Norman Way", go_live_date: "2026-11-01" };
const ZERO = { dispatched: 0, failed: 0, skipped_no_exit_camera: 0, skipped_not_live: 0, skipped_too_late: 0 };

const car = (id: string, property_id: string, entered_at: string) => ({
  id, property_id, normalized_plate: id.toUpperCase(), plate_text: id.toUpperCase(), entered_at, entry_plate_event_id: `e_${id}`,
  state: "grace", exited_at: null as string | null, exit_hinted_at: null as string | null, violation_id: null as string | null, properties: APT,
});

function world(sessions: ReturnType<typeof car>[], approvalProps: Record<string, unknown> = { p1: [OFFICE] }) {
  const pids = [...new Set(sessions.map(s => s.property_id))];
  return {
    plate_sessions: sessions as Row[],
    alpr_violations: [] as Row[],
    plate_events: [{ id: "e_car1", image_url: "https://r2.test/car1.jpg" }] as Row[],
    alpr_cameras: pids.map(property_id => ({ property_id, active: true, orientation: "exit", exit_order: 2 })) as Row[],
    properties: Object.entries(approvalProps).map(([id, boot_approval_emails]) => ({ id, boot_approval_emails })) as Row[],
    boot_approval_requests: [] as Row[],
  };
}

type Tables = ReturnType<typeof world>;
async function tick(tables: Tables, now: Date, o: { pauses?: PauseRead; emailFails?: boolean; readErrors?: Record<string, { code?: string; message: string }> } = {}) {
  const sent: string[] = [];
  const emails: EmailMessage[] = [];
  const counters = newApprovalCounters();
  const out = await bootDispatch({
    db: fakeDb(tables, { unique: { boot_approval_requests: ["session_id", "token_hash"] }, readErrors: o.readErrors }),
    phones: ["+19712957521"], twilio: null, now, pauses: o.pauses,
    send: (_to, body) => { sent.push(body); return Promise.resolve({ ok: true, status: 201 }); },
    approval: {
      counters, backendUrl: "https://api.test",
      sendEmail: (m) => { emails.push(m); return Promise.resolve(o.emailFails ? { ok: false, error: "422 invalid to" } : { ok: true }); },
    },
  });
  return { out, sent, emails, counters };
}

const decide = (t: Tables, sessionId: string, status: "approved" | "denied", decidedAt: string) => {
  const r = t.boot_approval_requests.find(x => x.session_id === sessionId)!;
  Object.assign(r, { status, decided_at: decidedAt, decided_by: "email" });
  return r;
};

const pausedAt = (now: Date, rows: Array<{ property_id: string; starts_at: string; ends_at: string }>): PauseRead =>
  ({ ok: true, missing: false, ...pausesFromRows(rows.map((r, i) => ({ id: `pz${i}`, ended_early_at: null, cancelled_at: null, reason: null, ...r })), now, 24) });

const BANNED = /resident|visitor|guest|permanent|temporary|driver|\$\s?\d|fee/i;

// ── the gate itself ──────────────────────────────────────────────────────

Deno.test("approval property: the car is never texted; one request and one email, once, across ticks", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  const first = await tick(t, NOW);
  assertEquals(first.out, ZERO);
  assertEquals(first.sent.length, 0);
  assertEquals(t.alpr_violations.length, 0);
  assertEquals(t.plate_sessions[0].state, "grace");
  assertEquals(t.boot_approval_requests.length, 1);
  const r = t.boot_approval_requests[0];
  assertEquals([r.status, r.property_id, r.session_id, r.plate_text, r.entered_at, r.entry_plate_event_id, r.photo_url],
    ["pending", "p1", "car1", "CAR1", "2026-11-11T20:12:00Z", "e_car1", "https://r2.test/car1.jpg"]);
  assertEquals(r.expires_at, "2026-11-11T23:23:00.000Z"); // now + 3 h
  assertEquals(typeof r.emailed_at, "string");
  assertEquals(first.counters, { requested: 1, sent_after_ok: 0, expired: 0, cancelled: 0, email_failed: 0 });
  assertEquals(first.emails.length, 1);
  assertEquals(first.emails[0].to, [OFFICE]);
  // Later ticks: nothing new.
  for (const when of ["2026-11-11T20:24:00Z", "2026-11-11T20:40:00Z"]) {
    const again = await tick(t, at(when));
    assertEquals([again.sent.length, again.emails.length, again.counters.requested], [0, 0, 0]);
  }
  assertEquals(t.boot_approval_requests.length, 1);
  assertEquals(t.alpr_violations.length, 0);
});

Deno.test("approval email: subject, facts, photo, both links carry a token whose sha256 is token_hash, copy rules", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  const { emails } = await tick(t, NOW);
  const m = emails[0];
  assertEquals(m.subject, "Boot request: CAR1 at Norman Lofts");
  const approve = /https:\/\/api\.test\/boot-approvals\/action\?t=([A-Za-z0-9_-]{43})&d=approve/.exec(m.text);
  assert(approve, "approve link present");
  const token = approve![1];
  assertEquals(await sha256Hex(token), t.boot_approval_requests[0].token_hash);
  assertEquals(m.text.includes(`https://api.test/boot-approvals/action?t=${token}&d=approve`), true);
  assertEquals(m.text.includes(`https://api.test/boot-approvals/action?t=${token}&d=deny`), true);
  assertEquals(m.html.includes(`https://api.test/boot-approvals/action?t=${token}&amp;d=deny`), true);
  for (const body of [m.html, m.text]) {
    assertMatch(body, /Came in:?(<\/td><td[^>]*>)? ?3:12 PM/);
    assertMatch(body, /Here for:?(<\/td><td[^>]*>)? ?11 minutes/);
    assertMatch(body, /No parking pass on file/);
    assertMatch(body, /Approve boot/);
    assertMatch(body, /Deny/);
    assertMatch(body, /If you do nothing, the car will not be booted\. This request expires at 6:23 PM\./);
    assertEquals(BANNED.test(body), false, body);
  }
  assertMatch(m.html, /<img src="https:\/\/r2\.test\/car1\.jpg"/);
  assertEquals(BANNED.test(m.subject), false);
  // No photo, no <img>; names are escaped.
  const plain = approvalEmail({ propertyName: "A & <B>", plate: "X1", enteredAt: "2026-11-11T20:12:00Z", now: NOW, expiresAt: "2026-11-11T23:23:00Z", photoUrl: null, approveUrl: "a", denyUrl: "d" });
  assertEquals(plain.html.includes("<img"), false);
  assertMatch(plain.html, /A &amp; &lt;B&gt;/);
});

Deno.test("approval helpers: hours default and junk, links, override recipient, missing-schema errors", () => {
  assertEquals([approvalHours(undefined), approvalHours("abc"), approvalHours("0"), approvalHours("-2"), approvalHours("5"), approvalHours(Number("x"))], [3, 3, 3, 3, 5, 3]);
  assertEquals(approvalLinks(undefined, "T").approve, "https://lotlogic-backend-production.up.railway.app/boot-approvals/action?t=T&d=approve");
  assertEquals(approvalLinks("https://b.test/", "T").deny, "https://b.test/boot-approvals/action?t=T&d=deny");
  assertEquals(approvalRecipients(["a@x", "b@x"], "me@test"), ["me@test"]);
  assertEquals(approvalRecipients(["a@x", "b@x"], ""), ["a@x", "b@x"]);
  assertEquals(approvalRecipients(["a@x"], null), ["a@x"]);
  assertEquals(isMissingSchema({ code: "42703", message: "column properties.boot_approval_emails does not exist" }), true);
  assertEquals(isMissingSchema({ code: "PGRST205", message: "Could not find the table" }), true);
  assertEquals(isMissingSchema({ code: "PGRST204", message: "x" }), true);
  assertEquals(isMissingSchema({ code: "42P01", message: "x" }), true);
  assertEquals(isMissingSchema({ code: "57014", message: "canceling statement due to statement timeout" }), false);
  assertEquals(mootReason({ id: "s", property_id: "p", state: "grace", exited_at: null, violation_id: null }), null);
  assertEquals(mootReason({ id: "s", property_id: "p", state: "resident", exited_at: null, violation_id: null }), "registered");
  assertEquals(mootReason({ id: "s", property_id: "p", state: "grace", exited_at: null, exit_hinted_at: "x", violation_id: null }), "left");
  assertEquals(mootReason(null), "gone");
});

Deno.test("pending cars do not take tick slots: 11 waiting at the approval property, one fresh car elsewhere is still texted", async () => {
  // The waiting cars are the newest, so only leaving them out in the query (before the limit) lets the other car through.
  const waiting = Array.from({ length: 11 }, (_, i) => car(`wait${i}`, "p1", `2026-11-11T20:0${i % 10}:${10 + i}Z`));
  const other = car("other1", "p2", "2026-11-11T19:55:00Z");
  const t = world([...waiting, other]);
  t.boot_approval_requests.push(...waiting.map((s, i) => ({
    id: `r${i}`, property_id: "p1", session_id: s.id, plate_text: s.plate_text, entered_at: s.entered_at, status: "pending",
    token_hash: `h${i}`, requested_at: "2026-11-11T20:15:00Z", expires_at: "2026-11-11T23:15:00Z", decided_at: null, violation_id: null,
  })));
  const { out, sent, emails, counters } = await tick(t, NOW);
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertEquals(sent.length, 1);
  assertMatch(sent[0], /Plate OTHER1\n/);
  assertEquals(emails.length, 0);
  assertEquals(counters.requested, 0);
  assertEquals(t.boot_approval_requests.length, 11);
  assertEquals(waiting.every(s => s.state === "grace" && s.violation_id === null), true);
});

// ── decisions ────────────────────────────────────────────────────────────

Deno.test("approve: the next tick texts through the normal path with the approval time, and links the violation", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  const req = decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  const { out, sent, counters } = await tick(t, at("2026-11-11T20:31:00Z"));
  assertEquals(out, { ...ZERO, dispatched: 1 });
  assertEquals(counters.sent_after_ok, 1);
  assertEquals(sent.length, 1);
  assertMatch(sent[0], /^\[BOOT\] Norman Lofts\nPlate CAR1\nIn since 3:12 PM \(19m\)\. No parking pass\.\nApproved by the office at 3:30 PM\.\n/);
  assertMatch(sent[0], /Reply DONE-/);
  assertEquals(t.alpr_violations.length, 1);
  const v = t.alpr_violations[0];
  assertEquals([v.status, v.action_channel, v.session_id], ["dispatched", "boot_sms", "car1"]);
  assertMatch(String(v.notes), /Approved by the office at 2026-11-11T20:30:00Z/);
  assertEquals(req.violation_id, v.id);
  assertEquals(req.status, "approved");
  assertEquals([t.plate_sessions[0].state, t.plate_sessions[0].violation_id], ["expired", v.id]);
  // Once only.
  const again = await tick(t, at("2026-11-11T20:32:00Z"));
  assertEquals([again.sent.length, again.counters.sent_after_ok, t.alpr_violations.length], [0, 0, 1]);
});

Deno.test("deny: the car is never texted and never asked about again", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "denied", "2026-11-11T20:30:00Z");
  for (const when of ["2026-11-11T20:31:00Z", "2026-11-11T20:45:00Z", "2026-11-11T22:00:00Z"]) {
    const r = await tick(t, at(when));
    assertEquals([r.sent.length, r.emails.length], [0, 0]);
  }
  assertEquals([t.boot_approval_requests.length, t.boot_approval_requests[0].status, t.alpr_violations.length, t.plate_sessions[0].state], [1, "denied", 0, "grace"]);
});

Deno.test("no answer: the request expires at expires_at, no text, no new request", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  const before = await tick(t, at("2026-11-11T23:22:59Z"));
  assertEquals([before.counters.expired, t.boot_approval_requests[0].status], [0, "pending"]);
  const r = await tick(t, at("2026-11-11T23:23:00Z"));
  assertEquals(r.counters.expired, 1);
  assertEquals([t.boot_approval_requests[0].status, t.boot_approval_requests[0].cancel_reason], ["expired", null]);
  assertEquals([r.sent.length, t.alpr_violations.length, t.boot_approval_requests.length], [0, 0, 1]);
  // A late approval of an expired request does nothing (the backend should refuse it; the sweep reads only pending/approved).
  const after = await tick(t, at("2026-11-11T23:30:00Z"));
  assertEquals([after.sent.length, after.emails.length, t.boot_approval_requests.length], [0, 0, 1]);
});

Deno.test("registered or left while pending: cancelled with the reason, no text", async () => {
  const t = world([car("reg1", "p1", "2026-11-11T20:12:00Z"), car("left1", "p1", "2026-11-11T20:11:00Z")]);
  await tick(t, NOW);
  assertEquals(t.boot_approval_requests.length, 2);
  Object.assign(t.plate_sessions[0], { state: "registered" });
  Object.assign(t.plate_sessions[1], { exited_at: "2026-11-11T20:25:00Z", state: "closed_clean" });
  const r = await tick(t, at("2026-11-11T20:26:00Z"));
  assertEquals(r.counters.cancelled, 2);
  const byS = (id: string) => t.boot_approval_requests.find(x => x.session_id === id)!;
  assertEquals([byS("reg1").status, byS("reg1").cancel_reason], ["cancelled", "registered"]);
  assertEquals([byS("left1").status, byS("left1").cancel_reason], ["cancelled", "left"]);
  assertEquals([r.sent.length, t.alpr_violations.length], [0, 0]);
});

Deno.test("approved but the visit is gone by the time the sweep acts: cancelled, no text", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z"), car("car2", "p1", "2026-11-11T20:11:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  decide(t, "car2", "approved", "2026-11-11T20:30:00Z");
  Object.assign(t.plate_sessions[0], { exited_at: "2026-11-11T20:29:00Z" }); // seen leaving
  t.plate_sessions.splice(1, 1); // the visit row is gone
  const r = await tick(t, at("2026-11-11T20:31:00Z"));
  assertEquals([r.sent.length, t.alpr_violations.length, r.counters.cancelled], [0, 0, 2]);
  const byS = (id: string) => t.boot_approval_requests.find(x => x.session_id === id)!;
  assertEquals([byS("car1").status, byS("car1").cancel_reason], ["cancelled", "left"]);
  assertEquals([byS("car2").status, byS("car2").cancel_reason], ["cancelled", "gone"]);
});

Deno.test("approved but the sweep could not act within the lateness ceiling: expired 'late', no text hours later", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  const r = await tick(t, at("2026-11-11T21:00:01Z")); // 30 min 1 s after approval
  assertEquals([r.sent.length, r.counters.expired, t.alpr_violations.length], [0, 1, 0]);
  assertEquals([t.boot_approval_requests[0].status, t.boot_approval_requests[0].cancel_reason], ["expired", "late"]);
  assertEquals(t.plate_sessions[0].state, "grace");
  // An unreadable decided_at fails closed the same way.
  const u = world([car("car2", "p1", "2026-11-11T20:12:00Z")]);
  await tick(u, NOW);
  decide(u, "car2", "approved", "garbage");
  const r2 = await tick(u, at("2026-11-11T20:31:00Z"));
  assertEquals([r2.sent.length, u.boot_approval_requests[0].status], [0, "expired"]);
});

Deno.test("approved during an active pause: held (still approved, no text), then texted when the pause ends, with both lines", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  const pause = [{ property_id: "p1", starts_at: "2026-11-11T20:28:00Z", ends_at: "2026-11-11T21:30:00Z" }];
  for (const when of ["2026-11-11T20:31:00Z", "2026-11-11T21:29:00Z"]) {
    const r = await tick(t, at(when), { pauses: pausedAt(at(when), pause) });
    assertEquals([r.sent.length, r.counters.expired, r.counters.cancelled], [0, 0, 0]);
    assertEquals([t.boot_approval_requests[0].status, t.boot_approval_requests[0].violation_id ?? null], ["approved", null]); // violation_id
  }
  // An unknown pause state holds it too.
  const unknown = await tick(t, at("2026-11-11T21:29:30Z"), { pauses: { ok: false, error: "timeout" } });
  assertEquals([unknown.sent.length, t.boot_approval_requests[0].status], [0, "approved"]);
  const after = at("2026-11-11T21:31:00Z");
  const r = await tick(t, after, { pauses: pausedAt(after, pause) });
  assertEquals([r.sent.length, r.counters.sent_after_ok], [1, 1]);
  assertMatch(r.sent[0], /Approved by the office at 3:30 PM\.\nHeld by an enforcement pause that ended at 4:30 PM\./);
  assertEquals(t.boot_approval_requests[0].violation_id, t.alpr_violations[0].id);
});

// ── an approved request the sweep already texted (review 2026-11-29) ──────

Deno.test("approved and already texted (the run died before linking): linked to that violation, never cancelled, no second text", async () => {
  for (const after of [{}, { exited_at: "2026-11-11T20:40:00Z" }, { state: "registered" }]) {
    const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
    await tick(t, NOW);
    decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
    // What a run that claimed, recorded and texted, then died before the link, leaves behind.
    t.alpr_violations.push({ id: "vb1", session_id: "car1", action_channel: "boot_sms", status: "dispatched", property_id: "p1" });
    Object.assign(t.plate_sessions[0], { state: "expired", violation_id: "vb1", ...after });
    const r = await tick(t, at("2026-11-11T20:41:00Z"));
    const req = t.boot_approval_requests[0];
    assertEquals([req.status, req.cancel_reason ?? null, req.violation_id], ["approved", null, "vb1"], JSON.stringify(after));
    assertEquals([r.sent.length, r.counters.cancelled, r.counters.expired, t.alpr_violations.length], [0, 0, 0, 1]);
  }
});

Deno.test("approved, session claimed but no boot violation for it: still cancelled 'gone' (nothing was texted)", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  t.alpr_violations.push({ id: "tow1", session_id: "car1", action_channel: "email", status: "pending", property_id: "p1" });
  Object.assign(t.plate_sessions[0], { state: "expired", violation_id: "tow1" });
  const r = await tick(t, at("2026-11-11T20:31:00Z"));
  assertEquals([t.boot_approval_requests[0].status, t.boot_approval_requests[0].cancel_reason, t.boot_approval_requests[0].violation_id ?? null], ["cancelled", "gone", null]);
  assertEquals([r.sent.length, r.counters.cancelled], [0, 1]);
});

Deno.test("approved, visit claimed, boot violations unreadable this tick: left approved (decided next tick), never cancelled", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  Object.assign(t.plate_sessions[0], { state: "expired", violation_id: "vb1" });
  const r = await tick(t, at("2026-11-11T20:31:00Z"), { readErrors: { alpr_violations: { code: "57014", message: "statement timeout" } } });
  assertEquals([t.boot_approval_requests[0].status, r.counters.cancelled, r.sent.length], ["approved", 0, 0]);
});

Deno.test("approve: the request is linked to the violation before the boot team is texted", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  const seen: unknown[] = [];
  await bootDispatch({
    db: fakeDb(t), phones: ["+19712957521"], twilio: null, now: at("2026-11-11T20:31:00Z"),
    send: () => { seen.push(t.boot_approval_requests[0].violation_id ?? null); return Promise.resolve({ ok: true, status: 201 }); },
    approval: { counters: newApprovalCounters(), sendEmail: () => Promise.resolve({ ok: true }) },
  });
  assertEquals(seen, [t.alpr_violations[0].id]);
});

Deno.test("overlapping ticks: another tick cancels the request while this one is texting; the link puts it back to approved", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  const base = fakeDb(t);
  // The other tick's close(..., 'cancelled', 'gone') lands between this tick's claim and its link.
  const db = {
    from(table: string) {
      if (table === "alpr_violations" && t.boot_approval_requests[0].status === "approved" && t.plate_sessions[0].state === "expired") {
        Object.assign(t.boot_approval_requests[0], { status: "cancelled", cancel_reason: "gone" });
      }
      return base.from(table);
    },
  // deno-lint-ignore no-explicit-any
  } as any;
  const sent: string[] = [];
  await bootDispatch({
    db, phones: ["+19712957521"], twilio: null, now: at("2026-11-11T20:31:00Z"),
    send: (_to, body) => { sent.push(body); return Promise.resolve({ ok: true, status: 201 }); },
    approval: { counters: newApprovalCounters(), sendEmail: () => Promise.resolve({ ok: true }) },
  });
  const req = t.boot_approval_requests[0];
  assertEquals(sent.length, 1);
  assertEquals([req.status, req.cancel_reason ?? null, req.violation_id], ["approved", null, t.alpr_violations[0].id]);
});

Deno.test("a denied request is never flipped to approved by a link", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "denied", "2026-11-11T20:30:00Z");
  const { linkViolation } = await import("./boot_approval.ts");
  await linkViolation(fakeDb(t), t.boot_approval_requests[0].id as string, "vX", "2026-11-11T20:31:00Z");
  assertEquals([t.boot_approval_requests[0].status, t.boot_approval_requests[0].violation_id ?? null], ["denied", null]);
});

// ── before the migration, and failed reads ──────────────────────────────

Deno.test("migration not applied (column and table missing): no approval properties, the car is texted exactly as today", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  const r = await tick(t, NOW, { readErrors: {
    properties: { code: "42703", message: "column properties.boot_approval_emails does not exist" },
    boot_approval_requests: { code: "PGRST205", message: "Could not find the table 'public.boot_approval_requests' in the schema cache" },
  } });
  assertEquals(r.out, { ...ZERO, dispatched: 1 });
  assertEquals([r.sent.length, r.emails.length, t.plate_sessions[0].state], [1, 0, "expired"]);
  assertEquals(/Approved/.test(r.sent[0]), false);
});

Deno.test("no emails set (null, empty or junk): the car is texted exactly as today", async () => {
  for (const emails of [null, [], ["not-an-address", " "]]) {
    const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")], { p1: emails });
    const r = await tick(t, NOW);
    assertEquals(r.out, { ...ZERO, dispatched: 1 });
    assertEquals([r.emails.length, t.boot_approval_requests.length], [0, 0]);
  }
});

Deno.test("approval setting unreadable (any other error): nothing is texted at those properties this tick", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z"), car("car2", "p2", "2026-11-11T20:11:00Z")]);
  const r = await tick(t, NOW, { readErrors: { properties: { code: "57014", message: "canceling statement due to statement timeout" } } });
  assertEquals([r.out.dispatched, r.sent.length, r.emails.length, t.alpr_violations.length, t.boot_approval_requests.length], [0, 0, 0, 0, 0]);
  assertEquals(t.plate_sessions.every(s => s.state === "grace"), true);
  // Next tick, readable again: the approval property gets a request, the other is texted.
  const ok = await tick(t, at("2026-11-11T20:24:00Z"));
  assertEquals([ok.out.dispatched, ok.emails.length], [1, 1]);
  assertMatch(ok.sent[0], /Plate CAR2\n/);
});

Deno.test("requests unreadable (any other error): the approval property is held, a property without approval still texts", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z"), car("car2", "p2", "2026-11-11T20:11:00Z")]);
  const r = await tick(t, NOW, { readErrors: { boot_approval_requests: { code: "08006", message: "connection failure" } } });
  assertEquals(r.out, { ...ZERO, dispatched: 1 });
  assertEquals(r.sent.length, 1);
  assertMatch(r.sent[0], /Plate CAR2\n/);
  assertEquals([r.emails.length, t.plate_sessions[0].state], [0, "grace"]);
});

Deno.test("emails set but the requests table missing: held, never texted without approval", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  const r = await tick(t, NOW, { readErrors: { boot_approval_requests: { code: "42P01", message: 'relation "boot_approval_requests" does not exist' } } });
  assertEquals([r.sent.length, r.out.dispatched, t.plate_sessions[0].state], [0, 0, "grace"]);
});

// ── email failure and once-only ─────────────────────────────────────────

Deno.test("email failure: email_error recorded, counted, and no second request or email later", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  const r = await tick(t, NOW, { emailFails: true });
  assertEquals(r.counters, { requested: 1, sent_after_ok: 0, expired: 0, cancelled: 0, email_failed: 1 });
  assertEquals([t.boot_approval_requests[0].email_error, t.boot_approval_requests[0].emailed_at ?? null], ["422 invalid to", null]);
  const again = await tick(t, at("2026-11-11T20:24:00Z"));
  assertEquals([again.emails.length, again.sent.length, t.boot_approval_requests.length], [0, 0, 1]);
});

Deno.test("no Resend key configured: the request records no_resend_key; nothing texted", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  const counters = newApprovalCounters();
  await bootDispatch({ db: fakeDb(t), phones: ["+19712957521"], twilio: null, now: NOW, send: () => Promise.resolve({ ok: true, status: 201 }), approval: { counters } });
  assertEquals([t.boot_approval_requests[0].email_error, counters.email_failed, t.alpr_violations.length], ["no_resend_key", 1, 0]);
  // And with DISPATCH_EMAILS_DISABLED the request says so.
  const u = world([car("car2", "p1", "2026-11-11T20:12:00Z")]);
  await bootDispatch({ db: fakeDb(u), phones: ["+19712957521"], twilio: null, now: NOW, send: () => Promise.resolve({ ok: true, status: 201 }), approval: { emailsDisabled: true, sendEmail: () => { throw new Error("must not send"); } } });
  assertEquals(u.boot_approval_requests[0].email_error, "suppressed: DISPATCH_EMAILS_DISABLED");
});

Deno.test("insert first: a request that already exists for the visit (unique session_id) means no email and no text", async () => {
  // A request the exclusion read could not see (its entered_at reads older than the floor) still blocks a second one.
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  t.boot_approval_requests.push({ id: "old", property_id: "p1", session_id: "car1", entered_at: "2026-11-10T00:00:00Z", status: "denied", token_hash: "h", violation_id: null });
  const r = await tick(t, NOW);
  assertEquals([r.emails.length, r.sent.length, r.counters.requested, t.boot_approval_requests.length, t.plate_sessions[0].state], [0, 0, 0, 1, "grace"]);
});

Deno.test("approved, but this tick the approval setting cannot be read: held (no text), sent next tick", async () => {
  const t = world([car("car1", "p1", "2026-11-11T20:12:00Z")]);
  await tick(t, NOW);
  decide(t, "car1", "approved", "2026-11-11T20:30:00Z");
  const r = await tick(t, at("2026-11-11T20:31:00Z"), { readErrors: { properties: { code: "57014", message: "statement timeout" } } });
  assertEquals([r.sent.length, t.boot_approval_requests[0].status, t.plate_sessions[0].state], [0, "approved", "grace"]);
  const next = await tick(t, at("2026-11-11T20:32:00Z"));
  assertEquals([next.sent.length, next.counters.sent_after_ok], [1, 1]);
});

Deno.test("approval setting read fails open only on a real missing column; a schema-cache error holds texts", () => {
  assertEquals(isMissingApprovalColumn({ code: "42703", message: "column properties.boot_approval_emails does not exist" }), true);
  assertEquals(isMissingApprovalColumn({ code: "PGRST204", message: "Could not find the 'boot_approval_emails' column of 'properties' in the schema cache" }), false);
  assertEquals(isMissingApprovalColumn({ code: "PGRST205", message: "boot_approval" }), false);
  assertEquals(isMissingApprovalColumn({ code: "42703", message: "column properties.other does not exist" }), false);
  assertEquals(isMissingApprovalColumn({ code: "57014", message: "boot_approval_emails timeout" }), false);
});

Deno.test("a schema-cache error on the approval setting holds boot texts at every bootable property", async () => {
  const base = fakeDb({ properties: [], boot_approval_requests: [] });
  const db = { from(t: string) {
    if (t !== "properties") return base.from(t);
    const err = { data: null, error: { code: "PGRST204", message: "Could not find the 'boot_approval_emails' column of 'properties' in the schema cache" } };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "in", "eq"]) q[m] = () => q;
    q.then = (res: (v: unknown) => unknown) => Promise.resolve(err).then(res);
    return q;
  } };
  // deno-lint-ignore no-explicit-any
  const st = await readApprovalState(db as any, ["p1", "p2"], "2026-12-01T00:00:00Z");
  assertEquals([...st.held].sort(), ["p1", "p2"]);
  const db2 = { from(t: string) {
    if (t !== "properties") return base.from(t);
    const err = { data: null, error: { code: "42703", message: "column properties.boot_approval_emails does not exist" } };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "in", "eq"]) q[m] = () => q;
    q.then = (res: (v: unknown) => unknown) => Promise.resolve(err).then(res);
    return q;
  } };
  // deno-lint-ignore no-explicit-any
  const st2 = await readApprovalState(db2 as any, ["p1"], "2026-12-01T00:00:00Z");
  assertEquals(st2.held.size, 0, "before the migration: no approval properties, dispatch as before");
});
