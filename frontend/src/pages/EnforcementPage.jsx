import React from 'react';
import QRCode from 'qrcode';
import {
  addressMapUrl, AGENT_ROLES, agentBody, agentCoverage, agentRoleLabel, agentStatus, ago, dataUrlToBlob, deploymentLabel,
  isNoMoney, mapUrl, money, moneySplit, paymentFlags, placeLine, portal, shrinkPhoto, uploadPlacementFile,
} from '../lib/enforcement.js';
import {
  agentCardReleaseText, applyPlateRead, attestation, BOOT_NUMBER_MAX, bootNo, bootPauseNotice, cardMissing, cashMissing,
  cashReleaseText, cleanBootNumber, readSquareReturn, SQUARE_PENDING_KEY, SQUARE_PENDING_MAX_MS, SQUARE_RETURN_KEY, squareChargeUrl,
  dollarsToCents, editPlacement, lockBody, newPlacement, normPlate, onCar, payPageFor, PLACEMENT_PHOTO, PLATE_PHOTO,
  placementActions, placementCounts, placementMissing, placementNotices, placementStatus, signMissing, signPlacement,
  sortPlacements, vehicleLine, hhmmNow, removalBody, removalMissing, placementFromCheck,
} from '../agent/logic.js';
import { fmtETStamp } from '../lib/holdTime.js';
import { memberPhone } from '../lib/partnerTeam.js';
import { telHref } from '../lib/permitsQueue.js';
import { PauseIcon } from './office/PauseBanners.jsx';
import BootRequestsSection from './enforcement/BootRequestsSection.jsx';
import PlateCheckFlow from './enforcement/PlateCheckFlow.jsx';
import { lazyPage } from '../lib/lazyPage.js';
import { loadCameras } from '../lib/cameras.js';

// An agent's way to a property's live cameras (Owner, 2026-12-15: agents keep camera access).
const LiveCameras = lazyPage(() => import('./LiveCameras.jsx'));

// ── Enforcement ──────────────────────────────────────────────
// LotLogic's keyed boots: ordinary numbered boots and their keys, with no
// electronics and no registry (docs/keyed-boots.md): the record is each
// placement. LotLogic's two admins see every placement, the agents, the payments
// a LotLogic boot agent sees their company's placements
// and the properties they cover (lib/enforcement.js says how each is scoped).
// Booting a car is one page and a signature (agent/logic.js holds its rules).
// Everything goes through the boot-portal edge function, which records what the
// agent did: nothing here talks to a boot. Boot requests (asking a property
// office about one car) are the backend's `/boot-approvals*` routes instead:
// enforcement/BootRequestsSection.jsx.

const REFRESH_MS = 15000;
const stamp = (iso) => (iso ? fmtETStamp(iso) : '—');
const STATUS_TONE = { on: 'info', done: 'ok', grey: 'muted' };

function Chip({ tone = 'muted', children }) {
  return <span className={`enf-chip enf-chip--${tone}`}>{children}</span>;
}

function Notice({ n }) {
  return (
    <div className={`enf-notice enf-notice--${n.tone}`} data-testid="notice">
      <div><b>{n.title}</b>{n.text ? <span>{n.text}</span> : null}</div>
    </div>
  );
}

function getPosition() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy_m: Math.round(p.coords.accuracy) }),
      () => resolve({}),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  });
}

// ── signature pad ─────────────────────────────────────────────
// The signature is a PNG data URL on the placement. When an edit clears it
// (agent/logic.js editPlacement), the pad clears and says why.
function SignaturePad({ value, onSign, hint }) {
  const ref = React.useRef(null);
  const pen = React.useRef({ drawing: false, last: null, strokes: 0 });
  React.useEffect(() => {
    const c = ref.current; if (!c) return;
    const r = c.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1;
    c.width = Math.max(1, Math.round(r.width * dpr)); c.height = Math.max(1, Math.round(r.height * dpr));
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0F172A';
    if (value) { const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0, r.width, r.height); img.src = value; }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    if (value) return;
    const c = ref.current; if (!c) return;
    c.getContext('2d').clearRect(0, 0, c.width, c.height);
    pen.current.strokes = 0;
  }, [value]);
  const pt = (e) => { const b = ref.current.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const down = (e) => { pen.current.drawing = true; pen.current.last = pt(e); e.currentTarget.setPointerCapture?.(e.pointerId); };
  const move = (e) => {
    if (!pen.current.drawing) return;
    const ctx = ref.current.getContext('2d'); const p = pt(e); const l = pen.current.last;
    ctx.beginPath(); ctx.moveTo(l[0], l[1]); ctx.lineTo(p[0], p[1]); ctx.stroke();
    pen.current.last = p; pen.current.strokes += 1;
  };
  const up = () => {
    if (!pen.current.drawing) return;
    pen.current.drawing = false;
    if (pen.current.strokes < 3) return; // a tap is not a signature
    onSign(ref.current.toDataURL('image/png'));
  };
  return (
    <div className="enf-sig">
      <div className="enf-sig-pad">
        <canvas ref={ref} className="enf-sig-canvas" data-testid="sig-pad" aria-label="Signature pad. Sign with your finger."
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        {!value && <div className="enf-sig-hint" data-testid="sig-hint">{hint}</div>}
      </div>
      <div className="enf-sig-meta">
        <span>Sign with your finger</span>
        <span className={value ? 'enf-ok' : ''} data-testid="sig-state">{value ? 'Signed' : 'Not signed'}</span>
      </div>
      <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={() => onSign(null)} disabled={!value}>Clear signature</button>
    </div>
  );
}

// ── boot a car: one page, then sign ───────────────────────────
// Owner, 2026-12-18: the property, then the agent fits the boot and puts the sticker on the window, takes two photos on
// this page (the plate; the boot on the car with the sticker), submits, and signs to confirm. The plate, its state and
// the car are read from the plate photo (boot-portal read-plate), so the agent types only what the reader missed.
// Keyed boots are not registered (docs/keyed-boots.md): the boot is on the car as soon as boot-portal accepts it, and
// the agent lands on the new placement.
const LAST_PROPERTY = 'lotlogic_boot_property';

function PhotoField({ testid, photo, preview, uploading, onFile }) {
  return (
    <label className={`pq-field enf-shot${preview ? ' is-filled' : ''}`}>
      <span className="pq-label">{photo.label}</span>
      {preview
        ? <span className="enf-shot-img"><img src={preview} alt="" /><span className="enf-ok">Photo added ✓ · tap to change</span></span>
        : <span className="enf-muted">{uploading ? 'Uploading…' : `${photo.hint}. Take one or pick it from your photos.`}</span>}
      {/* No capture attribute (owner, 2026-12-21): the phone offers the camera or the photo library, so an agent can
          fill the form from photos already taken on the lot. */}
      <input type="file" accept="image/*" data-testid={testid} disabled={uploading}
        aria-label={`Photo: ${photo.label}`} onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
  );
}

