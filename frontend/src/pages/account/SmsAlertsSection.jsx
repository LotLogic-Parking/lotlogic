// "Text message alerts" — a tow partner's own SMS opt-in (Twilio toll-free verification,
// 2026-12-16). OFF by default; dashboard + email alerts are on either way. Turning it on
// stores a consent record (the disclosure shown, its version, time, IP, user agent) via
// PUT /partner/sms-alerts; turning it off stops texts. Staff cannot turn it on for a
// partner: the endpoint answers only a partner's own session. Hides itself on a 404
// (an owner, or a backend without the route yet).
import React from 'react';
import { apiFetch } from '../../lib/api.js';
import { useToast } from '../../ui/Toast.jsx';
import { CONSENT_VERSION, SMS_DISCLOSURE, buildPreferences, preferencesError, toE164 } from '../../shared/dispatchAlerts.js';

export function SmsAlertsSection() {
  const [state, setState] = React.useState(null); // {phone, sms_opt_in} | 'hidden'
  const [phone, setPhone] = React.useState('');
  const [optIn, setOptIn] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState('');
  const { addToast } = useToast();

  React.useEffect(() => {
    let live = true;
    apiFetch('/partner/sms-alerts')
      .then(s => { if (!live) return; setState(s); setPhone(s.phone || ''); setOptIn(!!s.sms_opt_in); })
      .catch(() => { if (live) setState('hidden'); });
    return () => { live = false; };
  }, []);

  if (state === null || state === 'hidden') return null;

  const dirty = optIn !== !!state.sms_opt_in || (optIn && toE164(phone) !== state.phone);

  async function save() {
    setErr('');
    // Same rule as the public page: the phone is required and checked only when opting in.
    const built = buildPreferences({ fullName: 'x', companyName: 'x', email: 'x@x.co', phone, smsOptIn: optIn, shownDisclosure: SMS_DISCLOSURE });
    if (!built.ok) { setErr(built.errors.phone || 'Check the mobile number.'); return; }
    setSaving(true);
    try {
      const out = await apiFetch('/partner/sms-alerts', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(optIn
          ? { phone: built.payload.phone, sms_opt_in: true, sms_consent_text: SMS_DISCLOSURE, consent_version: CONSENT_VERSION }
          : { phone: built.payload.phone, sms_opt_in: false }),
      });
      setState({ phone: out.phone, sms_opt_in: out.sms_opt_in });
      addToast(out.sms_opt_in ? 'Text message alerts on' : 'Text message alerts off', 'success');
    } catch (e) {
      const msg = preferencesError({ detail: e.code, name: e.name });
      setErr(msg);
      addToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-section">
      <div className="settings-section-title">Text message alerts</div>
      <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 10 }}>
        You get every alert in the dashboard and by email. Text messages are optional.
      </div>
      <label className="settings-row" style={{ alignItems: 'flex-start', gap: 12, cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={optIn}
          onChange={e => setOptIn(e.target.checked)}
          aria-describedby="sms-alerts-disclosure"
          style={{ width: 20, height: 20, marginTop: 2, flex: 'none' }}
        />
        <span className="settings-row-info">
          <span className="settings-row-label">Send me dispatch alerts by text</span>
        </span>
      </label>
      <div className="settings-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
        <label htmlFor="sms-alerts-phone" className="settings-row-label">Mobile number</label>
        <input
          id="sms-alerts-phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={phone}
          onChange={e => setPhone(e.target.value)}
          placeholder="(704) 555-0123"
          style={{ padding: '10px 12px', background: 'var(--bg-inset)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text-primary)', fontSize: 16, fontFamily: 'inherit' }}
        />
      </div>
      <p id="sms-alerts-disclosure" style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-muted)', margin: '8px 0 12px' }}>
        Yes, send me tow dispatch alerts by text message from LotLogic LLC at the mobile number above. Message frequency varies with violations at the properties I service (typically 0–10 per day). Message and data rates may apply. Reply HELP for help, STOP to opt out. Consent to receive texts is optional and is not a condition of any agreement, partnership, or service with LotLogic. See our <a href="/terms.html#sms" target="_blank" rel="noopener">Terms</a> and <a href="/privacy.html#sms" target="_blank" rel="noopener">Privacy Policy</a>.
      </p>
      {err && <div role="alert" style={{ color: 'var(--danger, #B91C1C)', fontSize: 13, marginBottom: 8 }}>{err}</div>}
      <button type="button" disabled={!dirty || saving} onClick={save}
        style={{ background: 'var(--accent)', color: 'var(--accent-ink)', border: 'none', borderRadius: 8, padding: '10px 18px', fontSize: 13, fontWeight: 700, cursor: saving ? 'wait' : 'pointer', fontFamily: 'inherit', opacity: (!dirty || saving) ? 0.55 : 1 }}>
        {saving ? 'Saving…' : 'Save text alerts'}
      </button>
    </div>
  );
}
