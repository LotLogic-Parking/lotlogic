import React from 'react';
import { portal, shrinkPhoto, uploadPlacementFile } from '../../lib/enforcement.js';
import { normPlate, plateCheckNotes, plateVerdictView } from '../../agent/logic.js';
import { fmtETStamp } from '../../lib/holdTime.js';
import { telHref } from '../../lib/permitsQueue.js';

// Check a plate (owner, 2027-01-02): type or photograph a plate at the property you're at, and see first whether the
// car is in violation and why, then who it belongs to. Read only: it changes nothing.
const LAST_PROPERTY = 'lotlogic_boot_property';

function Row({ label, value, children }) {
  if (!value && !children) return null;
  return <div><dt>{label}</dt><dd>{children || value}</dd></div>;
}

function PassCard({ p, kind }) {
  const title = kind === 'resident'
    ? `Resident${p.unit ? ` · Unit ${p.unit}` : ''}`
    : `Visitor${p.host_unit ? ` · Parking pass from Unit ${p.host_unit}` : ''}`;
  const state = kind === 'resident'
    ? (p.live === 'approved' ? 'Approved' : p.live === 'pending' ? 'Waiting for the office' : p.status === 'rejected' ? 'Not approved' : p.status)
    : (p.live ? `Until ${fmtETStamp(p.valid_until)}` : p.ended_at ? `Ended ${fmtETStamp(p.ended_at)}` : p.status);
  return (
    <li className={`pc-pass${p.live ? ' is-live' : ''}`} data-testid="plate-check-pass">
      <p className="pc-pass-title">{title}</p>
      <dl className="pc-facts">
        <Row label="Status" value={state} />
        <Row label="Name" value={p.name} />
        {kind === 'visitor' && <Row label="Visiting" value={[p.host_name, p.host_unit ? `Unit ${p.host_unit}` : null].filter(Boolean).join(', ')} />}
        <Row label="Vehicle" value={p.vehicle} />
        <Row label="Plate on file" value={p.plate} />
        {kind === 'visitor' && <Row label="Spot" value={p.spot} />}
        <Row label="Phone" value={p.phone}>{p.phone ? <a href={telHref(p.phone)}>{p.phone}</a> : null}</Row>
        {kind === 'resident' && <Row label="Reason" value={p.reject_reason} />}
      </dl>
    </li>
  );
}

export default function PlateCheck({ properties }) {
  const lots = properties || [];
  const [propertyId, setPropertyId] = React.useState('');
  const [plate, setPlate] = React.useState('');
  const [busy, setBusy] = React.useState('');   // '', 'photo', 'check'
  const [err, setErr] = React.useState('');
  const [result, setResult] = React.useState(null);
  const inputRef = React.useRef(null);

  React.useEffect(() => {
    if (propertyId && lots.some(p => p.id === propertyId)) return;
    let last = '';
    try { last = localStorage.getItem(LAST_PROPERTY) || ''; } catch { /* private mode */ }
    setPropertyId(lots.some(p => p.id === last) ? last : lots[0]?.id || '');
  }, [lots, propertyId]);

  const check = async (p = plate, prop = propertyId) => {
    const want = normPlate(p);
    if (!want) { setErr('Type the plate.'); return; }
    if (!prop) { setErr('Pick the property you\'re at.'); return; }
    setBusy('check'); setErr(''); setResult(null);
    try {
      setResult(await portal('plate-check', { query: { plate: want, property_id: prop } }));
      try { localStorage.setItem(LAST_PROPERTY, prop); } catch { /* private mode */ }
    } catch (x) { setErr(x.message || 'Could not check the plate. Try again.'); } finally { setBusy(''); }
  };

  const photo = async (file) => {
    if (!file) return;
    setBusy('photo'); setErr(''); setResult(null);
    try {
      const path = await uploadPlacementFile(await shrinkPhoto(file), 'plate');
      const read = (await portal('read-plate', { method: 'POST', body: { photo_path: path } })).read;
      if (!read?.plate) { setErr("Couldn't read the plate in that photo. Type it."); inputRef.current?.focus(); return; }
      setPlate(read.plate);
      await check(read.plate);
    } catch (x) { setErr(x.message || 'The photo did not upload. Type the plate.'); } finally { setBusy(b => (b === 'photo' ? '' : b)); }
  };

  const view = plateVerdictView(result);
  const notes = plateCheckNotes(result);
  return (
    <section className="ls-card pc" aria-labelledby="pc-title" data-testid="plate-check">
      <h3 id="pc-title" className="pc-title">Check a plate</h3>
      <form className="pc-form" onSubmit={(e) => { e.preventDefault(); check(); }}>
        {lots.length > 1 && (
          <label className="pq-field"><span className="pq-label">Property you're at</span>
            <select className="br-input" value={propertyId} onChange={(e) => { setPropertyId(e.target.value); setResult(null); }}>
              {lots.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        <label className="pq-field"><span className="pq-label">Plate</span>
          <input ref={inputRef} className="br-input br-input--plate pc-plate" value={plate} autoComplete="off" autoCapitalize="characters"
            spellCheck={false} inputMode="text" enterKeyHint="search" placeholder="ABC1234" aria-label="Plate"
            onChange={(e) => { setPlate(e.target.value.toUpperCase()); setResult(null); }} />
        </label>
        <div className="pc-buttons">
          <button type="submit" className="pq-btn pq-btn--primary" disabled={!!busy}>{busy === 'check' ? 'Checking…' : 'Check'}</button>
          <label className={`pq-btn pc-photo${busy ? ' is-disabled' : ''}`}>
            {busy === 'photo' ? 'Reading…' : 'Photo of plate'}
            <input type="file" accept="image/*" capture="environment" disabled={!!busy} hidden
              onChange={(e) => { photo(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
      </form>
      {err && <p className="enf-err" role="alert">{err}</p>}
      {view && (
        <div className="pc-result" aria-live="polite">
          <div className={`pc-verdict ${view.violation ? 'is-violation' : 'is-ok'}`} data-testid="plate-check-verdict">
            <p className="pc-verdict-kicker">{result.plate} · {result.property?.name}</p>
            <p className="pc-verdict-title">{view.violation ? 'Violation' : `${view.title}: not a violation`}</p>
            <p className="pc-verdict-reason">{view.reason}</p>
          </div>
          {notes.length > 0 && <ul className="pc-notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {(result.residents.length > 0 || result.visitors.length > 0) && (
            <ul className="pc-passes">
              {result.residents.map(p => <PassCard key={p.id} p={p} kind="resident" />)}
              {result.visitors.map(p => <PassCard key={p.id} p={p} kind="visitor" />)}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
