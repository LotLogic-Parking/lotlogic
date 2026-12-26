// Tests for /dispatch-alerts.html and src/shared/dispatchAlerts.js — the SMS opt-in Twilio
// reviewers check (toll-free verification, rejected 2026-12-15 for missing opt-in).
//
// What must hold: the form submits with the SMS box unchecked; the box is unchecked by
// default and not required; it is not bundled with any Terms/Privacy acceptance; the phone
// is required and validated only when the box is checked; and the words next to the box
// are exactly the disclosure the backend stores.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONSENT_VERSION, NO_SMS_NOTE, SMS_DISCLOSURE, buildPreferences, squash, toE164,
} from '../src/shared/dispatchAlerts.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(ROOT, 'dispatch-alerts.html'), 'utf8');
const textOf = (fragment) => squash(fragment.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'));

const base = { fullName: 'Sam Rivera', companyName: 'Rivera Towing', email: 'Sam@RiveraTow.com', phone: '', smsOptIn: false };

test('the form submits with the SMS box unchecked and no phone', () => {
  const r = buildPreferences(base);
  assert.equal(r.ok, true);
  assert.deepEqual(r.payload, {
    full_name: 'Sam Rivera', company_name: 'Rivera Towing', email: 'sam@riveratow.com',
    phone: null, sms_opt_in: false,
  });
  assert.equal('sms_consent_text' in r.payload, false);
});

test('unchecked, a phone is never an error (kept only when it parses)', () => {
  assert.equal(buildPreferences({ ...base, phone: 'call the office' }).ok, true);
  assert.equal(buildPreferences({ ...base, phone: 'call the office' }).payload.phone, null);
  assert.equal(buildPreferences({ ...base, phone: '704 555 0142' }).payload.phone, '+17045550142');
});

test('checked, the phone is required and validated', () => {
  const missing = buildPreferences({ ...base, smsOptIn: true });
  assert.equal(missing.ok, false);
  assert.match(missing.errors.phone, /mobile number/);
  const bad = buildPreferences({ ...base, smsOptIn: true, phone: '555-12' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.phone, /10-digit/);
});

test('checked with a phone sends E.164, the disclosure shown and its version', () => {
  const r = buildPreferences({ ...base, smsOptIn: true, phone: '(704) 555-0142', shownDisclosure: SMS_DISCLOSURE });
  assert.equal(r.ok, true);
  assert.equal(r.payload.sms_opt_in, true);
  assert.equal(r.payload.phone, '+17045550142');
  assert.equal(r.payload.sms_consent_text, SMS_DISCLOSURE);
  assert.equal(r.payload.consent_version, CONSENT_VERSION);
});

test('name, company and email are required', () => {
  const r = buildPreferences({ ...base, fullName: ' ', companyName: '', email: 'nope' });
  assert.deepEqual(Object.keys(r.errors).sort(), ['companyName', 'email', 'fullName']);
});

test('toE164 matches the backend normalizer', () => {
  assert.equal(toE164('(971) 295-7521'), '+19712957521');
  assert.equal(toE164('19712957521'), '+19712957521');
  assert.equal(toE164('+44 20 7946 0958'), '+442079460958');
  assert.equal(toE164('0712345678'), null);
  assert.equal(toE164(''), null);
});

test('the SMS checkbox is unchecked by default and not required', () => {
  const tag = html.match(/<input[^>]*id="sms_opt_in"[^>]*>/)[0];
  assert.match(tag, /type="checkbox"/);
  assert.doesNotMatch(tag, /\bchecked\b/);
  assert.doesNotMatch(tag, /\brequired\b/);
});

test('the words next to the checkbox are exactly the stored disclosure', () => {
  const label = html.match(/<label for="sms_opt_in" id="sms-disclosure">([\s\S]*?)<\/label>/)[1];
  assert.equal(textOf(label), SMS_DISCLOSURE);
  assert.match(label, /href="\/terms\.html#sms"/);
  assert.match(label, /href="\/privacy\.html#sms"/);
});

test('the disclosure matches the backend copy (lotlogic-backend services/sms_consent.py)', () => {
  // Kept in step by hand; this pins the wording Twilio was told about.
  assert.ok(SMS_DISCLOSURE.startsWith('Yes, send me tow dispatch alerts by text message from LotLogic LLC at the mobile number above.'));
  assert.ok(SMS_DISCLOSURE.includes('(typically 0–10 per day)'));
  assert.ok(SMS_DISCLOSURE.includes('is not a condition of any agreement, partnership, or service with LotLogic'));
});

test('there is no Terms/Privacy "I agree" checkbox bundled with SMS consent', () => {
  const boxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) || [];
  assert.equal(boxes.length, 1);
  assert.doesNotMatch(html, /I agree/i);
});

test('Twilio 2026 wording: links named "Terms of Service" and "Privacy Policy" by the opt-in, and its opt-in data clause', () => {
  const optIn = html.match(/<fieldset class="da-channels">([\s\S]*?)<\/fieldset>/)[1];
  assert.ok(optIn.includes('<a href="/terms.html#sms">Terms of Service</a>'));
  assert.ok(optIn.includes('<a href="/privacy.html#sms">Privacy Policy</a>'));
  const privacy = readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
  assert.ok(privacy.includes("All the above categories exclude text messaging originator opt-in data and consent; this information won't be shared with any third parties."));
});

test('the no-SMS note is under the form', () => {
  assert.ok(html.includes(`<p class="da-note">${NO_SMS_NOTE}</p>`));
  assert.ok(html.indexOf('da-note') > html.indexOf('id="submit"'));
});

test('every page with a Privacy/Terms footer also links SMS Alerts', () => {
  const pages = readdirSync(ROOT).filter(f => f.endsWith('.html')).map(f => path.join(ROOT, f))
    .concat(readdirSync(path.join(ROOT, 'blog')).filter(f => f.endsWith('.html')).map(f => path.join(ROOT, 'blog', f)));
  const legal = '<a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a>';
  const withFooter = pages.filter(p => readFileSync(p, 'utf8').includes(legal));
  assert.ok(withFooter.length >= 12, `found ${withFooter.length}`);
  for (const p of withFooter) {
    assert.ok(readFileSync(p, 'utf8').includes(legal + '<a href="/dispatch-alerts.html">SMS Alerts</a>'), p);
  }
});

test('the dashboard toggle is off by default and shows the same disclosure', () => {
  const jsx = readFileSync(path.join(ROOT, 'src/pages/account/SmsAlertsSection.jsx'), 'utf8');
  assert.match(jsx, /useState\(false\)/);
  const p = jsx.match(/<p id="sms-alerts-disclosure"[^>]*>([\s\S]*?)<\/p>/)[1];
  assert.equal(textOf(p), SMS_DISCLOSURE);
});
