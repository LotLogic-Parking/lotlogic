import React from 'react';
import { portal } from '../lib/enforcement.js';
import { fmtETStamp } from '../lib/holdTime.js';

// A tow company's boot tow requests (owner, 2026-12-24: "we want marcus to get a link to respond to the open tow
// requests for the property for his account"). LotLogic's agent taps Dispatch tow on a boot; the tow company gets a
// text linking here (lotlogicparking.com/app?tab=boottows) and can also just reply YES. Each request: Confirm, then
// Send my location (the same ETA estimate as the text's link, boot-portal /tow-eta). Reads boot-portal /tow-requests.
const ETA_API = 'https://nzdkoouoaedbbccraoti.supabase.co/functions/v1/boot-portal/tow-eta';
const REFRESH_MS = 30_000;
const time = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '');

function locate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error("This phone can't share its location here. Call LotLogic with your ETA."));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy) }),
      () => reject(new Error('Location is off. Allow location for this site, then try again.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });
}

function TowRequest({ r, onChanged }) {
  const [busy, setBusy] = React.useState('');
  const [msg, setMsg] = React.useState(null); // {ok, text}
  const t = r.tow || {};
  const confirm = async () => {
    setBusy('confirm'); setMsg(null);
    try { const x = await portal('tow-confirm', { method: 'POST', body: { deployment_id: r.id } }); setMsg({ ok: true, text: x.message }); onChanged(); }
    catch (e) { setMsg({ ok: false, text: e.message }); } finally { setBusy(''); }
  };
  const sendEta = async () => {
    setBusy('eta'); setMsg(null);
    try {
      const pos = await locate();
      const res = await fetch(ETA_API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: r.eta_token, ...pos }) });
      const x = await res.json().catch(() => ({}));
      if (!res.ok || x.ok === false) throw new Error(x.message || "That didn't send. Call LotLogic with your ETA.");
      setMsg({ ok: true, text: `Sent. ETA about ${x.eta_minutes} min (around ${time(x.arrive_at)}).` }); onChanged();
    } catch (e) { setMsg({ ok: false, text: e.message }); } finally { setBusy(''); }
  };
  const cancelled = r.state === 'cancelled';
  return (
    <li className="ls-card" data-testid="boot-tow" style={{ listStyle: 'none', padding: 16, marginBottom: 12, opacity: cancelled ? 0.75 : 1 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span className="enf-mono" style={{ fontSize: 20, fontWeight: 700 }}>{r.plate}{r.plate_state ? ` ${r.plate_state}` : ''}</span>
        <span data-testid="boot-tow-state" style={{ fontSize: 13, fontWeight: 700, padding: '3px 10px', borderRadius: 999,
          background: cancelled ? '#eceff3' : t.confirmed_at ? '#e3f4ea' : '#fff3d6', color: cancelled ? '#4a5466' : t.confirmed_at ? '#14663a' : '#7a4b00' }}>
          {cancelled ? 'Cancelled: do not tow' : t.confirmed_at ? (t.eta?.minutes ? `Confirmed · ETA ${time(t.eta.arrive_at)}` : 'Confirmed') : 'Waiting for you'}
        </span>
      </div>
      <p style={{ margin: '6px 0 0' }}>{[r.vehicle, r.boot_number ? `boot No. ${r.boot_number}` : null].filter(Boolean).join(' · ') || '—'}</p>
      <p className="ls-note" style={{ margin: '4px 0 0' }}>
        {r.property}{r.address ? `, ${r.address}` : ''}
        {r.map_url && <> · <a href={r.map_url} target="_blank" rel="noreferrer">Map</a></>}
      </p>
      <p className="ls-note" style={{ margin: '4px 0 0' }}>Requested {t.at ? fmtETStamp(t.at) : '—'}{t.by ? ` by ${t.by}` : ''}</p>
      {!cancelled && (
        <div className="enf-actions" style={{ marginTop: 12 }}>
          {!t.confirmed_at && <button type="button" className="pq-btn pq-btn--primary" onClick={confirm} disabled={!!busy}>{busy === 'confirm' ? 'Confirming…' : 'Confirm tow'}</button>}
          {t.confirmed_at && r.eta_token && (
            <button type="button" className={`pq-btn${t.eta ? '' : ' pq-btn--primary'}`} onClick={sendEta} disabled={!!busy}>
              {busy === 'eta' ? 'Getting your location…' : t.eta ? 'Update my ETA' : 'Send my location for the ETA'}
            </button>
          )}
        </div>
      )}
      {msg && <p className={msg.ok ? 'enf-ok' : 'enf-err'} role="status" data-testid="boot-tow-msg">{msg.text}</p>}
    </li>
  );
}

export default function BootTowsPage() {
  const [list, setList] = React.useState(null);
  const [err, setErr] = React.useState('');
  const load = React.useCallback(async () => {
    try { const x = await portal('tow-requests'); setList(x.requests || []); setErr(''); } catch (e) { setErr(e.message); }
  }, []);
  React.useEffect(() => { load(); const id = setInterval(load, REFRESH_MS); return () => clearInterval(id); }, [load]);
  const open = (list || []).filter((r) => r.state === 'open');
  const cancelled = (list || []).filter((r) => r.state === 'cancelled');
  return (
    <div className="ls-page" data-testid="boot-tows-page" style={{ maxWidth: 640, margin: '0 auto', padding: 16 }}>
      <h2 className="ls-card-title" style={{ fontSize: 22 }}>Boot tows</h2>
      <p className="ls-note">Cars LotLogic booted that need a tow. Confirm, then send your location so the agent at the car has your ETA.</p>
      {err && <p className="enf-err" role="alert">{err}</p>}
      {list === null && !err && <p className="ls-note">Loading…</p>}
      {list && !open.length && <p className="ls-note" data-testid="boot-tows-empty">No open tow requests.</p>}
      <ul style={{ padding: 0 }}>{open.map((r) => <TowRequest key={r.id} r={r} onChanged={load} />)}</ul>
      {cancelled.length > 0 && (
        <>
          <h3 className="ls-card-title" style={{ marginTop: 24 }}>Cancelled</h3>
          <ul style={{ padding: 0 }}>{cancelled.map((r) => <TowRequest key={r.id} r={r} onChanged={load} />)}</ul>
        </>
      )}
    </div>
  );
}
