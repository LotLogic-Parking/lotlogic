import React from 'react';
import { portal, shrinkPhoto, uploadPlacementFile } from '../../lib/enforcement.js';
import { checkBootPlate } from '../../lib/requestsApi.js';
import LiveScanner from './LiveScanner.jsx';
import { canScanLive } from '../../lib/plateScan.js';
import { bootStart, canCheck, checkErrorText, checkPlate, checkPresentation, checkSuggestions, PLATE_MAX, scanNote } from '../../lib/plateCheck.js';

// ── Check a plate: scan it, and see whether the car is registered ──
//
// Before a boot goes on, the agent picks the property and points the phone at
// the plate: the live scanner (LiveScanner.jsx) reads the camera a frame at a
// time and locks on the plate, and the backend answers for that plate at that
// property (`GET /boot-approvals/plate-check`): a parking pass, a hold, a
// pause, a strip mall's do-not-tow list, or nothing. The frame that read the
// plate goes up as the placement's plate photo (boot-portal photo-url kind
// "plate"). Where the live camera cannot run (blocked, or a browser without
// it) the agent takes a photo instead, read by boot-portal read-plate. The
// plate can always be typed or corrected; a changed plate clears the answer,
// so the card is always about the plate on screen. "Boot this car" opens Boot a car with the
// property, the photo and the read carried over. Pure half: lib/plateCheck.js.

const LAST_PROPERTY = 'lotlogic_boot_property'; // shared with Boot a car (EnforcementPage.jsx)
const TONE = {
  go: { background: 'var(--verdict-go)', color: '#0E0F11' },
  stop: { background: 'var(--verdict-stop)', color: '#F5F5F0' },
  amber: { background: 'var(--accent)', color: 'var(--verdict-amber-ink)' },
};

function readLast() {
  try { return localStorage.getItem(LAST_PROPERTY) || ''; } catch { return ''; }
}

