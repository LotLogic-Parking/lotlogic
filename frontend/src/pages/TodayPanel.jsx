import React, { useState, useEffect, useCallback, useRef } from 'react';
import { ago } from '../lib/enforcement.js';
import { opsFetch, tiles, placementLine, STATUS_LABEL, camerasSilentFirst, mapLayout, REFRESH_MS } from '../lib/ops.js';

// ── Admin › Today: is everything working, and what needs us now ───
// Platform admins only (AdminConsolePage is gated on isPlatformAdmin, and
// admin-ops checks is_platform_admin again). Reloads every 60 s while visible.
// Keyed boots are not registered (owner, 2026-12-14): Equipment lists the boots
// on cars now (open placements), not a fleet, and nothing is assigned here.

const AMBER = '#F59E0B';
const DOT = { red: 'var(--red)', amber: AMBER, grey: 'var(--text-faint)', green: 'var(--green)' };
const TONE = { good: 'var(--green)', bad: 'var(--red)', warn: AMBER, neutral: 'var(--border)' };

const CSS = `
.today { display: grid; gap: 18px; }
.today .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.today-tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.today-card { background: var(--bg-card); border: 1px solid var(--border); border-radius: 12px; }
.today-tile { padding: 14px 16px; border-left-width: 4px; }
.today-two { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 18px; align-items: start; }
.today-row { display: flex; gap: 12px; align-items: center; padding: 12px 16px; border-top: 1px solid var(--border-subtle); }
.today-row:first-child { border-top: none; }
.today-btn { background: transparent; color: var(--text-primary); border: 1px solid var(--border); border-radius: 8px; padding: 7px 12px; font-size: 12px; font-weight: 700; cursor: pointer; white-space: nowrap; }
.today-btn:disabled { opacity: .45; cursor: not-allowed; }
.today-h { font-size: 13px; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; color: var(--text-faint); margin: 0 0 10px; }
.today-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.today-table th { text-align: left; font-size: 11px; color: var(--text-faint); text-transform: uppercase; letter-spacing: .04em; padding: 10px 12px; }
.today-table td { padding: 11px 12px; border-top: 1px solid var(--border-subtle); color: var(--text-primary); }
.today-table tr.click { cursor: pointer; }
.today-table tr.click:hover td { background: var(--bg-primary); }
.today-pcards { display: none; }
@media (max-width: 860px) {
  .today-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .today-two { grid-template-columns: minmax(0, 1fr); }
  .today-table-wrap { display: none; }
  .today-pcards { display: grid; gap: 10px; }
}
`;

function Dot({ color, size = 10 }) {
  return <span aria-hidden="true" style={{ flex: '0 0 auto', width: size, height: size, borderRadius: '50%', background: color, display: 'inline-block' }} />;
}

function Chip({ children }) {
  return <span style={{ flex: '0 0 auto', fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 999, border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>{children}</span>;
}

function propertyHref(id) { return `/app?property=${encodeURIComponent(id)}`; }

function Tiles({ data }) {
  return (
    <div className="today-tiles">
      {tiles(data).map(t => (
        <div key={t.key} className="today-card today-tile" style={{ borderLeftColor: TONE[t.tone] }} data-testid={`tile-${t.key}`}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '.05em' }}>{t.label}</div>
          <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--text-primary)', marginTop: 4 }}>{t.value}</div>
          {t.sub && <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{t.sub}</div>}
        </div>
      ))}
    </div>
  );
}

