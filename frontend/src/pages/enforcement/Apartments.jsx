import React from 'react';
import { addressMapUrl, portal } from '../../lib/enforcement.js';
import { fmtETStamp } from '../../lib/holdTime.js';
import { telHref } from '../../lib/permitsQueue.js';

// A driver's apartments, read only (owner, 2027-01-02: Jake "needs to be able to see the properties for those
// apartments but not be able to make changes … full list of passes and cameras and everything you'd want to see").
// GET /boot-portal/property-view; nothing on this screen writes.

const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function matches(q, row) {
  if (!q) return true;
  const n = norm(q);
  const text = [row.plate, row.unit, row.host_unit, row.name, row.host_name, row.vehicle].filter(Boolean).join(' ').toLowerCase();
  return (n && norm(row.plate).includes(n)) || text.includes(q.trim().toLowerCase());
}

function Person({ r, kind }) {
  const title = kind === 'resident'
    ? `Resident${r.unit ? ` · Unit ${r.unit}` : ''}${r.pending ? ' · waiting for the office' : ''}`
    : `Visitor${r.host_unit ? ` · Parking pass from Unit ${r.host_unit}` : ''}`;
  const when = kind === 'resident' ? null
    : r.ended_at && kind === 'ended' ? `Ended ${fmtETStamp(r.ended_at)}` : r.valid_until ? `Until ${fmtETStamp(r.valid_until)}` : null;
  return (
    <li className={`ap-row${kind === 'ended' ? ' is-ended' : ''}`} data-testid={`apt-${kind}`}>
      <span className="ap-plate enf-mono">{r.plate || '—'}</span>
      <span className="ap-main">
        <b>{kind === 'ended' ? title.replace(/^Visitor/, 'Visitor (ended)') : title}</b>
        <span className="enf-muted">{[r.name, r.vehicle, when, r.spot ? `Spot ${r.spot}` : null].filter(Boolean).join(' · ')}</span>
        {kind !== 'resident' && r.host_name && <span className="enf-muted">Visiting {r.host_name}</span>}
        {r.phone && <a href={telHref(r.phone)}>{r.phone}</a>}
      </span>
    </li>
  );
}

function Section({ title, rows, kind, q, empty }) {
  const shown = rows.filter(r => matches(q, r));
  return (
    <section className="ap-sec">
      <h4 className="ap-sec-title">{title} <span className="enf-muted">({q ? shown.length + ' of ' + rows.length : rows.length})</span></h4>
      {shown.length === 0 ? <p className="ls-note">{q ? 'No match.' : empty}</p>
        : <ul className="ap-list">{shown.map(r => <Person key={r.id} r={r} kind={kind} />)}</ul>}
    </section>
  );
}

function ApartmentDetail({ id, onBack }) {
  const [d, setD] = React.useState(null);
  const [err, setErr] = React.useState('');
  const [q, setQ] = React.useState('');
  const load = React.useCallback(async () => {
    setErr('');
    try { setD(await portal('property-view', { query: { property_id: id } })); } catch (x) { setErr(x.message || 'Could not load this apartment.'); }
  }, [id]);
  React.useEffect(() => { load(); }, [load]);
  const p = d?.property;
  const dir = p?.address ? addressMapUrl(p.address) : null;
  return (
    <section className="ls-card ap" data-testid="apt-detail">
      <button type="button" className="enf-back" onClick={onBack}>‹ My apartments</button>
      {err && <p className="enf-err" role="alert">{err}</p>}
      {!d && !err && <p className="ls-note">Loading…</p>}
      {p && (
        <>
          <h3 className="ap-title">{p.name}</h3>
          {p.address && <p className="enf-muted" style={{ margin: 0 }}>{p.address}{dir ? <> · <a href={dir} target="_blank" rel="noreferrer">Directions</a></> : null}</p>}
          {p.paused_until && <p className="pc-notes" style={{ listStyle: 'none', paddingLeft: 14 }}>Enforcement is paused here until {fmtETStamp(p.paused_until)}. Don't boot.</p>}
          <p className="ls-note" style={{ margin: 0 }}>View only. Live cameras for this apartment are on the Cameras tab.</p>
          <label className="pq-field"><span className="pq-label">Search</span>
            <input className="br-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Plate, unit or name" autoComplete="off" aria-label="Search passes" />
          </label>
          <Section title="Residents" rows={d.residents} kind="resident" q={q} empty="No residents registered." />
          <Section title="Visitors parked now" rows={d.visitors} kind="visitor" q={q} empty="No live visitor parking passes." />
          <Section title="Visitors whose parking pass ended in the last 24 hours" rows={d.ended_today} kind="ended" q={q} empty="None." />
          <section className="ap-sec">
            <h4 className="ap-sec-title">Do not tow <span className="enf-muted">({d.do_not_tow.length})</span></h4>
            {d.do_not_tow.length === 0 ? <p className="ls-note">Nothing on the list.</p> : (
              <ul className="ap-list">{d.do_not_tow.map(x => (
                <li key={x.plate_text} className="ap-row"><span className="ap-plate enf-mono">{x.plate_text}</span><span className="ap-main">{x.note || ''}</span></li>
              ))}</ul>
            )}
          </section>
          <button type="button" className="ls-refresh" onClick={load}>Refresh</button>
        </>
      )}
    </section>
  );
}

export default function Apartments({ properties, error }) {
  const [open, setOpen] = React.useState(null);
  if (open) return <ApartmentDetail id={open} onBack={() => setOpen(null)} />;
  return (
    <section className="ls-card enf-props" data-testid="apt-list">
      <div className="ls-card-head"><h3 className="ls-card-title">My apartments</h3></div>
      <p className="ls-note">Who's registered at each one. View only.</p>
      {error && <p className="enf-err" role="alert">{error}</p>}
      {properties === null && !error && <p className="ls-note">Loading…</p>}
      {properties?.length === 0 && <p className="enf-warn">No apartments are assigned to you yet. Ask dispatch.</p>}
      <ul className="enf-prop-list">
        {(properties || []).map(p => (
          <li key={p.id}>
            <button type="button" className="enf-prop ap-pick" onClick={() => { setOpen(p.id); window.scrollTo(0, 0); }} data-testid="apt-open">
              <span className="enf-boot-name">{p.name}</span>
              {p.address && <span className="enf-muted">{p.address}</span>}
              {p.paused_until && <span className="enf-warn">Paused</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
