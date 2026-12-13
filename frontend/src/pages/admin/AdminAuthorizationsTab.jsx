import React, { useState, useEffect, useCallback } from 'react';
import QRCode from 'qrcode';
import { API, apiFetch, getSessionToken } from '../../lib/api.js';

// ── Admin Console → Authorizations ────────────────────────────────
// The signed authorizations behind the public /authorization page that the QR
// code on every booter's ID badge opens. Per property: what the public page
// shows today, the history, "add authorization" (with the contract file),
// and revoke.
// Backend: routers/authorizations.py (/admin/authorizations, platform admins).

const STATUS_STYLE = {
  active: { bg: 'rgba(63,164,91,.14)', fg: '#3FA45B', label: 'Active' },
  scheduled: { bg: 'rgba(37,99,235,.14)', fg: '#60A5FA', label: 'Scheduled' },
  expired: { bg: 'rgba(217,83,79,.12)', fg: '#D9534F', label: 'Expired' },
  revoked: { bg: 'rgba(148,163,184,.16)', fg: 'var(--text-faint)', label: 'Revoked' },
};

const inputStyle = { width: '100%', padding: '10px 12px', background: 'var(--bg-primary)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text-primary)', fontSize: 14 };
const labelStyle = { display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 };
const quietBtn = { background: 'transparent', color: 'var(--text-secondary)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer' };
const errorBox = { background: 'rgba(217,83,79,.12)', border: '1px solid #D9534F', color: '#D9534F', borderRadius: 8, padding: '10px 12px', fontSize: 13 };

const ERRORS = {
  authorized_by_name_required: 'Enter who signed the authorization.',
  effective_date_required: 'Enter the date it takes effect.',
  expires_before_effective: 'The end date is before the start date.',
  unsupported_file_type: 'Upload a PDF, JPG or PNG.',
  file_too_large: 'That file is over 15 MB.',
  empty_file: 'That file is empty.',
  upload_failed: 'The upload failed. Try again.',
  property_not_found: 'That property no longer exists.',
};

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function daysUntil(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - today) / 86400000);
}

// Printed on badges, so it is the production address whatever host the admin
// opened the console on (a preview URL must never end up on an ID card).
const BADGE_URL = 'https://lotlogicparking.com/authorization';
function badgeUrl() {
  return BADGE_URL;
}

// Fetch a contract with the admin's session and open it in a new tab.
async function openContract(authId) {
  const win = window.open('', '_blank');
  try {
    const r = await fetch(`${API}/admin/authorizations/${authId}/contract`, { headers: { Authorization: `Bearer ${getSessionToken()}` } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const url = URL.createObjectURL(await r.blob());
    if (win) win.location = url; else window.location = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    if (win) win.close();
    alert('Could not open the contract: ' + err.message);
  }
}

function BadgeQrCard() {
  const [png, setPng] = useState('');
  const url = badgeUrl();
  useEffect(() => {
    QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 1024 }).then(setPng).catch(() => setPng(''));
  }, [url]);
  return (
    <div style={{ display: 'flex', gap: 16, alignItems: 'center', border: '1px solid var(--border)', borderRadius: 12, padding: 16, background: 'var(--bg-card)', marginBottom: 16 }}>
      {png ? <img src={png} alt="Badge QR code" width={96} height={96} style={{ background: '#fff', borderRadius: 8, flex: '0 0 auto' }} /> : null}
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}>Badge QR code</div>
        <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 4, lineHeight: 1.5 }}>
          One code for every booter ID. It opens <span style={{ fontFamily: 'ui-monospace, monospace', color: 'var(--text-secondary)' }}>{url}</span>, a searchable list of every property below with an active authorization.
        </div>
        {png ? <a href={png} download="lotlogic-badge-qr.png" style={{ ...quietBtn, display: 'inline-block', marginTop: 10, textDecoration: 'none' }}>Download PNG</a> : null}
      </div>
    </div>
  );
}