// `start` is a plate check's hand-off (enforcement/PlateCheckFlow.jsx): the property, the plate photo and its read.
function PlaceFlow({ properties, pausesUnknown = false, me, start = null, onExit, onChanged }) {
  const [f, setF] = React.useState(() => ({ ...(start ? placementFromCheck(start) : newPlacement()), signed_name: me?.name || '' }));
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [uploading, setUploading] = React.useState({ plate: false, lock: false });
  const [reading, setReading] = React.useState(start?.plate_photo_path ? 'read' : '');   // '' | 'reading' | 'read' | 'unread'

  // Start on the agent's only property, else the one they last booted at.
  React.useEffect(() => {
    if (f.property_id || !properties.length) return;
    let last = '';
    try { last = localStorage.getItem(LAST_PROPERTY) || ''; } catch { /* private mode */ }
    const pick = properties.length === 1 ? properties[0].id : properties.find(p => p.id === last)?.id;
    if (pick) setF(p => (p.property_id ? p : { ...p, property_id: pick }));
  }, [properties, f.property_id]);

  const prop = properties.find(p => p.id === f.property_id);
  const number = cleanBootNumber(f.boot_number);
  const pauseNote = bootPauseNotice(prop, pausesUnknown);
  const signing = f.stage === 'sign';
  const missing = signing ? signMissing(f) : placementMissing(f, { properties });
  const set = (key) => (e) => setF(prev => editPlacement(prev, key, e.target.value));
  const top = () => window.scrollTo(0, 0);

  const photo = async (file, kind) => {
    if (!file) return;
    setUploading(u => ({ ...u, [kind]: true })); setError('');
    try {
      const path = await uploadPlacementFile(kind === 'plate' ? await shrinkPhoto(file) : file, kind);
      const preview = URL.createObjectURL(file);
      if (kind === 'lock') { setF(p => ({ ...editPlacement(p, 'photo_path', path), photo_preview: preview })); return; }
      setF(p => ({ ...editPlacement(p, 'plate_photo_path', path), plate_photo_preview: preview }));
      setReading('reading');
      let read = null;
      try { read = (await portal('read-plate', { method: 'POST', body: { photo_path: path } })).read; } catch { /* the agent types it */ }
      setF(p => applyPlateRead(p, read));
      setReading(read?.plate ? 'read' : 'unread');
    } catch (x) { setError(x.message); } finally { setUploading(u => ({ ...u, [kind]: false })); }
  };

  const submit = () => {
    if (missing.length || busy) return;
    setF(p => ({ ...p, stage: 'sign' })); setError(''); top();
  };
  const place = async () => {
    if (missing.length || busy) return;
    setBusy(true); setError('');
    try {
      const [sigPath, pos] = await Promise.all([uploadPlacementFile(dataUrlToBlob(f.signature), 'signature'), getPosition()]);
      const r = await portal('lock', { method: 'POST', body: lockBody(f, sigPath, pos) });
      try { localStorage.setItem(LAST_PROPERTY, f.property_id); } catch { /* private mode */ }
      onChanged();
      onExit(r.deployment_id || null);
    } catch (x) {
      setError(x.message || 'Could not record the boot.'); // already booted, paused property, no fee: as the server says it
      setBusy(false); top();
    }
  };

  const pause = (
    <>
      {pauseNote?.kind === 'paused' && (
        <div className="ot-pause is-active is-compact" role="status" data-testid="place-pause">
          <PauseIcon size={18} />
          <p className="ot-pause-text"><span className="ot-pause-title">{pauseNote.text}</span></p>
        </div>
      )}
      {pauseNote?.kind === 'unknown' && <p className="enf-muted" role="status" data-testid="place-pause">{pauseNote.text}</p>}
    </>
  );
  const errorBox = error && <div className="enf-notice enf-notice--ready" role="alert" data-testid="place-error"><div><b>Not done</b><span>{error}</span></div></div>;
  const foot = (button) => (
    <div className="enf-place-foot">
      <p className="enf-muted" data-testid="place-missing">{missing.length ? `Still needed: ${missing.join(', ')}` : ''}</p>
      <div className="enf-actions">{button}</div>
    </div>
  );

  if (signing) {
    return (
      <div className="enf-place enf-form" data-testid="place-sign">
        <button type="button" className="enf-back" onClick={() => { setF(p => ({ ...p, stage: 'form' })); setError(''); top(); }}>‹ Back to the photos</button>
        <h3 className="enf-place-title">Sign to confirm</h3>
        {pause}
        <dl className="enf-facts">
          <div><dt>Property</dt><dd>{prop?.name || '—'}</dd></div>
          <div><dt>Plate</dt><dd className="enf-mono">{normPlate(f.plate)} {String(f.plate_state).toUpperCase()}</dd></div>
          <div><dt>Vehicle</dt><dd>{vehicleLine(f) || '—'}</dd></div>
          {number && <div><dt>Boot number</dt><dd>{number}</dd></div>}
        </dl>
        <div className="enf-photos">
          {f.plate_photo_preview && <img src={f.plate_photo_preview} alt={`Plate ${normPlate(f.plate)}`} />}
          {f.photo_preview && <img src={f.photo_preview} alt={`Boot on ${normPlate(f.plate)}`} />}
        </div>
        <p className="enf-attest" data-testid="attestation">{attestation(f.signed_name.trim(), number, f.plate, f.plate_state, f.signed_at || new Date())}</p>
        {!me?.name && <label className="pq-field"><span className="pq-label">Full name</span><input value={f.signed_name} onChange={set('signed_name')} autoComplete="name" /></label>}
        <SignaturePad value={f.signature} onSign={(png) => setF(p => signPlacement(p, png))}
          hint={f.resign ? 'You changed the details, so please sign again' : `Sign here${me?.name ? `, ${me.name}` : ''}`} />
        {errorBox}
        {foot(
          <button type="button" className="pq-btn pq-btn--primary" onClick={place} disabled={missing.length > 0 || busy}>
            {busy ? 'Saving…' : 'Sign and place'}
          </button>,
        )}
      </div>
    );
  }

  return (
    <div className="enf-place enf-form" data-testid="place-form">
      <button type="button" className="enf-back" onClick={() => onExit(null)}>‹ Boots on cars</button>
      <h3 className="enf-place-title">Boot a car</h3>
      {properties.length
        ? (
          <label className="pq-field"><span className="pq-label">Property</span>
            <select value={f.property_id} onChange={set('property_id')} aria-label="Property">
              <option value="">Select property</option>
              {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )
        : <p className="enf-warn">No properties are live yet.</p>}
      {pause}
      <p className="enf-muted">Put the boot on and the sticker on the window, then take the two photos.</p>
      <PhotoField testid="place-plate-photo" photo={PLATE_PHOTO} preview={f.plate_photo_preview} uploading={uploading.plate}
        onFile={(file) => photo(file, 'plate')} />
      {f.plate_photo_path && (
        <div className="enf-form-grid" data-testid="place-plate">
          <p className="enf-muted enf-form-wide" role="status" data-testid="place-plate-read">
            {reading === 'reading' ? 'Reading the plate…'
              : reading === 'unread' ? "Couldn't read the plate. Type it, or retake the photo."
                : `Read from the photo${vehicleLine(f) ? `: ${vehicleLine(f)}` : ''}. Fix the plate if it's wrong.`}
          </p>
          <label className="pq-field"><span className="pq-label">Plate</span>
            <input value={f.plate} onChange={set('plate')} autoComplete="off" autoCapitalize="characters" placeholder="ABC1234" className="enf-mono" disabled={reading === 'reading'} />
          </label>
          <label className="pq-field"><span className="pq-label">State</span>
            <input value={f.plate_state} onChange={set('plate_state')} maxLength={2} autoCapitalize="characters" className="enf-mono" />
          </label>
        </div>
      )}
      <PhotoField testid="place-photo" photo={PLACEMENT_PHOTO} preview={f.photo_preview} uploading={uploading.lock}
        onFile={(file) => photo(file, 'lock')} />
      <details className="enf-more">
        <summary>More details (optional)</summary>
        <label className="pq-field"><span className="pq-label">Boot number</span>
          <input value={f.boot_number} onChange={set('boot_number')} maxLength={BOOT_NUMBER_MAX} autoComplete="off" placeholder="7" className="enf-mono" />
          <span className="enf-muted">The number painted on the boot, so the right key goes back to it.</span>
        </label>
        <div className="enf-form-grid">
          <label className="pq-field"><span className="pq-label">Make</span><input value={f.make} onChange={set('make')} placeholder="Toyota" /></label>
          <label className="pq-field"><span className="pq-label">Model</span><input value={f.model} onChange={set('model')} placeholder="Camry" /></label>
          <label className="pq-field"><span className="pq-label">Color</span><input value={f.color} onChange={set('color')} placeholder="White" /></label>
        </div>
        <label className="pq-field"><span className="pq-label">Location on property</span><input value={f.spot} onChange={set('spot')} placeholder="Building C, row 2" /></label>
        <label className="pq-field"><span className="pq-label">Notes</span><textarea rows={2} value={f.notes} onChange={set('notes')} placeholder="Anything LotLogic or the office should know" /></label>
      </details>
      {errorBox}
      {foot(
        <button type="button" className="pq-btn pq-btn--primary" onClick={submit} disabled={missing.length > 0 || uploading.plate || uploading.lock || reading === 'reading'}>
          Submit
        </button>,
      )}
    </div>
  );
}

function EmergencyForm({ dep, reasons, onDone, onCancel }) {
  const [reason, setReason] = React.useState('');
  const [explanation, setExplanation] = React.useState('');
  const [photo, setPhoto] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (!reason) return setErr('Pick a reason.');
    if (explanation.trim().length < 20) return setErr('Explain what happened, who asked and why it could not wait (at least 20 characters).');
    setBusy(true);
    try {
      const [photo_path, pos] = await Promise.all([photo ? uploadPlacementFile(photo, 'emergency', dep.id) : null, getPosition()]);
      const r = await portal('emergency', { method: 'POST', body: { deployment_id: dep.id, reason, explanation: explanation.trim(), photo_path: photo_path || undefined, ...pos } });
      onDone(r);
    } catch (x) { setErr(x.message || 'Could not release the boot.'); } finally { setBusy(false); }
  };
  return (
    <form className="enf-form" onSubmit={submit} data-testid="emergency-form">
      <p className="enf-warn">This releases the boot now, paid or not, and is logged permanently. Open it with its key, then mark it removed.</p>
      <label className="pq-field"><span className="pq-label">Reason</span>
        <select value={reason} onChange={e => setReason(e.target.value)}>
          <option value="">Pick a reason</option>
          {Object.entries(reasons || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label className="pq-field"><span className="pq-label">What happened</span>
        <textarea rows={3} value={explanation} onChange={e => setExplanation(e.target.value)} />
      </label>
      <label className="pq-field"><span className="pq-label">Photo (optional)</span>
        <input type="file" accept="image/*" onChange={e => setPhoto(e.target.files?.[0] || null)} />
      </label>
      {err && <p className="enf-err" role="alert">{err}</p>}
      <div className="enf-actions">
        <button className="pq-btn pq-btn--danger" disabled={busy}>{busy ? 'Sending…' : 'Release now'}</button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

function WaiveForm({ dep, onDone, onCancel }) {
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const submit = async (e) => {
    e.preventDefault();
    if (!note.trim()) return setErr("Say why you're waiving the fee.");
    setBusy(true); setErr('');
    try {
      const r = await portal('unlock', { method: 'POST', body: { deployment_id: dep.id, waive: true, note: note.trim() } });
      onDone(r);
    } catch (x) { setErr(x.message || 'Could not release.'); } finally { setBusy(false); }
  };
  return (
    <form className="enf-form" onSubmit={submit}>
      <label className="pq-field"><span className="pq-label">Why the fee is waived</span>
        <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} />
      </label>
      {err && <p className="enf-err" role="alert" data-testid="waive-error">{err}</p>}
      <div className="enf-actions">
        <button className="pq-btn pq-btn--primary" disabled={busy}>{busy ? 'Sending…' : 'Waive and release'}</button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

// Dispatch tow (owner, 2026-12-24): one tap to text the property's tow company the boot's details (boot-portal POST
// /tow). A confirm step, since a text goes out at once.
// The tow company's line, so the agent can call them (owner, 2026-12-26: "have the tow companys line in there for him
// when he goes to dispatch tow").
function TowCall({ dep }) {
  const href = telHref(dep.tow_company_phone);
  if (!dep.tow_company || !href) return null;
  return (
    <p className="ls-note" data-testid="tow-call">
      {dep.tow_company}'s line: <a href={href}>{memberPhone(dep.tow_company_phone)}</a>
    </p>
  );
}

function TowForm({ dep, onDone, onCancel }) {
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const who = dep.tow_company || 'the tow company';
  const byCall = dep.tow_by_text === false; // texts to the tow company are off: the agent calls (owner, 2026-12-26)
  const send = async () => {
    setBusy(true); setErr('');
    try {
      const pos = await getPosition();
      onDone(await portal('tow', { method: 'POST', body: { deployment_id: dep.id, ...pos, ...(byCall ? { called: true } : {}) } }));
    } catch (x) { setErr(x.message || 'The tow request did not send.'); } finally { setBusy(false); }
  };
  const href = telHref(dep.tow_company_phone);
  if (byCall) return (
    <div className="enf-form" data-testid="tow-form">
      <p className="ls-note">Texts to the tow company aren't working right now. <b>Call {who}</b> and give them the plate ({dep.plate_text}), the car, the property and the boot number. Then tap <b>I called them</b>.</p>
      {!dep.tow_company && <p className="enf-err">No tow company is set for {dep.property || 'this property'}. Call dispatch.</p>}
      {err && <p className="enf-err" role="alert" data-testid="tow-error">{err}</p>}
      <div className="enf-actions">
        {href && <a className="pq-btn pq-btn--primary" href={href} data-testid="tow-call-button">Call {who}: {memberPhone(dep.tow_company_phone)}</a>}
        <button type="button" className="pq-btn" onClick={send} disabled={busy || !dep.tow_company}>{busy ? 'Saving…' : 'I called them'}</button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </div>
  );
  return (
    <div className="enf-form" data-testid="tow-form">
      <p className="ls-note">This texts <b>{who}</b> the plate, car, property, boot number and photo for {dep.plate_text} right now.</p>
      <TowCall dep={dep} />
      {!dep.tow_company && <p className="enf-err">No tow company is set for {dep.property || 'this property'}. Call dispatch.</p>}
      {err && <p className="enf-err" role="alert" data-testid="tow-error">{err}</p>}
      <div className="enf-actions">
        <button type="button" className="pq-btn pq-btn--primary" onClick={send} disabled={busy || !dep.tow_company}>
          {busy ? 'Sending…' : `Text ${who}`}
        </button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </div>
  );
}

// Marking a boot removed (owner, 2026-12-24): the agent notes when it came off, how much was collected and whether a
// tow was dispatched (all required), plus anything else in the notes. boot-portal POST /removed checks them too.
function RemoveForm({ dep, onDone, onCancel }) {
  const paid = dep?.paid_amount_cents;
  const [f, setF] = React.useState({ time: hhmmNow(), collected: paid ? (paid / 100).toFixed(2) : '', tow: '', towDispatched: !!dep?.tow, towed: '', note: '' });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const missing = removalMissing(f);
  const set = (k) => (e) => { setErr(''); setF(p => ({ ...p, [k]: e.target.value })); };
  const submit = async (e) => {
    e.preventDefault();
    if (missing.length) return setErr(`Still needed: ${missing.join(', ')}.`);
    setBusy(true); setErr('');
    try {
      const pos = await getPosition();
      onDone(await portal('removed', { method: 'POST', body: { deployment_id: dep.id, ...removalBody(f), ...pos } }));
    } catch (x) { setErr(x.message || 'Could not mark it removed.'); } finally { setBusy(false); }
  };
  return (
    <form className="enf-form" onSubmit={submit} noValidate data-testid="remove-form">
      <label className="pq-field"><span className="pq-label">Time the boot came off</span>
        <input type="time" value={f.time} onChange={set('time')} required data-testid="remove-time" />
      </label>
      <label className="pq-field"><span className="pq-label">Amount collected ($)</span>
        <input value={f.collected} onChange={set('collected')} inputMode="decimal" autoComplete="off" className="enf-mono"
          placeholder="0.00" required data-testid="remove-collected" />
        <span className="enf-muted">Everything you took for this boot, card and cash. $0 if nothing.</span>
      </label>
      {f.towDispatched ? (
      <fieldset className="pq-field enf-tow" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="pq-label">Was the car towed?</legend>
        <label style={{ display: "inline-flex", gap: 8, alignItems: "center", marginRight: 24, fontSize: 16 }}><input type="radio" name="towed" value="no" checked={f.towed === 'no'} onChange={set('towed')} /> No</label>
        <label style={{ display: "inline-flex", gap: 8, alignItems: "center", fontSize: 16 }}><input type="radio" name="towed" value="yes" checked={f.towed === 'yes'} onChange={set('towed')} /> Yes</label>
        <span className="enf-muted">A tow was dispatched to {dep.tow?.company || 'the tow company'}. {dep.tow_by_text === false
          ? <>No: call them{dep.tow_company_phone ? <> at <a href={telHref(dep.tow_company_phone)}>{memberPhone(dep.tow_company_phone)}</a></> : null} to cancel the tow.</>
          : 'No texts them a cancellation.'}</span>
      </fieldset>
      ) : (
      <fieldset className="pq-field enf-tow" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="pq-label">Was a tow dispatched?</legend>
        <label style={{ display: "inline-flex", gap: 8, alignItems: "center", marginRight: 24, fontSize: 16 }}><input type="radio" name="tow" value="no" checked={f.tow === 'no'} onChange={set('tow')} /> No</label>
        <label style={{ display: "inline-flex", gap: 8, alignItems: "center", fontSize: 16 }}><input type="radio" name="tow" value="yes" checked={f.tow === 'yes'} onChange={set('tow')} /> Yes</label>
      </fieldset>
      )}
      <label className="pq-field"><span className="pq-label">Notes</span>
        <textarea rows={3} value={f.note} onChange={set('note')} maxLength={1000} data-testid="remove-note"
          placeholder="Anything dispatch should know: a lower amount agreed, who came, what happened" />
      </label>
      {err && <p className="enf-err" role="alert" data-testid="remove-error">{err}</p>}
      <div className="enf-actions">
        <button className="pq-btn pq-btn--primary" disabled={busy}>{busy ? 'Saving…' : 'Mark removed'}</button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

// The motorist paid the agent in cash. They read the release, print their name and sign on the agent's phone; the
// agent says how much they took. boot-portal POST /cash records it all (with where and when) and releases the boot.
function CashForm({ dep, me, onDone, onCancel }) {
  const [c, setC] = React.useState({ amount: dep?.fee_cents ? (dep.fee_cents / 100).toFixed(2) : '', name: '', signature: null });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const cents = dollarsToCents(c.amount);
  const missing = cashMissing(c, dep?.fee_cents);
  const text = cashReleaseText({
    name: c.name.trim(), amountCents: cents ?? 0, plate: dep?.plate_text, bootNumber: dep?.boot_number, agent: me?.name,
  });
  // The release names the motorist and the amount, so changing either clears the signature.
  const set = (k) => (e) => setC(p => ({ ...p, [k]: e.target.value, signature: null }));
  const submit = async (e) => {
    e.preventDefault();
    if (missing.length || busy) return;
    setBusy(true); setErr('');
    try {
      const [signature_path, pos] = await Promise.all([uploadPlacementFile(dataUrlToBlob(c.signature), 'motorist', dep.id), getPosition()]);
      const r = await portal('cash', {
        method: 'POST', body: { deployment_id: dep.id, amount_cents: cents, motorist_name: c.name.trim(), signature_path, ...pos },
      });
      onDone(r);
    } catch (x) { setErr(x.message || 'Could not record the cash.'); } finally { setBusy(false); }
  };
  return (
    <form className="enf-form" onSubmit={submit} data-testid="cash-form">
      <label className="pq-field"><span className="pq-label">Cash you took</span>
        <input value={c.amount} onChange={set('amount')} inputMode="decimal" autoComplete="off" className="enf-mono" />
        <span className="enf-muted">Fee {money(dep?.fee_cents)}. Enter what the motorist actually paid, even if it's less.</span>
      </label>
      <p className="enf-warn">Hand the phone to the motorist to read and sign.</p>
      <p className="enf-attest" data-testid="motorist-release">{text}</p>
      <label className="pq-field"><span className="pq-label">Motorist's full name</span>
        <input value={c.name} onChange={set('name')} autoComplete="off" />
      </label>
      <SignaturePad value={c.signature} onSign={(png) => setC(p => ({ ...p, signature: png }))} hint="Motorist signs here" />
      {err && <p className="enf-err" role="alert">{err}</p>}
      <p className="enf-muted" data-testid="cash-missing">{missing.length ? `Still needed: ${missing.join(', ')}` : ''}</p>
      <div className="enf-actions">
        <button className="pq-btn pq-btn--primary" disabled={busy || missing.length > 0}>{busy ? 'Saving…' : 'Record cash and release'}</button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

// ── charge the card on Square (Tap to Pay) ─────────────────────
// The motorist reads the release and signs on the agent's phone, then the agent taps Charge: the phone opens
// LotLogic's Square app with the amount, the motorist taps their card, and Square sends the phone back to
// /app/square-return (App.jsx), where useSquareReturn below records the payment with boot-portal POST /card.
// Any amount (owner, 2026-12-24). If Square didn't send the phone back, "Already charged" picks the payment.

const isAndroid = () => /android/i.test(navigator.userAgent || '');

function readPending() {
  try {
    const p = JSON.parse(localStorage.getItem(SQUARE_PENDING_KEY) || 'null');
    return p && Date.now() - p.at < SQUARE_PENDING_MAX_MS ? p : null;
  } catch { return null; }
}
const clearPending = () => { try { localStorage.removeItem(SQUARE_PENDING_KEY); } catch { /* nothing kept */ } };

function CardForm({ dep, me, onDone, onCancel }) {
  // A charge already sent to Square for this boot keeps its signed release: the agent only picks the payment.
  const pending = React.useMemo(() => { const p = readPending(); return p?.deployment_id === dep.id ? p : null; }, [dep.id]);
  const [c, setC] = React.useState({ amount: dep?.fee_cents ? (dep.fee_cents / 100).toFixed(2) : '', name: '', signature: null });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const [picking, setPicking] = React.useState(!!pending);
  const [recent, setRecent] = React.useState(null);
  const cents = dollarsToCents(c.amount);
  const missing = cardMissing(c);
  const text = agentCardReleaseText({
    name: c.name.trim(), amountCents: cents ?? 0, plate: dep?.plate_text, bootNumber: dep?.boot_number, agent: me?.name,
  });
  const set = (k) => (e) => setC(p => ({ ...p, [k]: e.target.value, signature: null }));
  const signed = async () => pending
    ? { name: pending.name, signature_path: pending.signature_path }
    : { name: c.name.trim(), signature_path: await uploadPlacementFile(dataUrlToBlob(c.signature), 'motorist', dep.id) };

  const charge = async (e) => {
    e.preventDefault();
    if (missing.length || busy) return;
    setBusy(true); setErr('');
    try {
      const s = await signed();
      localStorage.setItem(SQUARE_PENDING_KEY, JSON.stringify({ deployment_id: dep.id, plate: dep.plate_text, amount_cents: cents, ...s, at: Date.now() }));
      window.location.href = squareChargeUrl({
        amountCents: cents, note: `Boot ${dep.plate_text} boot_deployment:${dep.id}`, state: dep.id, android: isAndroid(),
      });
      // The page stays here if Square isn't installed: say so instead of spinning.
      setTimeout(() => { setBusy(false); setErr("If Square didn't open, install Square Point of Sale and sign in to LotLogic's account."); }, 4000);
    } catch (x) { setErr(x.message || 'Could not start the charge.'); setBusy(false); }
  };
  const loadRecent = React.useCallback(async () => {
    setRecent(null); setErr('');
    try { setRecent((await portal('card-recent')).payments || []); } catch (x) { setRecent([]); setErr(x.message || "Couldn't read Square's payments."); }
  }, []);
  React.useEffect(() => { if (picking) loadRecent(); }, [picking, loadRecent]);
  const pick = async (pay) => {
    if (busy) return;
    if (!pending && missing.filter(m => m !== 'the amount to charge').length) { setErr('Have the motorist print their name and sign first.'); return; }
    setBusy(true); setErr('');
    try {
      const [s, pos] = await Promise.all([signed(), getPosition()]);
      const r = await portal('card', { method: 'POST', body: { deployment_id: dep.id, payment_id: pay.id, motorist_name: s.name, signature_path: s.signature_path, ...pos } });
      clearPending();
      onDone(r);
    } catch (x) { setErr(x.message || 'Could not record the payment.'); } finally { setBusy(false); }
  };

  return (
    <form className="enf-form" onSubmit={charge} data-testid="card-form">
      {!pending && (
        <>
          <label className="pq-field"><span className="pq-label">Amount to charge</span>
            <input value={c.amount} onChange={set('amount')} inputMode="decimal" autoComplete="off" className="enf-mono" />
            <span className="enf-muted">Fee {money(dep?.fee_cents)}. Change it if you agreed a different amount.</span>
          </label>
          <p className="enf-warn">Hand the phone to the motorist to read and sign.</p>
          <p className="enf-attest" data-testid="card-release">{text}</p>
          <label className="pq-field"><span className="pq-label">Motorist's full name</span>
            <input value={c.name} onChange={set('name')} autoComplete="off" />
          </label>
          <SignaturePad value={c.signature} onSign={(png) => setC(p => ({ ...p, signature: png }))} hint="Motorist signs here" />
        </>
      )}
      {pending && <p className="enf-muted" data-testid="card-pending">Signed by {pending.name}. {money(pending.amount_cents)} was sent to Square. Pick the payment below.</p>}
      {err && <p className="enf-err" role="alert">{err}</p>}
      {!pending && <p className="enf-muted" data-testid="card-missing">{missing.length ? `Still needed: ${missing.join(', ')}` : ''}</p>}
      <div className="enf-actions">
        {!pending && <button className="pq-btn pq-btn--primary" disabled={busy || missing.length > 0}>{busy ? 'Opening Square…' : `Charge ${cents ? money(cents) : ''} on Square`}</button>}
        <button type="button" className="pq-btn" onClick={() => setPicking(v => !v)} disabled={busy}>{picking ? 'Hide Square payments' : 'Already charged in Square?'}</button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
      {picking && (
        <div className="enf-picklist" data-testid="card-recent">
          <p className="ls-note">Card payments on LotLogic's Square in the last 3 hours that no boot has yet. Tap the one for this car.</p>
          {recent === null && <p className="ls-note">Loading Square payments…</p>}
          {recent?.length === 0 && <p className="ls-note">None yet. Square can take a few seconds: <button type="button" className="ls-refresh" onClick={loadRecent}>Refresh</button></p>}
          {recent?.map(pay => (
            <button key={pay.id} type="button" className="pq-btn enf-pick" disabled={busy} onClick={() => pick(pay)} data-testid="card-recent-row"
              style={{ display: 'flex', width: '100%', justifyContent: 'space-between', margin: '6px 0' }}>
              <strong>{money(pay.amount_cents)}</strong>
              <span>{pay.card_brand ? `${pay.card_brand} ${pay.card_last4 || ''}` : 'Card'}</span>
              <span className="enf-muted">{stamp(pay.created_at)}</span>
            </button>
          ))}
          {recent?.length > 0 && <button type="button" className="ls-refresh" onClick={loadRecent}>Refresh</button>}
        </div>
      )}
    </form>
  );
}

// ── the pay QR: the motorist pays on their own phone ─────────────
// A QR of the pay page opened at this one boot (boot-release ?d=<id>): the motorist scans it, types their plate (it must
// match this boot's; owner 2026-12-24),
// agrees to the terms and pays by card, Apple Pay or Google Pay; this screen polls the placement and turns to Paid by
// itself. The agent may change the amount first (POST /fee, any amount; owner 2026-12-24).
function PayQrPanel({ dep, onChanged, onClose }) {
  const url = payPageFor(dep.id);
  const [png, setPng] = React.useState('');
  const [amount, setAmount] = React.useState(dep?.fee_cents ? (dep.fee_cents / 100).toFixed(2) : '');
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState(null); // {tone, text}
  React.useEffect(() => {
    let live = true;
    QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 2, width: 640 })
      .then(p => { if (live) setPng(p); }).catch(() => { if (live) setPng(''); });
    return () => { live = false; };
  }, [url]);
  const cents = dollarsToCents(amount);
  const changed = cents != null && cents !== dep.fee_cents;
  const save = async (e) => {
    e.preventDefault();
    if (!changed || busy) return;
    if (cents == null || cents <= 0) { setMsg({ tone: 'err', text: 'Enter the amount to charge.' }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await portal('fee', { method: 'POST', body: { deployment_id: dep.id, amount_cents: cents } });
      setMsg({ tone: 'ok', text: r.message || 'Amount updated.' });
      onChanged();
    } catch (x) { setMsg({ tone: 'err', text: x.message || 'Could not change the amount.' }); } finally { setBusy(false); }
  };
  return (
    <div className="enf-form" data-testid="pay-qr">
      <form onSubmit={save} className="pq-field">
        <span className="pq-label">Amount the QR charges</span>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input value={amount} onChange={e => { setAmount(e.target.value); setMsg(null); }} inputMode="decimal" autoComplete="off" className="enf-mono" style={{ maxWidth: 140 }} />
          {changed && <button className="pq-btn pq-btn--small pq-btn--primary" disabled={busy}>{busy ? 'Saving…' : 'Update amount'}</button>}
        </div>
        <span className="enf-muted">Now {money(dep.fee_cents)}. Change it before the motorist scans if you agreed a different amount.</span>
      </form>
      {msg && <p className={msg.tone === 'err' ? 'enf-err' : 'enf-ok'} role="status">{msg.text}</p>}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: 16, background: '#fff', color: '#0F172A', borderRadius: 12, border: '1px solid var(--border)' }}>
        {png
          ? <img src={png} alt={`QR code to pay for the boot on ${dep.plate_text}`} width={260} height={260} data-testid="pay-qr-img" />
          : <span className="enf-muted" style={{ width: 260, height: 260, display: 'grid', placeItems: 'center' }}>Making the QR code…</span>}
        <strong style={{ fontSize: 18, textAlign: 'center' }}>Scan to pay {money(dep.fee_cents)}</strong>
        <span style={{ fontSize: 14, textAlign: 'center' }}>Card, Apple Pay or Google Pay · plate {dep.plate_text}</span>
      </div>
      <p className="ls-note">Have the motorist point their phone camera at the code. This boot turns to Paid here by itself once they pay; then take it off.</p>
      <div className="enf-actions">
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Square sent the phone back (App.jsx kept the query in SQUARE_RETURN_KEY): record the charge against the boot it was
 * for. Returns {note, openId}: a line to show, and the placement to open.
 */
function useSquareReturn(onRecorded) {
  const [state, setState] = React.useState({ note: null, openId: null });
  React.useEffect(() => {
    let raw = null;
    try { raw = localStorage.getItem(SQUARE_RETURN_KEY); localStorage.removeItem(SQUARE_RETURN_KEY); } catch { return; }
    if (!raw) return;
    const back = readSquareReturn(raw);
    const pending = readPending();
    const openId = pending?.deployment_id || back.state || null;
    if (!back.ok) {
      if (/cancel/i.test(back.error)) clearPending();
      setState({ note: { tone: 'err', text: back.message }, openId });
      return;
    }
    if (!pending) {
      setState({ note: { tone: 'err', text: "Square took a payment, but this phone has no boot waiting for it. Open the boot, tap Charge card, then Already charged in Square?" }, openId });
      return;
    }
    if (!back.transactionId) {
      setState({ note: { tone: 'err', text: 'Square took the payment offline. Once it shows in Square, open the boot and tap Already charged in Square?' }, openId });
      return;
    }
    let live = true;
    setState({ note: { tone: 'info', text: `Recording the card payment for ${pending.plate}…` }, openId });
    (async () => {
      const pos = await getPosition();
      for (let i = 0; i < 5 && live; i++) {
        try {
          const r = await portal('card', {
            method: 'POST',
            body: { deployment_id: pending.deployment_id, transaction_id: back.transactionId, motorist_name: pending.name, signature_path: pending.signature_path, ...pos },
          });
          clearPending();
          if (live) setState({ note: { tone: 'ok', text: r.message || 'Card payment recorded.' }, openId });
          onRecorded();
          return;
        } catch (x) {
          if (x.code !== 'not_found_yet' || i === 4) {
            if (live) setState({ note: { tone: 'err', text: `${x.message || 'Could not record the payment.'} Open the boot and tap Charge card, then Already charged in Square?` }, openId });
            return;
          }
          await sleep(3000); // Square can take a few seconds to show a new payment
        }
      }
    })();
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

const ACT_CLASS = { primary: ' pq-btn--primary', danger: ' pq-btn--danger', 'danger-ghost': ' pq-btn--deny-quiet', secondary: '' };
const RELEASE_VIA = { pay_page: 'Signed on the pay page', agent: "Signed on the agent's phone" };

/** One placement (GET /placement?id=): its notice, what the agent can do next, and the evidence trail. */
function PlacementDetail({ placementId, admin, onChanged }) {
  const [d, setD] = React.useState(null);
  const [err, setErr] = React.useState('');
  const [mode, setMode] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [toast, setToast] = React.useState(null);     // {tone, text}

  const load = React.useCallback(async () => {
    try { const x = await portal('placement', { query: { id: placementId } }); setD(x); setErr(''); return x; } catch (e) { setErr(e.message); return null; }
  }, [placementId]);
  React.useEffect(() => { setD(null); setMode(null); setToast(null); load(); }, [load]);
  React.useEffect(() => {
    const id = setInterval(load, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  const done = (r) => {
    setMode(null);
    setToast(r?.message ? { tone: 'done', text: r.message } : null);
    load(); onChanged();
  };

  const dep = d?.placement;
  if (!dep) return <div className="enf-detail">{err ? <p className="enf-err">{err}</p> : <p className="ls-note">Loading…</p>}</div>;
  const actions = placementActions(dep);
  return (
    <div className="enf-detail" data-testid="placement-detail">
      {toast && <p className={toast.tone === 'ready' ? 'enf-err' : 'enf-ok'} role="status" data-testid="toast">{toast.text}</p>}
      {placementNotices(dep).map((n, i) => <Notice key={i} n={n} />)}
      {dep.tow && !mode && <TowCall dep={dep} />}
      {err && <p className="enf-err" role="alert">{err}</p>}

      {!mode && actions.length > 0 && (
        <div className="enf-actions" data-testid="placement-actions">
          {actions.map(a => (
            <button key={a.act} type="button" className={`pq-btn pq-btn--small${ACT_CLASS[a.kind] || ''}`} disabled={busy}
              onClick={() => setMode(a.act)}>
              {a.label}
            </button>
          ))}
        </div>
      )}
      {mode === 'tow' && <TowForm dep={dep} onDone={done} onCancel={() => setMode(null)} />}
      {mode === 'removed' && <RemoveForm dep={dep} onDone={done} onCancel={() => setMode(null)} />}
      {mode === 'waive' && <WaiveForm dep={dep} onDone={done} onCancel={() => setMode(null)} />}
      {mode === 'emergency' && <EmergencyForm dep={dep} reasons={d.emergency_reasons} onDone={done} onCancel={() => setMode(null)} />}
      {mode === 'cash' && <CashForm dep={dep} me={d.me} onDone={done} onCancel={() => setMode(null)} />}
      {mode === 'qr' && <PayQrPanel dep={dep} onChanged={() => { load(); onChanged(); }} onClose={() => setMode(null)} />}
      {mode === 'card' && <CardForm dep={dep} me={d.me} onDone={done} onCancel={() => setMode(null)} />}

      <section className="enf-dep">
        <h4>{deploymentLabel(dep.status)}</h4>
        <dl className="enf-facts">
          <div><dt>Plate</dt><dd className="enf-mono">{dep.plate_text}{dep.plate_state ? ` (${dep.plate_state})` : ''}</dd></div>
          <div><dt>Vehicle</dt><dd>{dep.vehicle || '—'}</dd></div>
          <div><dt>Property</dt><dd>{dep.property || '—'}</dd></div>
          <div><dt>Boot number</dt><dd>{dep.boot_number || '—'}</dd></div>
          {admin && <div className="enf-wide"><dt>Placed at</dt><dd>{placeLine(dep)}{dep.gps && mapUrl(dep.gps.lat, dep.gps.lon) ? <> · <a href={mapUrl(dep.gps.lat, dep.gps.lon)} target="_blank" rel="noreferrer">map</a></> : null}</dd></div>}
          <div><dt>Fee</dt><dd>{money(dep.fee_cents)}{dep.paid_at ? ` · paid ${money(dep.paid_amount_cents)}${dep.release_reason === 'cash' ? ' cash' : ''} ${stamp(dep.paid_at)}` : dep.release_reason === 'waived' ? ' · waived' : ' · unpaid'}</dd></div>
          {dep.release_reason === 'cash' && <div><dt>Cash</dt><dd>to {dep.cash_received_by || '—'}</dd></div>}
          <div><dt>Placed</dt><dd>{stamp(dep.lock_confirmed_at || dep.applied_at)}{dep.driver_signed_name ? ` · ${dep.driver_signed_name}` : ''}</dd></div>
          <div><dt>Released</dt><dd>{dep.released_at ? `${stamp(dep.released_at)} · ${dep.release_reason}` : '—'}{dep.unlocked_at ? ` · removed ${stamp(dep.unlocked_at)}` : ''}</dd></div>
        </dl>
        {dep.notes && <p className="ls-note enf-notes">{dep.notes}</p>}
        {dep.emergency_unlocked_at && <p className="enf-warn">Emergency release {stamp(dep.emergency_unlocked_at)}: {dep.emergency_reason_label}. {dep.emergency_explanation}</p>}
        <div className="enf-photos">
          {dep.plate_photo_url && <a href={dep.plate_photo_url} target="_blank" rel="noreferrer"><img src={dep.plate_photo_url} alt={`Plate ${dep.plate_text}`} data-testid="dep-plate-photo" /></a>}
          {dep.photo_url && <a href={dep.photo_url} target="_blank" rel="noreferrer"><img src={dep.photo_url} alt={`Boot on ${dep.plate_text}`} data-testid="dep-photo" /></a>}
          {dep.signature_url && <img className="enf-sigimg" src={dep.signature_url} alt={`Signature of ${dep.driver_signed_name || 'the agent'}`} />}
        </div>
        {dep.driver_attestation && <p className="enf-attest">{dep.driver_attestation}</p>}
        {(dep.motorist_release_text || dep.motorist_signature_url) && (
          <div className="enf-release" data-testid="motorist-release-record">
            <h4>Motorist's release</h4>
            <p className="enf-muted">
              {dep.motorist_release_name || 'The motorist'} · {stamp(dep.motorist_release_at)}
              {RELEASE_VIA[dep.motorist_release_via] ? ` · ${RELEASE_VIA[dep.motorist_release_via]}` : ''}
            </p>
            {dep.motorist_signature_url && <img className="enf-sigimg" src={dep.motorist_signature_url} alt={`Release signed by ${dep.motorist_release_name || 'the motorist'}`} />}
            {dep.motorist_release_text && <p className="enf-attest">{dep.motorist_release_text}</p>}
          </div>
        )}
      </section>
    </div>
  );
}

// ── Strip mall cameras: every strip mall with live cameras, for every LotLogic agent ──
// Owner, 2026-12-15: agents watch every strip mall's cameras, whatever properties they are
// assigned to. boot-portal GET /strip-malls lists them; lib/cameras.js says which have cameras.
// The card shows only when at least one does; one property's view open at a time.
function StripMallCamerasCard() {
  const [malls, setMalls] = React.useState([]);
  const [openCams, setOpenCams] = React.useState(null);
  React.useEffect(() => {
    let alive = true;
    // The camera list only when there is a strip mall to show it for.
    portal('strip-malls')
      .then(async (r) => {
        const list = r.properties || [];
        if (!list.length) return;
        const { cameras } = await loadCameras();
        if (!alive) return;
        const withCams = new Set(cameras.map(c => c.property_id).filter(Boolean));
        setMalls(list.filter(p => withCams.has(p.id)));
      })
      .catch(() => { /* no cameras reachable: no card, rather than a broken one */ });
    return () => { alive = false; };
  }, []);
  if (!malls.length) return null;
  return (
    <section className="ls-card enf-props" aria-labelledby="enf-cams-title" data-testid="enf-strip-mall-cameras">
      <div className="ls-card-head">
        <h3 id="enf-cams-title" className="ls-card-title">Strip mall cameras</h3>
      </div>
      <p className="ls-note">Live view of every strip mall's cameras. Each tap on an arrow moves the camera one step.</p>
      <ul className="enf-prop-list">
        {malls.map(p => (
          <li key={p.id} className="enf-prop" data-testid="enf-cam-property">
            <span className="enf-boot-name">{p.name}</span>
            {p.address && <span className="enf-muted">{p.address}</span>}
            <button type="button" className="pq-btn" aria-expanded={openCams === p.id}
              onClick={() => setOpenCams(o => (o === p.id ? null : p.id))} data-testid="enf-live-cameras">
              {openCams === p.id ? 'Close cameras' : 'Live cameras'}
            </button>
            {openCams === p.id && (
              <div className="enf-cams">
                <React.Suspense fallback={<p className="ls-note">Loading the cameras…</p>}>
                  <LiveCameras propertyId={p.id} />
                </React.Suspense>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Where an agent may boot (boot-portal GET /properties) ──
// Owner, 2026-12-15: "an agent should be able to boot at any property not paused".
function PropertiesCard({ properties, error }) {
  return (
    <section className="ls-card enf-props" aria-labelledby="enf-props-title" data-testid="enf-properties">
      <div className="ls-card-head">
        <h3 id="enf-props-title" className="ls-card-title">Where you can boot</h3>
      </div>
      <p className="ls-note">Every LotLogic property. You can't boot at one while its enforcement is paused.</p>
      {error && <p className="enf-err" role="alert">{error}</p>}
      {properties === null && !error && <p className="ls-note">Loading the properties…</p>}
      {properties?.length === 0 && <p className="enf-warn">No properties are live yet.</p>}
      {properties?.length > 0 && (
        <ul className="enf-prop-list">
          {properties.map(p => {
            const dir = addressMapUrl(p.address);
            return (
              <li key={p.id} className="enf-prop" data-testid="enf-property">
                <span className="enf-boot-name">{p.name}</span>
                {p.address && <span className="enf-muted">{p.address}</span>}
                {dir && <a href={dir} target="_blank" rel="noreferrer">Directions</a>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function PaymentRow({ r }) {
  const [open, setOpen] = React.useState(false);
  const p = r.placement;
  const q = r.square;
  const flags = paymentFlags(r);
  const map = p?.gps ? mapUrl(p.gps.lat, p.gps.lon) : null;
  const how = r.cash ? `Cash${p?.cash_received_by ? ` · ${p.cash_received_by}` : ''}` : q?.card_brand ? `${q.card_brand} ${q.card_last4 || ''}` : 'Card';
  const bad = flags.filter(f => f.tone === 'bad');
  return (
    <li className="enf-pay-row" data-testid="enf-payment">
      <button type="button" className="enf-pay-top" onClick={() => setOpen(v => !v)} aria-expanded={open}
        style={{ all: 'unset', cursor: 'pointer', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px' }}>
        <span className="enf-pay-amt">{money(q?.amount_cents ?? p?.paid_amount_cents)}</span>
        <span>{how}</span>
        {p?.plate && <span className="enf-mono">{p.plate}</span>}
        <span className="enf-muted">{stamp(q?.created_at || p?.paid_at)}</span>
        {q && q.status !== 'COMPLETED' && <Chip tone="warn">{q.status.toLowerCase()}</Chip>}
        {bad.map(f => <Chip key={f.key} tone={f.tone}>{f.label}</Chip>)}
      </button>
      {open && (
        <>
          {flags.length > 0 && <div className="enf-pay-top">{flags.map(f => <Chip key={f.key} tone={f.tone}>{f.label}</Chip>)}</div>}
          {p && (
            <dl className="enf-facts">
              <div><dt>Plate</dt><dd className="enf-mono">{p.plate}{p.plate_state ? ` (${p.plate_state})` : ''}</dd></div>
              <div><dt>Vehicle</dt><dd>{p.vehicle || '—'}</dd></div>
              <div><dt>Boot</dt><dd>{p.boot || '—'}{p.company ? ` · ${p.company}` : ''}</dd></div>
              <div className="enf-wide"><dt>Location</dt><dd>{placeLine(p)}{map ? <> · <a href={map} target="_blank" rel="noreferrer">map</a></> : null}{p.gps?.accuracy_m ? ` · ±${Math.round(p.gps.accuracy_m)} m` : ''}</dd></div>
              <div><dt>Agent's property</dt><dd>{p.property || '—'}</dd></div>
              <div><dt>Placed</dt><dd>{stamp(p.applied_at)}{p.driver ? ` · ${p.driver}` : ''}</dd></div>
              <div><dt>Released</dt><dd>{p.released_at ? `${stamp(p.released_at)} · ${p.release_reason}` : '—'}{p.unlocked_at ? ` · removed ${stamp(p.unlocked_at)}` : ''}</dd></div>
              <div><dt>Payer</dt><dd>{[p.payer_phone, p.payer_email || q?.buyer_email].filter(Boolean).join(' · ') || '—'}</dd></div>
              <div><dt>Split</dt><dd>LotLogic {money(p.lotlogic_share_cents)} · partner {money(p.partner_share_cents)}</dd></div>
            </dl>
          )}
          {q && (
            <dl className="enf-facts">
              <div><dt>Square fee</dt><dd>{q.fee_cents == null ? 'pending' : money(q.fee_cents)}</dd></div>
              <div><dt>Net</dt><dd>{money(q.net_cents)}</dd></div>
              <div><dt>Refunded</dt><dd>{q.refunded_cents ? money(q.refunded_cents) : '—'}</dd></div>
              <div className="enf-wide"><dt>Square</dt><dd>
                {q.receipt_url ? <><a href={q.receipt_url} target="_blank" rel="noreferrer">Receipt {q.receipt_number || ''}</a> · </> : null}
                <a href={q.dashboard_url} target="_blank" rel="noreferrer">Open in Square</a>
              </dd></div>
            </dl>
          )}
        </>
      )}
    </li>
  );
}

const PAY_FILTERS = [{ id: 'all', label: 'All' }, { id: 'card', label: 'Card' }, { id: 'cash', label: 'Cash' }];
const rowTime = (r) => Date.parse(r.square?.created_at || r.placement?.paid_at || '') || 0;

// The server starts the log on 2026-11-15 (Gabe: "it should only go back to today"); earlier payments were tests.
function PaymentsLog() {
  const [d, setD] = React.useState(null);
  const [err, setErr] = React.useState('');
  const [filter, setFilter] = React.useState('all');
  const [showNoMoney, setShowNoMoney] = React.useState(false);
  const load = React.useCallback(async () => {
    try { setD(await portal('payments')); setErr(''); } catch (x) { setErr(x.message || 'Could not load payments.'); }
  }, []);
  React.useEffect(() => {
    load();
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
  }, [load]);
  const s = moneySplit(d?.rows);
  const since = d?.since ? new Date(d.since).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' }) : '';
  const rows = (d?.rows || [])
    .filter(r => showNoMoney || !isNoMoney(r))
    .filter(r => filter === 'all' || (filter === 'cash' ? r.cash : !!r.square))
    .sort((a, b) => rowTime(b) - rowTime(a));
  const tile = (id, label, cents, n) => (
    <button type="button" className="ls-tile" onClick={() => setFilter(id)} aria-pressed={filter === id}
      style={{ cursor: 'pointer', textAlign: 'left', font: 'inherit', outline: filter === id ? '2px solid var(--accent)' : undefined }}>
      <span className="ls-tile-l" style={{ display: 'block' }}>{label}</span>
      <span className="ls-tile-n" style={{ display: 'block' }}>{money(cents)}</span>
      <span className="enf-muted">{n} payment{n === 1 ? '' : 's'}</span>
    </button>
  );
  return (
    <section className="ls-card enf-pay" aria-labelledby="enf-pay-title" data-testid="enf-payments">
      <div className="ls-card-head">
        <h3 id="enf-pay-title" className="ls-card-title">Payments{since ? ` since ${since}` : ''}</h3>
      </div>
      {err && <p className="enf-err" role="alert">{err}</p>}
      {d && !d.square_ok && <p className="enf-warn">Square did not answer ({d.square_error}). Showing cash only.</p>}
      {!d && !err && <p className="ls-note">Loading payments…</p>}
      {d && (
        <>
          <div className="ls-tiles ls-tiles--wrap" aria-label="Payment totals" data-testid="enf-pay-totals">
            {tile('card', 'Card', s.cardCents, s.card)}
            {tile('cash', 'Cash', s.cashCents, s.cash)}
            {tile('all', 'Total', s.totalCents, s.card + s.cash)}
          </div>
          <div className="pq-segments" role="group" aria-label="Show">
            {PAY_FILTERS.map(f => (
              <button key={f.id} type="button" className="pq-segment" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
            ))}
          </div>
          {rows.length === 0 && <p className="ls-note">No payments here yet.</p>}
          <ul className="enf-pay-list">
            {rows.map((r, i) => <PaymentRow key={r.square?.id || r.placement?.id || i} r={r} />)}
          </ul>
          {s.hidden > 0 && (
            <button type="button" className="ls-refresh" onClick={() => setShowNoMoney(v => !v)} data-testid="enf-pay-nomoney">
              {showNoMoney ? 'Hide declined and $0 attempts' : `Show declined and $0 attempts (${s.hidden})`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

// ── Agents: who can sign in to place and release LotLogic's boots ──
const EMPTY_AGENT = { name: '', email: '', phone: '', role: 'driver', property_ids: [] };

function AddAgentForm({ onDone, onCancel }) {
  const [f, setF] = React.useState(EMPTY_AGENT);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    const { body, error } = agentBody(f);
    if (error) return setErr(error);
    setErr(''); setBusy(true);
    try {
      const r = await portal('agent-add', { method: 'POST', body });
      onDone(r.message || 'Agent added.');
    } catch (x) {
      setErr(x.message || 'Could not add the agent.');
    } finally { setBusy(false); }
  };
  return (
    <form className="enf-form" onSubmit={submit} data-testid="enf-agent-form">
      <div className="enf-form-grid">
        <label className="pq-field"><span className="pq-label">Name</span><input value={f.name} onChange={set('name')} autoComplete="off" required /></label>
        <label className="pq-field"><span className="pq-label">Email</span><input type="email" value={f.email} onChange={set('email')} autoComplete="off" required /></label>
        <label className="pq-field"><span className="pq-label">Phone</span><input type="tel" value={f.phone} onChange={set('phone')} autoComplete="off" /></label>
        <label className="pq-field"><span className="pq-label">Role</span>
          <select value={f.role} onChange={set('role')}>
            {AGENT_ROLES.map(r => <option key={r} value={r}>{agentRoleLabel(r)}</option>)}
          </select>
        </label>
      </div>
      <p className="ls-note">Every agent can boot at any property that isn't paused.</p>
      <p className="ls-note">LotLogic emails them a link to set a password. They then sign in at lotlogicparking.com/app with that email and work from this tab.</p>
      {err && <p className="enf-err" role="alert">{err}</p>}
      <div className="enf-actions">
        <button className="pq-btn pq-btn--primary" disabled={busy}>{busy ? 'Adding…' : 'Add agent'}</button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

function AgentsPanel() {
  const [d, setD] = React.useState(null);
  const [err, setErr] = React.useState('');
  const [msg, setMsg] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  const [armed, setArmed] = React.useState(null); // agent id whose Remove is waiting for a second tap
  const [busy, setBusy] = React.useState(null);
  const [hidden, setHidden] = React.useState(false);
  const load = React.useCallback(async () => {
    try { setD(await portal('agents')); setErr(''); } catch (x) {
      if (x.status === 403 && x.code === 'not_allowed') setHidden(true);
      else setErr(x.message || 'Could not load the agents.');
    }
  }, []);
  React.useEffect(() => { load(); }, [load]);
  if (hidden) return null;

  const act = async (route, a, done) => {
    setBusy(a.id); setErr(''); setMsg('');
    try {
      const r = await portal(route, { method: 'POST', body: { member_id: a.id } });
      setMsg(r.message || done); setArmed(null); load();
    } catch (x) { setErr(x.message || 'That did not work. Try again.'); } finally { setBusy(null); }
  };
  const agents = d?.agents || [];
  return (
    <section className="ls-card enf-agents" aria-labelledby="enf-agents-title" data-testid="enf-agents">
      <div className="ls-card-head">
        <h3 id="enf-agents-title" className="ls-card-title">Agents</h3>
        {d && !adding && <button type="button" className="pq-btn pq-btn--primary" onClick={() => { setAdding(true); setMsg(''); }}>Add agent</button>}
      </div>
      <p className="ls-note">The people who sign in to place and release LotLogic's boots. They see the boots on cars and the properties they cover here.</p>
      {msg && <p className="enf-ok" role="status">{msg}</p>}
      {err && <p className="enf-err" role="alert">{err}</p>}
      {!d && !err && <p className="ls-note">Loading agents…</p>}
      {adding && d && (
        <AddAgentForm onCancel={() => setAdding(false)} onDone={(m) => { setAdding(false); setMsg(m); load(); }} />
      )}
      {d && agents.length === 0 && !adding && <p className="ls-note">No agents yet. Add one so a driver or dispatcher can sign in.</p>}
      <ul className="enf-agent-list">
        {agents.map(a => {
          const st = agentStatus(a);
          return (
            <li key={a.id} className="enf-agent" data-testid="enf-agent">
              <div className="enf-agent-main">
                <span className="enf-boot-name">{a.name}</span>
                <span className="enf-boot-meta">
                  <Chip tone="info">{agentRoleLabel(a.role)}</Chip>
                  <Chip tone={st.tone}>{st.label}</Chip>
                  <span className="enf-muted">{a.email}{a.phone ? ` · ${a.phone}` : ''}</span>
                </span>
                <span className="enf-muted">{agentCoverage(a)}</span>
              </div>
              <div className="enf-actions">
                <button type="button" className="pq-btn" disabled={busy === a.id} onClick={() => act('agent-resend', a, 'Sent a new set-password link.')}>Resend set-password email</button>
                {armed === a.id ? (
                  <>
                    <button type="button" className="pq-btn pq-btn--danger" disabled={busy === a.id} onClick={() => act('agent-remove', a, 'Removed.')}>Remove {a.name} and sign them out</button>
                    <button type="button" className="pq-btn pq-btn--quiet" onClick={() => setArmed(null)}>Keep</button>
                  </>
                ) : (
                  <button type="button" className="pq-btn pq-btn--quiet" disabled={busy === a.id} onClick={() => setArmed(a.id)}>Remove</button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ── the Enforcement tab's own tabs ─────────────────────────────
// Owner, 2026-12-24: "organize the enforcement panel so everything is under tabs ... needs to be simplified".
// Admins: Boots · Requests · Payments · Agents. Agents: Boots · Requests · Properties. No pay sticker (owner, 2026-12-24).
const ENF_TAB_KEY = 'lotlogic_enf_tab';
/** A driver's own lots for Boot a car; every property when none is assigned. */
export function myLots(properties) {
  const all = properties || [];
  const mine = all.filter(p => p.assigned === true);
  return mine.length ? mine : all;
}
const ADMIN_TABS = [{ id: 'boots', label: 'Boots' }, { id: 'requests', label: 'Requests' }, { id: 'payments', label: 'Payments' }, { id: 'agents', label: 'Agents' }];
const AGENT_TABS = [{ id: 'boots', label: 'Boots' }, { id: 'requests', label: 'Requests' }, { id: 'properties', label: 'Properties' }];

function EnfTabs({ tabs, value, onChange }) {
  const onKey = (e) => {
    const i = tabs.findIndex(t => t.id === value);
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = tabs[(Math.max(0, i) + step + tabs.length) % tabs.length];
    onChange(next.id);
    requestAnimationFrame(() => document.getElementById(`enf-tab-${next.id}`)?.focus());
  };
  return (
    <div className="pp-tabbar" style={{ marginBottom: 14 }}>
      <div className="pp-tabs" role="tablist" aria-label="Enforcement" onKeyDown={onKey}>
        {tabs.map(t => (
          <button key={t.id} id={`enf-tab-${t.id}`} type="button" role="tab" className="pp-tab" aria-selected={value === t.id}
            aria-controls="enf-panel" tabIndex={value === t.id ? 0 : -1} onClick={() => onChange(t.id)} data-testid={`enf-tab-${t.id}`}>
            <span className="pp-tab-long">{t.label}{t.count ? ` (${t.count})` : ''}</span>
            <span className="pp-tab-short">{t.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// `bootsOnly`: a LotLogic driver's Boots tab (owner, 2026-12-27: "cameras and boots ... nothing else"): his boots,
// Boot a car on his lots, and a Sign out (he has no Account tab).
export default function EnforcementPage({ agent = false, bootsOnly = false, onLogout = null }) {
  const [placements, setPlacements] = React.useState(null);
  const [me, setMe] = React.useState(null);
  const [properties, setProperties] = React.useState(null);
  const [propsErr, setPropsErr] = React.useState('');
  const [pausesUnknown, setPausesUnknown] = React.useState(false); // boot-portal could not read the pauses
  const [err, setErr] = React.useState('');
  const [open, setOpen] = React.useState(null);
  const [placing, setPlacing] = React.useState(false);
  const [checking, setChecking] = React.useState(false);
  const [placeStart, setPlaceStart] = React.useState(null); // a plate check handed to Boot a car
  const [asOf, setAsOf] = React.useState(null);
  const tabs = bootsOnly ? [{ id: 'boots', label: 'Boots' }] : agent ? AGENT_TABS : ADMIN_TABS;
  const [tab, setTabState] = React.useState(() => {
    let t = null;
    try { t = localStorage.getItem(ENF_TAB_KEY); } catch { /* none kept */ }
    return tabs.some(x => x.id === t) ? t : 'boots';
  });
  const setTab = (t) => { setTabState(t); try { localStorage.setItem(ENF_TAB_KEY, t); } catch { /* not kept */ } };

  const load = React.useCallback(async () => {
    try {
      const r = await portal('placements');
      setPlacements(r.placements || []); setMe(r.me || null); setErr(''); setAsOf(new Date().toISOString());
    } catch (x) {
      setErr(x.message || 'Could not load the boots on cars.');
    }
  }, []);
  const square = useSquareReturn(() => load());
  React.useEffect(() => { if (square.openId) { setOpen(square.openId); setTabState('boots'); } }, [square.openId]);
  // The properties, each with its `paused_until`: on open and again whenever a
  // placement starts, so a pause set since is said before the photo.
  const loadProperties = React.useCallback(() => portal('properties')
    .then(r => { setProperties(r.properties || []); setPausesUnknown(!!r.pauses_unknown); setPropsErr(''); })
    .catch(x => { setProperties(prev => prev || []); setPropsErr(x.message || 'Could not load your properties.'); }), []);
  React.useEffect(() => {
    load();
    loadProperties();
    const id = setInterval(load, REFRESH_MS);
    return () => clearInterval(id);
  }, [load, loadProperties]);
  React.useEffect(() => { if (placing) loadProperties(); }, [placing, loadProperties]);

  const bootLots = bootsOnly ? myLots(properties) : (properties || []);
  if (placing) {
    return (
      <section className="ls ls--blue enf" aria-label="Enforcement" data-testid="enforcement-page">
        <PlaceFlow properties={bootLots} pausesUnknown={pausesUnknown} me={me} start={placeStart}
          onChanged={load} onExit={(id) => { setPlacing(false); setPlaceStart(null); setOpen(id); load(); window.scrollTo(0, 0); }} />
      </section>
    );
  }
  if (checking) {
    return (
      <section className="ls ls--blue enf" aria-label="Enforcement" data-testid="enforcement-page">
        <PlateCheckFlow properties={bootLots} onExit={() => { setChecking(false); window.scrollTo(0, 0); }}
          onBoot={(start) => { setPlaceStart(start); setChecking(false); setPlacing(true); window.scrollTo(0, 0); }} />
      </section>
    );
  }

  const list = sortPlacements(placements);
  const counts = placementCounts(placements);
  return (
    <section className="ls ls--blue enf" aria-label="Enforcement" data-testid="enforcement-page">
      <div className="ls-head">
        <h2 className="pq-title">{bootsOnly ? 'Boots' : 'Enforcement'}</h2>
        <div className="ls-asof">
          <span>{asOf ? `Updated ${ago(asOf)}` : ''}</span>
          <span aria-hidden="true"> · </span>
          <button type="button" className="ls-refresh" onClick={load}>Refresh</button>
        </div>
      </div>
      {!bootsOnly && <EnfTabs tabs={tabs.map(t => (t.id === 'boots' && counts.onCars ? { ...t, count: counts.onCars } : t))} value={tab} onChange={setTab} />}

      {err && <div className="pq-banner" role="status">{err}</div>}
      {square.note && (
        <p className={square.note.tone === 'err' ? 'enf-err' : square.note.tone === 'ok' ? 'enf-ok' : 'enf-muted'} role="status" data-testid="square-return">
          {square.note.text}
        </p>
      )}

      <div id="enf-panel" role="tabpanel" aria-labelledby={`enf-tab-${tab}`}>
        {tab === 'boots' && (
          <>
            {placements === null && !err && <p className="ls-note">Loading the boots on cars…</p>}
            {placements && (
              <>
                <div className="enf-actions">
                  <button type="button" className="pq-btn pq-btn--primary" data-testid="boot-a-car" onClick={() => { setPlacing(true); window.scrollTo(0, 0); }}>Boot a car</button>
                  <button type="button" className="pq-btn" data-testid="check-a-plate" onClick={() => { setChecking(true); window.scrollTo(0, 0); }}>Check a plate</button>
                </div>
                <dl className="ls-tiles ls-tiles--wrap" aria-label="Boots on cars">
                  <div className="ls-tile"><dt className="ls-tile-l">On cars</dt><dd className="ls-tile-n">{counts.onCars}</dd></div>
                  <div className="ls-tile"><dt className="ls-tile-l">To take off</dt><dd className="ls-tile-n">{counts.toRemove}</dd></div>
                </dl>
                {list.length === 0 && <p className="ls-note">No boots on cars, and none taken off today.</p>}
                <ul className="enf-list">
                  {list.map(p => {
                    const st = placementStatus(p);
                    const isOpen = open === p.id;
                    const when = onCar(p.status) ? `placed ${ago(p.applied_at)}` : p.unlocked_at ? `taken off ${ago(p.unlocked_at)}` : '';
                    const sub = [p.property, bootNo(p.boot_number), when].filter(Boolean).join(' · ');
                    return (
                      <li key={p.id} className={`ls-card enf-boot${isOpen ? ' is-open' : ''}`} data-testid="placement-row">
                        <button type="button" className="enf-boot-head" onClick={() => setOpen(isOpen ? null : p.id)} aria-expanded={isOpen}>
                          <span className="enf-boot-name enf-mono">{p.plate_text}{p.plate_state ? ` ${p.plate_state}` : ''}</span>
                          <span className="enf-boot-meta">
                            <Chip tone={STATUS_TONE[st.tone]}>{st.text}</Chip>
                            {sub && <span className="enf-muted">{sub}</span>}
                          </span>
                        </button>
                        {isOpen && <PlacementDetail placementId={p.id} admin={!agent} onChanged={load} />}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        )}
        {tab === 'requests' && (properties !== null
          // a driver sends boot requests only for his lots (`assigned`, boot-portal listProperties)
          ? <BootRequestsSection properties={properties.filter(p => p.assigned !== false)} />
          : <p className="ls-note">Loading…</p>)}
        {tab === 'properties' && agent && (
          <>
            <PropertiesCard properties={properties} error={propsErr} />
            <StripMallCamerasCard />
          </>
        )}
        {tab === 'payments' && !agent && <PaymentsLog />}
        {tab === 'agents' && !agent && <AgentsPanel />}
      </div>
      {bootsOnly && onLogout && (
        <p style={{ marginTop: 24, textAlign: 'center' }}>
          <button type="button" className="ls-refresh" data-testid="bootman-sign-out" onClick={onLogout}>Sign out</button>
        </p>
      )}
    </section>
  );
}