function Needs({ needs, onShowPlacement }) {
  return (
    <section>
      <h2 className="today-h">Needs you{needs.length ? ` · ${needs.length}` : ''}</h2>
      <div className="today-card">
        {needs.length === 0 && <div style={{ padding: 18, fontSize: 14, color: 'var(--text-secondary)' }}>Nothing needs you right now.</div>}
        {needs.map(n => (
          <div key={n.key} className="today-row" data-testid="need">
            <Dot color={n.severity === 'red' ? 'var(--red)' : AMBER} />
            <div style={{ flex: '1 1 auto', minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}>
                <span className="sr-only">{n.severity === 'red' ? 'Urgent: ' : 'Warning: '}</span>{n.title}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{n.detail}{n.at ? ` · ${ago(n.at)}` : ''}</div>
            </div>
            {n.action?.type === 'placement' && <button className="today-btn" onClick={() => onShowPlacement(n.action.id)}>Show car</button>}
            {n.action?.type === 'property' && <a className="today-btn" style={{ textDecoration: 'none' }} href={propertyHref(n.action.id)}>Open property</a>}
          </div>
        ))}
      </div>
    </section>
  );
}

function PlacementDetail({ p }) {
  const kv = (k, v) => v == null || v === '' ? null : (
    <div style={{ display: 'flex', gap: 10, fontSize: 13, padding: '3px 0' }}>
      <div style={{ width: 110, flex: '0 0 auto', color: 'var(--text-faint)' }}>{k}</div>
      <div style={{ color: 'var(--text-primary)', minWidth: 0, wordBreak: 'break-word' }}>{v}</div>
    </div>
  );
  const pos = p.position;
  return (
    <div style={{ padding: '4px 16px 16px 38px' }} data-testid="placement-detail">
      {kv('Property', p.property || '—')}
      {kv('Boot number', p.boot_number)}
      {kv('Placed', `${p.applied_at ? ago(p.applied_at) : '—'}${p.applied_by ? ` by ${p.applied_by}` : ''}`)}
      {kv('Paid', p.paid_at ? ago(p.paid_at) : 'Not paid')}
      {p.released_at && kv('Released', ago(p.released_at))}
      {pos && kv('Position', <a href={`https://maps.google.com/?q=${pos.lat},${pos.lon}`} target="_blank" rel="noreferrer" style={{ color: 'var(--accent-text)' }}>Where it was placed</a>)}
      {kv('Company', p.company)}
    </div>
  );
}

function Equipment({ data, openBoot, setOpenBoot }) {
  const [tab, setTab] = useState('boots');
  const rowRefs = useRef({});
  useEffect(() => {
    if (!openBoot) return;
    setTab('boots');
    const el = rowRefs.current[openBoot];
    if (el?.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [openBoot]);
  const boots = data.placements || [];
  const cams = camerasSilentFirst(data.cameras);
  const tabBtn = (id, label) => (
    <button role="tab" aria-selected={tab === id} onClick={() => setTab(id)} style={{ background: tab === id ? 'var(--bg-primary)' : 'transparent', color: tab === id ? 'var(--text-primary)' : 'var(--text-faint)', border: 'none', borderBottom: `2px solid ${tab === id ? 'var(--accent)' : 'transparent'}`, padding: '10px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>{label}</button>
  );
  return (
    <section>
      <h2 className="today-h">Equipment</h2>
      <div className="today-card" style={{ overflow: 'hidden' }}>
        <div role="tablist" style={{ display: 'flex', borderBottom: '1px solid var(--border)' }}>
          {tabBtn('boots', `Boots on cars · ${boots.length}`)}
          {tabBtn('cameras', `Cameras · ${cams.length}`)}
          {tabBtn('vehicles', 'Vehicles')}
        </div>
        {tab === 'boots' && (boots.length ? boots.map(b => (
          <div key={b.id} ref={el => { rowRefs.current[b.id] = el; }} style={{ borderTop: '1px solid var(--border-subtle)', background: openBoot === b.id ? 'var(--bg-primary)' : 'transparent' }}>
            <button onClick={() => setOpenBoot(openBoot === b.id ? null : b.id)} aria-expanded={openBoot === b.id} data-testid={`boot-${b.id}`}
              style={{ display: 'flex', gap: 12, alignItems: 'center', width: '100%', textAlign: 'left', background: 'transparent', border: 'none', padding: '12px 16px', cursor: 'pointer', color: 'inherit' }}>
              <Dot color={DOT[b.dot]} />
              <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)', fontFamily: 'ui-monospace, Menlo, Consolas, monospace' }}>{b.plate_text || '—'}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{placementLine(b)}</div>
              </div>
              <Chip>{STATUS_LABEL[b.status] || b.status}</Chip>
            </button>
            {openBoot === b.id && <PlacementDetail p={b} />}
          </div>
        )) : <div style={{ padding: 18, fontSize: 13, color: 'var(--text-faint)' }}>No boots on cars.</div>)}
        {tab === 'cameras' && (cams.length ? cams.map(c => (
          <div key={c.id} className="today-row">
            <Dot color={c.silent ? 'var(--red)' : 'var(--green)'} />
            <div style={{ flex: '1 1 auto', minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}>{c.name || 'Camera'}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{c.property || 'No property'} · {c.silent ? 'silent, ' : ''}last heard {ago(c.last_at)}</div>
            </div>
          </div>
        )) : <div style={{ padding: 18, fontSize: 13, color: 'var(--text-faint)' }}>No active cameras.</div>)}
        {tab === 'vehicles' && <div style={{ padding: 18, fontSize: 13, color: 'var(--text-faint)' }}>Agent trucks will show here once they carry a tracker.</div>}
      </div>
    </section>
  );
}

function MapCard({ data, openBoot }) {
  const W = 400, H = 240;
  const { points, missing } = mapLayout(data, W, H);
  return (
    <section>
      <h2 className="today-h">Map</h2>
      <div className="today-card" style={{ padding: 12 }}>
        {points.length ? (
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Schematic map of properties and boots" style={{ display: 'block' }}>
            {points.filter(p => p.kind === 'property').map(p => (
              <g key={p.id}><rect x={p.x - 6} y={p.y - 6} width="12" height="12" rx="2" fill="none" stroke="var(--text-secondary)" strokeWidth="2" /><title>{p.name}</title></g>
            ))}
            {points.filter(p => p.kind === 'boot').map(p => (
              <g key={p.id}>
                {openBoot === p.id && <circle cx={p.x} cy={p.y} r="11" fill="none" stroke="var(--accent)" strokeWidth="2" />}
                <circle cx={p.x} cy={p.y} r="6" fill={DOT[p.dot] || 'var(--text-faint)'} /><title>{p.name}</title>
              </g>
            ))}
          </svg>
        ) : <div style={{ fontSize: 13, color: 'var(--text-faint)', padding: 8 }}>Nothing with a position yet.</div>}
        <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 6 }}>
          Squares are properties; dots are boots on cars, where they were placed (red paid and still on, amber released, grey waiting for payment). Schematic, not to scale.
          {missing > 0 ? ` ${missing} ${missing === 1 ? 'property has' : 'properties have'} no coordinates.` : ''}
        </div>
      </div>
    </section>
  );
}

function Agents({ officers }) {
  return (
    <section>
      <h2 className="today-h">Agents · {officers.length}</h2>
      <div className="today-card">
        {officers.length === 0 && <div style={{ padding: 18, fontSize: 13, color: 'var(--text-faint)' }}>No agents yet. Add them in Enforcement › Agents.</div>}
        {officers.map(o => (
          <div key={o.id} className="today-row">
            <div style={{ flex: '1 1 auto', minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}>{o.name}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{o.role} · {o.company || '—'} · signed in {ago(o.last_login_at)}</div>
            </div>
            <div style={{ textAlign: 'right', fontSize: 12, color: 'var(--text-secondary)' }}>{o.on_cars ? `${o.on_cars} ${o.on_cars === 1 ? 'boot' : 'boots'} on cars` : ''}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Properties({ properties }) {
  const go = id => { window.location.href = propertyHref(id); };
  const statusColor = p => (p.working === true ? 'var(--green-text)' : p.working === false ? 'var(--red)' : 'var(--text-faint)');
  return (
    <section>
      <h2 className="today-h">Properties · {properties.length}</h2>
      <div className="today-card today-table-wrap" style={{ overflowX: 'auto' }}>
        <table className="today-table">
          <thead><tr><th>Property</th><th>Status</th><th>Last plate read</th><th>On site</th><th>Passes</th><th>Requests</th><th>To review</th></tr></thead>
          <tbody>
            {properties.map(p => (
              <tr key={p.id} className="click" tabIndex={0} onClick={() => go(p.id)} onKeyDown={e => { if (e.key === 'Enter') go(p.id); }}>
                <td><div style={{ fontWeight: 700 }}>{p.name}</div><div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{(p.property_type || '').replace('_', ' ')}</div></td>
                <td style={{ color: statusColor(p), fontWeight: 700 }}>{p.status}</td>
                <td>{p.cameras ? ago(p.last_read_at) : '—'}</td>
                <td>{p.on_site ?? '—'}</td><td>{p.passes}</td><td>{p.requests}</td><td>{p.to_review}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="today-pcards">
        {properties.map(p => (
          <a key={p.id} href={propertyHref(p.id)} className="today-card" style={{ display: 'block', padding: 14, textDecoration: 'none', color: 'inherit' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{p.name}</div>
              <div style={{ fontWeight: 700, fontSize: 12, color: statusColor(p) }}>{p.status}</div>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
              {p.cameras ? `Last read ${ago(p.last_read_at)} · ${p.on_site ?? 0} on site · ` : ''}{p.passes} {p.passes === 1 ? 'pass' : 'passes'} · {p.requests} {p.requests === 1 ? 'request' : 'requests'} · {p.to_review} to review
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}

export function TodayPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [openBoot, setOpenBoot] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await opsFetch()); setError(''); }
    catch (e) { if (e.status !== 401) setError(e.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [load]);

  const showBoot = id => setOpenBoot(id);

  return (
    <div className="today">
      <style>{CSS}</style>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div className="section-title" style={{ fontSize: 20 }}>Today</div>
          <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>{data?.as_of ? `As of ${new Date(data.as_of).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ' '}</div>
        </div>
        <button className="today-btn" onClick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      {error && <div role="alert" style={{ background: 'rgba(217,83,79,.12)', border: '1px solid #D9534F', color: '#D9534F', borderRadius: 8, padding: '10px 12px', fontSize: 13 }}>{error}</div>}
      {!data && !error && <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-faint)', fontSize: 13 }}>Loading…</div>}
      {data && <>
        <Tiles data={data} />
        <Needs needs={data.needs || []} onShowPlacement={showBoot} />
        <div className="today-two">
          <Equipment data={data} openBoot={openBoot} setOpenBoot={showBoot} />
          <div style={{ display: 'grid', gap: 18 }}>
            <MapCard data={data} openBoot={openBoot} />
            <Agents officers={data.officers || []} />
          </div>
        </div>
        <Properties properties={data.properties || []} />
      </>}
    </div>
  );
}

export default TodayPanel;