function AddAuthorizationForm({ property, onDone }) {
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [company, setCompany] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    if (!name.trim() || !start || !file) { setError('Signer name, start date and the contract file are required.'); return; }
    setBusy(true); setError('');
    const fd = new FormData();
    fd.append('property_id', property.id);
    fd.append('authorized_by_name', name.trim());
    fd.append('effective_date', start);
    if (title.trim()) fd.append('authorized_by_title', title.trim());
    if (company.trim()) fd.append('authorizing_company', company.trim());
    if (end) fd.append('expires_on', end);
    if (notes.trim()) fd.append('notes', notes.trim());
    fd.append('file', file);
    try {
      await apiFetch('/admin/authorizations', { method: 'POST', body: fd });
      onDone();
    } catch (err) {
      if (err.status !== 401) setError(ERRORS[err.code] || err.message);
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} style={{ marginTop: 12, padding: 14, border: '1px dashed var(--border)', borderRadius: 10, background: 'var(--bg-primary)' }}>
      <div className="admin-form-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div><label style={labelStyle}>Signed by</label><input style={inputStyle} value={name} onChange={e => setName(e.target.value)} placeholder="Pat Lee" /></div>
        <div><label style={labelStyle}>Their title</label><input style={inputStyle} value={title} onChange={e => setTitle(e.target.value)} placeholder="Property Manager" /></div>
        <div style={{ gridColumn: '1 / -1' }}><label style={labelStyle}>On behalf of (owner or management company)</label><input style={inputStyle} value={company} onChange={e => setCompany(e.target.value)} placeholder="Maple Property Management" /></div>
        <div><label style={labelStyle}>In effect from</label><input style={inputStyle} type="date" value={start} onChange={e => setStart(e.target.value)} /></div>
        <div><label style={labelStyle}>Valid through (blank = until terminated)</label><input style={inputStyle} type="date" value={end} onChange={e => setEnd(e.target.value)} /></div>
        <div style={{ gridColumn: '1 / -1' }}>
          <label style={labelStyle}>Contract shown to the public (PDF, JPG or PNG; redact pricing first)</label>
          <input style={inputStyle} type="file" accept="application/pdf,image/jpeg,image/png" onChange={e => setFile(e.target.files?.[0] || null)} />
        </div>
        <div style={{ gridColumn: '1 / -1' }}><label style={labelStyle}>Internal notes (never shown publicly)</label><input style={inputStyle} value={notes} onChange={e => setNotes(e.target.value)} /></div>
      </div>
      {error && <div style={{ ...errorBox, marginTop: 12 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <button type="submit" disabled={busy} style={{ padding: '10px 18px', background: 'var(--accent)', color: '#1a1a1a', border: 'none', borderRadius: 999, fontWeight: 700, fontSize: 13, cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.5 : 1 }}>{busy ? 'Uploading…' : 'Save authorization'}</button>
        <button type="button" onClick={() => onDone(true)} style={quietBtn}>Cancel</button>
      </div>
    </form>
  );
}

function PropertyRow({ property, first, onChanged }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const inForce = property.authorizations.find(a => a.id === property.in_force_id);

  let summary;
  if (inForce) {
    const left = inForce.expires_on ? daysUntil(inForce.expires_on) : null;
    const warn = left != null && left <= 30;
    summary = <span style={{ color: warn ? '#E0A030' : '#3FA45B', fontWeight: 700 }}>{inForce.expires_on ? (warn ? `Expires in ${left} day${left === 1 ? '' : 's'}` : `Authorized through ${fmtDate(inForce.expires_on)}`) : 'Authorized until terminated'}</span>;
  } else {
    const scheduled = property.authorizations.find(a => a.status === 'scheduled');
    summary = scheduled
      ? <span style={{ color: '#60A5FA', fontWeight: 700 }}>Starts {fmtDate(scheduled.effective_date)}</span>
      : <span style={{ color: '#D9534F', fontWeight: 700 }}>Not on the public page</span>;
  }

  async function revoke(a) {
    if (!window.confirm(`Revoke the authorization signed by ${a.authorized_by_name}? It comes off the public page immediately.`)) return;
    setBusy(a.id); setError('');
    try { await apiFetch(`/admin/authorizations/${a.id}/revoke`, { method: 'POST' }); onChanged(); }
    catch (err) { if (err.status !== 401) setError(err.message); }
    finally { setBusy(''); }
  }

  return (
    <div style={{ borderTop: first ? 'none' : '1px solid var(--border-subtle)' }}>
      <button type="button" onClick={() => setOpen(o => !o)} style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'center', padding: '14px 16px', background: 'transparent', border: 'none', textAlign: 'left', cursor: 'pointer', color: 'inherit' }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, color: 'var(--text-primary)', fontSize: 14 }}>{property.name}</div>
          <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 2 }}>{property.address || '—'}</div>
        </div>
        <div style={{ fontSize: 12, textAlign: 'right' }}>{summary}</div>
      </button>
      {open && (
        <div style={{ padding: '0 16px 16px' }}>
          {property.authorizations.length ? property.authorizations.map(a => {
            const st = STATUS_STYLE[a.status] || STATUS_STYLE.revoked;
            return (
              <div key={a.id} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'center', padding: '10px 0', borderTop: '1px solid var(--border-subtle)' }}>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.05em', padding: '2px 8px', borderRadius: 6, background: st.bg, color: st.fg, marginRight: 8 }}>{a.id === property.in_force_id ? 'On public page' : st.label}</span>
                  <strong style={{ color: 'var(--text-primary)' }}>{a.authorized_by_name}</strong>{a.authorized_by_title ? `, ${a.authorized_by_title}` : ''}{a.authorizing_company ? ` · ${a.authorizing_company}` : ''}
                  <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>
                    {fmtDate(a.effective_date)} → {a.expires_on ? fmtDate(a.expires_on) : 'until terminated'}
                    {a.created_by ? ` · added by ${a.created_by}` : ''}
                    {a.revoked_at ? ` · revoked by ${a.revoked_by || '—'}` : ''}
                  </div>
                  {a.notes ? <div style={{ fontSize: 12, color: 'var(--text-faint)', fontStyle: 'italic' }}>{a.notes}</div> : null}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" style={quietBtn} onClick={() => openContract(a.id)}>View</button>
                  {a.status !== 'revoked' && <button type="button" style={{ ...quietBtn, color: '#D9534F' }} disabled={busy === a.id} onClick={() => revoke(a)}>Revoke</button>}
                </div>
              </div>
            );
          }) : <div style={{ fontSize: 13, color: 'var(--text-faint)', padding: '6px 0 10px' }}>No authorization on file yet.</div>}
          {error && <div style={{ ...errorBox, marginTop: 10 }}>{error}</div>}
          {adding
            ? <AddAuthorizationForm property={property} onDone={cancelled => { setAdding(false); if (!cancelled) onChanged(); }} />
            : (
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <button type="button" onClick={() => setAdding(true)} style={{ ...quietBtn, color: 'var(--text-primary)' }}>+ Add authorization</button>
                <a href={`/authorization/${property.id}`} target="_blank" rel="noopener" style={{ ...quietBtn, textDecoration: 'none' }}>Open public page</a>
              </div>
            )}
        </div>
      )}
    </div>
  );
}

export function AdminAuthorizationsTab() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      const data = await apiFetch('/admin/authorizations');
      setRows(data?.properties || []);
    } catch (err) { if (err.status !== 401) { setError(err.message); setRows([]); } }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (rows === null && !error) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-faint)', fontSize: 13 }}>Loading authorizations…</div>;
  const covered = (rows || []).filter(p => p.in_force_id).length;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div className="section-title" style={{ fontSize: 20 }}>Authorizations{rows && rows.length ? ` · ${covered} of ${rows.length} covered` : ''}</div>
        <button onClick={load} style={quietBtn}>Refresh</button>
      </div>
      <BadgeQrCard />
      {error && <div style={{ ...errorBox, marginBottom: 12 }}>{error}</div>}
      {rows && rows.length ? (
        <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', background: 'var(--bg-card)' }}>
          {rows.map((p, i) => <PropertyRow key={p.id} property={p} first={i === 0} onChanged={load} />)}
        </div>
      ) : (!error && <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-faint)', fontSize: 13, border: '1px solid var(--border)', borderRadius: 12 }}>No properties yet.</div>)}
    </div>
  );
}

export default AdminAuthorizationsTab;
