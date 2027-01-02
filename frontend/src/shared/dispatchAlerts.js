// Dispatch Alert Preferences — the rules behind /dispatch-alerts.html and the dashboard's
// "Text message alerts" toggle. Pure functions, so `npm test` can pin them.
//
// Twilio toll-free verification (rejected 2026-12-15, code 30513) needs an SMS opt-in that
// the partner chooses: an unchecked, optional checkbox, kept apart from any agreement or
// Terms acceptance. Every partner gets alerts in the dashboard and by email either way.
//
// The disclosure below must stay word-for-word equal to DISCLOSURES[CONSENT_VERSION] in
// lotlogic-backend/services/sms_consent.py: the backend refuses an opt-in whose text does
// not match (400 consent_text_mismatch). A new wording needs a new version in both places.

export const CONSENT_VERSION = '2026-12-16';

export const SMS_DISCLOSURE =
  'Yes, send me tow dispatch alerts by text message from LotLogic LLC at the mobile ' +
  'number above. Message frequency varies with violations at the properties I service ' +
  '(typically 0–10 per day). Message and data rates may apply. Reply HELP for help, STOP ' +
  'to opt out. Consent to receive texts is optional and is not a condition of any ' +
  'agreement, partnership, or service with LotLogic. See our Terms and Privacy Policy.';

export const NO_SMS_NOTE =
  'You can receive all alerts in the dashboard and by email without opting in to text messages.';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function squash(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

/** A US mobile number as E.164 ('(971) 295-7521' -> '+19712957521'), or null. Mirrors
 *  sms_consent.normalize_e164 in the backend. */
export function toE164(raw) {
  const s = String(raw ?? '').trim();
  const d = s.replace(/\D/g, '');
  if (d.length === 10 && /[2-9]/.test(d[0])) return '+1' + d;
  if (d.length === 11 && d[0] === '1' && /[2-9]/.test(d[1])) return '+' + d;
  if (s.startsWith('+') && d.length >= 11 && d.length <= 15 && d[0] !== '0') return '+' + d;
  return null;
}

/**
 * Check the form and build the request body.
 *
 * @param {{fullName, companyName, email, phone, smsOptIn, shownDisclosure}} f
 *   shownDisclosure is the text actually rendered next to the checkbox.
 * @returns {{ok: true, payload: object} | {ok: false, errors: Record<string,string>}}
 *
 * The phone is required and validated only when the SMS box is checked.
 */
export function buildPreferences(f) {
  const errors = {};
  const fullName = squash(f.fullName);
  const companyName = squash(f.companyName);
  const email = squash(f.email).toLowerCase();
  const smsOptIn = f.smsOptIn === true;
  const phoneRaw = squash(f.phone);

  if (!fullName) errors.fullName = 'Enter your full name.';
  if (!companyName) errors.companyName = 'Enter your company name.';
  if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address.';

  let phone = null;
  if (smsOptIn) {
    if (!phoneRaw) errors.phone = 'Enter a mobile number to get text alerts, or uncheck the text message box.';
    else if (!(phone = toE164(phoneRaw))) errors.phone = 'Enter a 10-digit US mobile number.';
  } else {
    phone = toE164(phoneRaw); // kept only if it parses; never an error when unchecked
  }

  if (Object.keys(errors).length) return { ok: false, errors };

  const payload = {
    full_name: fullName,
    company_name: companyName,
    email,
    phone,
    sms_opt_in: smsOptIn,
  };
  if (smsOptIn) {
    payload.sms_consent_text = squash(f.shownDisclosure ?? SMS_DISCLOSURE);
    payload.consent_version = CONSENT_VERSION;
  }
  return { ok: true, payload };
}

/** The sentence shown after a successful submit. */
export function confirmationMessage(result) {
  if (result && result.sms_opt_in) {
    return "You're set. Alerts will reach you in the LotLogic dashboard, by email, and by text " +
      'message. We just sent a confirmation text; reply STOP at any time to opt out.';
  }
  return "You're set. Alerts will reach you in the LotLogic dashboard and by email. " +
    'You have not opted in to text messages.';
}

/** Backend error code -> sentence. */
export function preferencesError(err) {
  const code = (err && (err.detail || err.message)) || '';
  if (typeof code === 'string' && code.startsWith('recaptcha:')) return 'Please try again — the automated-access check failed.';
  return ({
    phone_required_for_sms: 'Enter a mobile number to get text alerts, or uncheck the text message box.',
    phone_invalid: 'Enter a 10-digit US mobile number.',
    consent_text_mismatch: 'This page is out of date. Reload it and try again.',
    rate_limited: 'Too many tries. Please wait a few minutes and try again.',
    name_required: 'Enter your full name.',
    company_required: 'Enter your company name.',
  })[code] || (err && err.name === 'AbortError'
    ? 'The request timed out. Please try again.'
    : 'Something went wrong. Please try again, or email gabriel@lotlogicparking.com.');
}
