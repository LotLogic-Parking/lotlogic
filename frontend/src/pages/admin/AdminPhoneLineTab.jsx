import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../../lib/api.js';

// ── Phone line (backend routers/phone_line.py) ─────────────────────
// Who LotLogic's main number rings, for how long, and where voicemails go.
// A call rings every number at once; nobody takes it → greeting → voicemail,
// emailed with the recording attached.

const inputStyle = { width: '100%', padding: '11px 13px', background: 'var(--bg-primary)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text-primary)', fontSize: 14 };
const labelStyle = { display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 };
const hintStyle = { fontSize: 12, color: 'var(--text-faint)', margin: '6px 0 0', lineHeight: 1.5 };
const smallBtn = { background: 'transparent', color: 'var(--text-faint)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer' };

export function formatPhone(e164) {
  const d = String(e164 || '').replace(/\D/g, '');
  const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : (e164 || '');
}

function ListEditor({ label, hint, values, onChange, placeholder, type, max }) {
  const rows = values.length ? values : [''];
  const set = (i, v) => onChange(rows.map((x, j) => (j === i ? v : x)));
  const remove = i => onChange(rows.filter((_, j) => j !== i));
  return (
    <div style={{ marginBottom: 18 }}>
      <label style={labelStyle}>{label}</label>
      {rows.map((v, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          <input style={inputStyle} type={type} value={v} placeholder={placeholder} onChange={e => set(i, e.target.value)} />
          {rows.length > 1 && <button type="button" onClick={() => remove(i)} style={smallBtn} aria-label={`Remove ${label}`}>Remove</button>}
        </div>
      ))}
      {rows.length < max && <button type="button" onClick={() => onChange([...rows, ''])} style={smallBtn}>+ Add</button>}
      {hint && <p style={hintStyle}>{hint}</p>}
    </div>
  );
}

export function AdminPhoneLineTab() {
  const [form, setForm] = useState(null);
  const [meta, setMeta] = useState({});
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await apiFetch('/admin/phone-line');
      setForm({
        ring_numbers: (d.ring_numbers || []).map(formatPhone),
        ring_seconds: d.ring_seconds ?? 20,
        screen_calls: d.screen_calls !== false,
        greeting: d.greeting || '',
        voicemail_emails: d.voicemail_emails || [],
      });
      setMeta({ phone_number: d.phone_number, updated_at: d.updated_at, updated_by: d.updated_by });
    } catch (err) { if (err.status !== 401) setError(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const patch = p => { setSaved(false); setForm(f => ({ ...f, ...p })); };

  async function save(e) {
    e.preventDefault();
    setBusy(true); setError(''); setSaved(false);
    const body = {
      ring_numbers: form.ring_numbers.map(s => s.trim()).filter(Boolean),
      ring_seconds: Number(form.ring_seconds) || 20,
      screen_calls: form.screen_calls,
      greeting: form.greeting,
      voicemail_emails: form.voicemail_emails.map(s => s.trim()).filter(Boolean),
    };
    try {
      await apiFetch('/admin/phone-line', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      await load();
      setSaved(true);
    } catch (err) { if (err.status !== 401) setError(err.message); } finally { setBusy(false); }
  }

  if (!form && !error) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-faint)', fontSize: 13 }}>Loading phone line…</div>;
  const noEmails = form && !form.voicemail_emails.some(s => s.trim());
  return (
    <div>
      <div className="section-title" style={{ fontSize: 20, marginBottom: 4 }}>Phone line</div>
      <p style={{ ...hintStyle, marginBottom: 14 }}>
        Calls to {meta.phone_number ? formatPhone(meta.phone_number) : 'the LotLogic number'} ring every phone below at the same time. If nobody takes the call, the caller hears the greeting and leaves a voicemail, which is emailed with the recording attached.
      </p>
      {error && <div style={{ background: 'rgba(217,83,79,.12)', border: '1px solid #D9534F', color: '#D9534F', borderRadius: 8, padding: '10px 12px', fontSize: 13, marginBottom: 12 }}>{error}</div>}
      {form && (
        <form onSubmit={save} style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 20, background: 'var(--bg-card)' }}>
          <ListEditor label="Ring these phones" type="tel" max={5} placeholder="(704) 555-0123"
            values={form.ring_numbers} onChange={v => patch({ ring_numbers: v })}
            hint="Leave empty to send every call straight to voicemail." />

          <div style={{ marginBottom: 18 }}>
            <label style={labelStyle}>Ring for</label>
            <select style={inputStyle} value={form.ring_seconds} onChange={e => patch({ ring_seconds: Number(e.target.value) })}>
              {[10, 15, 20, 25, 30, 45, 60].map(s => <option key={s} value={s}>{s} seconds</option>)}
            </select>
            <p style={hintStyle}>Keep this shorter than your cell's own voicemail (usually about 25 seconds).</p>
          </div>

          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', fontSize: 14, color: 'var(--text-primary)', marginBottom: 18 }}>
            <input type="checkbox" checked={form.screen_calls} onChange={e => patch({ screen_calls: e.target.checked })} style={{ marginTop: 3 }} />
            <span>Ask me to press 1 to take a call
              <span style={{ display: 'block', ...hintStyle, marginTop: 2 }}>Recommended. Without it, a call your cell's voicemail picks up stays on your cell instead of coming to this inbox.</span>
            </span>
          </label>

          <div style={{ marginBottom: 18 }}>
            <label style={labelStyle}>Voicemail greeting</label>
            <textarea style={{ ...inputStyle, minHeight: 90, resize: 'vertical', fontFamily: 'inherit' }} maxLength={600}
              value={form.greeting} onChange={e => patch({ greeting: e.target.value })} />
            <p style={hintStyle}>Read aloud by a computer voice before the beep.</p>
          </div>

          <ListEditor label="Email voicemails to" type="email" max={10} placeholder="name@lotlogicparking.com"
            values={form.voicemail_emails} onChange={v => patch({ voicemail_emails: v })} />
          {noEmails && <p style={{ ...hintStyle, color: '#D9534F', marginTop: -10, marginBottom: 14 }}>With no address, voicemails are recorded but nobody is told.</p>}

          <button type="submit" disabled={busy} style={{ width: '100%', padding: '13px', background: 'var(--accent)', color: '#1a1a1a', border: 'none', borderRadius: 999, fontWeight: 700, fontSize: 15, cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.5 : 1 }}>
            {busy ? 'Saving…' : 'Save'}
          </button>
          {saved && <div style={{ color: '#3FA45B', fontWeight: 700, fontSize: 13, marginTop: 10, textAlign: 'center' }}>✓ Saved. The next call uses these settings.</div>}
          {meta.updated_at && <p style={{ ...hintStyle, textAlign: 'center' }}>Last changed {new Date(meta.updated_at).toLocaleString()}{meta.updated_by ? ` by ${meta.updated_by}` : ''}</p>}
        </form>
      )}
    </div>
  );
}

export default AdminPhoneLineTab;