export default function PlateCheckFlow({ properties, onExit, onBoot }) {
  const [propertyId, setPropertyId] = React.useState('');
  const [plate, setPlate] = React.useState('');
  const [shot, setShot] = React.useState(null);       // {path, preview, read, saving}: the plate photo, once scanned
  const [mode, setMode] = React.useState(() => (canScanLive() ? 'live' : 'photo')); // the live scanner, or a photo
  const [scanOn, setScanOn] = React.useState(true);   // the live scanner is looking for a plate
  const [cameraNote, setCameraNote] = React.useState('');
  const [scanning, setScanning] = React.useState(''); // '' | 'uploading' | 'reading'
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState(null);
  const [error, setError] = React.useState('');
  const seq = React.useRef(0); // only the newest check may fill the card

  // Start on the agent's only property, else the one they last booted or checked at.
  React.useEffect(() => {
    if (propertyId || !properties.length) return;
    const last = readLast();
    const pick = properties.length === 1 ? properties[0].id : properties.find(p => p.id === last)?.id;
    if (pick) setPropertyId(pick);
  }, [properties, propertyId]);

  const run = async (rawPlate, pid = propertyId) => {
    const p = checkPlate(rawPlate);
    if (!canCheck({ propertyId: pid, plate: p })) return;
    const mine = ++seq.current;
    setBusy(true); setError(''); setResult(null);
    try {
      const out = await checkBootPlate(pid, p);
      if (mine !== seq.current) return;
      setResult(out);
      try { localStorage.setItem(LAST_PROPERTY, pid); } catch { /* private mode */ }
    } catch (x) {
      if (mine === seq.current) setError(checkErrorText(x));
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  };

  const clearAnswer = () => { seq.current += 1; setResult(null); setError(''); setBusy(false); };

  const scan = async (file) => {
    if (!file) return;
    clearAnswer(); setScanning('uploading');
    try {
      const path = await uploadPlacementFile(await shrinkPhoto(file), 'plate');
      setScanning('reading');
      let read = null;
      try { read = (await portal('read-plate', { method: 'POST', body: { photo_path: path } })).read; } catch { /* the agent types it */ }
      setShot(prev => {
        if (prev?.preview) { try { URL.revokeObjectURL(prev.preview); } catch { /* already gone */ } }
        return { path, preview: URL.createObjectURL(file), read };
      });
      setScanning('');
      if (read?.plate) { setPlate(checkPlate(read.plate)); await run(read.plate); } else setPlate('');
    } catch (x) {
      setScanning(''); setError(x.message || 'The photo did not upload. Try again.');
    }
  };

  const dropShot = () => setShot(prev => {
    if (prev?.preview) { try { URL.revokeObjectURL(prev.preview); } catch { /* already gone */ } }
    return null;
  });
  // The live scanner locked on a plate: check it, and keep the frame as the plate photo.
  const onLiveRead = ({ read, blob }) => {
    setScanOn(false);
    const preview = URL.createObjectURL(blob);
    setShot(prev => {
      if (prev?.preview) { try { URL.revokeObjectURL(prev.preview); } catch { /* already gone */ } }
      return { path: null, preview, read, saving: true };
    });
    setPlate(checkPlate(read.plate));
    run(read.plate);
    uploadPlacementFile(blob, 'plate').catch(() => null)
      .then(path => setShot(cur => (cur?.preview === preview ? { ...cur, path, saving: false } : cur)));
  };
  const scanNext = () => { clearAnswer(); dropShot(); setPlate(''); setScanOn(true); };
  const toPhoto = (note = '') => { setCameraNote(note); setMode('photo'); };
  const toLive = () => { clearAnswer(); dropShot(); setPlate(''); setCameraNote(''); setScanOn(true); setMode('live'); };

  const pres = result ? checkPresentation(result) : null;
  const suggestions = checkSuggestions(result);
  const working = !!scanning || busy;

  return (
    <div className="enf-place enf-form" data-testid="plate-check">
      <button type="button" className="enf-back" onClick={onExit}>‹ Boots on cars</button>
      <h3 className="enf-place-title">Check a plate</h3>
      {properties.length
        ? (
          <label className="pq-field"><span className="pq-label">Property</span>
            <select value={propertyId} aria-label="Property" onChange={e => { setPropertyId(e.target.value); clearAnswer(); }}>
              <option value="">Select property</option>
              {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )
        : <p className="enf-warn">No properties are live yet.</p>}

      {mode === 'live' && propertyId && (
        <>
          <LiveScanner live={scanOn} lockedPlate={checkPlate(plate)} onRead={onLiveRead} onUnavailable={toPhoto} />
          <div className="enf-actions" style={{ justifyContent: 'center' }}>
            {!scanOn && <button type="button" className="pq-btn" data-testid="scan-next" onClick={scanNext}>Scan next car</button>}
            <button type="button" className="ls-refresh" data-testid="scan-use-photo" onClick={() => toPhoto('')}>Use a photo instead</button>
          </div>
        </>
      )}
      {mode === 'photo' && cameraNote && <p className="enf-warn" role="status" data-testid="scan-camera-note">{cameraNote}</p>}
      {mode === 'photo' && canScanLive() && !cameraNote && (
        <div className="enf-actions"><button type="button" className="ls-refresh" data-testid="scan-use-live" onClick={toLive}>Use the live scanner</button></div>
      )}
      {mode === 'photo' && (
      <label className={`pq-field enf-shot${shot ? ' is-filled' : ''}`}>
        <span className="pq-label">Scan the plate</span>
        {shot
          ? <span className="enf-shot-img"><img src={shot.preview} alt="" /><span className="enf-ok">Scanned ✓ · tap to scan another</span></span>
          : <span className="enf-muted">{scanning ? 'Working…' : 'Opens the camera. Close up, the whole plate in the frame.'}</span>}
        {/* capture: straight to the back camera, because this is a scan at the car, not a form filled in later. */}
        <input type="file" accept="image/*" capture="environment" data-testid="check-scan" disabled={!propertyId || working}
          aria-label="Scan the plate with the camera" onChange={e => { scan(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      )}
      {!propertyId && properties.length > 0 && <p className="enf-muted">Pick the property first.</p>}

      <p className="enf-muted" role="status" data-testid="check-scan-note">
        {scanning === 'uploading' ? 'Sending the photo…' : scanning === 'reading' ? 'Reading the plate…' : shot ? scanNote(shot.read) : 'Or type the plate.'}
      </p>
      <form className="enf-form-grid" onSubmit={e => { e.preventDefault(); run(plate); }}>
        <label className="pq-field"><span className="pq-label">Plate</span>
          <input value={plate} maxLength={PLATE_MAX + 4} autoComplete="off" autoCapitalize="characters" placeholder="ABC1234" className="enf-mono"
            data-testid="check-plate" disabled={!!scanning} onChange={e => { setPlate(e.target.value); clearAnswer(); }} />
        </label>
        <div className="enf-actions" style={{ alignItems: 'flex-end' }}>
          <button type="submit" className="pq-btn pq-btn--primary" data-testid="check-run" disabled={working || !canCheck({ propertyId, plate })}>
            {busy ? 'Checking…' : 'Check'}
          </button>
        </div>
      </form>

      {error && <div className="enf-notice enf-notice--ready" role="alert" data-testid="check-error"><div><b>Not checked</b><span>{error}</span></div></div>}

      {pres && (
        <>
          <div role="status" aria-live="polite" data-testid="check-verdict" data-verdict={result.verdict}
            style={{ ...TONE[pres.tone], borderRadius: 12, padding: '22px 18px', textAlign: 'center' }}>
            <div style={{ fontWeight: 800, fontSize: 28, letterSpacing: '-.01em' }}>{pres.signal}</div>
            <div style={{ fontSize: 14, marginTop: 8, lineHeight: 1.45 }}>{pres.reason}</div>
            {pres.car && <div style={{ fontSize: 14, marginTop: 6, fontWeight: 700 }}>Car on the parking pass: {pres.car}</div>}
            {pres.after && <div style={{ fontSize: 13, marginTop: 6, opacity: .85 }}>{pres.after}</div>}
            <div className="enf-mono" style={{ display: 'inline-block', marginTop: 12, padding: '6px 14px', borderRadius: 8, border: '1px solid currentColor', fontSize: 18, fontWeight: 700, letterSpacing: '.08em' }}>{result.plate}</div>
          </div>
          <p className="enf-muted" style={{ textAlign: 'center' }}>
            {result.property_name} · checked just now · logged. Make sure the plate above matches the car.
          </p>
          {suggestions.length > 0 && (
            <div data-testid="check-suggestions">
              <p className="pq-label">No exact match. Closest plates on file here:</p>
              <div className="enf-actions">
                {suggestions.map(s => (
                  <button key={s.plate} type="button" className="pq-btn" aria-label={`Check plate ${s.plate}`}
                    onClick={() => { setPlate(s.plate); run(s.plate); }}>
                    <span className="enf-mono">{s.plate}</span>{s.label ? ` · ${s.label}` : ''}
                  </button>
                ))}
              </div>
            </div>
          )}
          {pres.canBoot && (
            <div className="enf-actions">
              <button type="button" className="pq-btn pq-btn--primary" data-testid="check-boot" disabled={!!shot?.saving}
                onClick={() => onBoot(bootStart({ propertyId, plate: result.plate, shot }))}>
                {shot?.saving ? 'Saving the photo…' : 'Boot this car'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
