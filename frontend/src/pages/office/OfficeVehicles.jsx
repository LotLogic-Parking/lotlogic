import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPermits, getPresence } from '../../lib/requestsApi.js';
import { db } from '../../lib/db.js';
import { passesMetrics } from '../../lib/visits.js';
import { useNowTick } from '../../hooks.js';
import { SkeletonCards } from '../../ui/Skeletons.jsx';
import { asOfLine } from '../../lib/lotStatus.js';
import { createDocCache } from '../../lib/permitsQueue.js';
import { DocCacheContext, fetchDocBlob, useMediaQuery } from '../permits/docs.js';
import { DocViewerModal } from '../permits/DocViewerModal.jsx';
import { EvidenceCard } from '../permits/Evidence.jsx';
import { UnitHistory } from '../permits/UnitHistory.jsx';
import { detailSections, findPermitsRow, liveDocumentCards, rowKey, towRow } from '../../lib/presence.js';
import { PASSES_COPY } from '../../lib/passes.js';
import {
  CAR_KINDS, carLine, carPhoto, carPhotos, carStatus, filterCars, groupCars, groupTitle,
} from '../../lib/officeCars.js';
import { usePhotoViewer } from '../../ui/PhotoViewer.jsx';
import { PhotoFrame } from '../lot/Photo.jsx';
import { PlateTimeline } from '../lot/PlateTimeline.jsx';
import { DetailGroup } from '../lot/LiveTab.jsx';
import { CarCard } from './CarCard.jsx';

// ── Vehicles: every car on the property, by what it needs (2026-11-30) ──
//
// The office dashboard redesign Gabe approved ("the dashboard looks good"),
// in place of the two Passes columns for the office. A search over plate,
// unit and car, Cards | List, then the cars grouped by what needs action: no
// parking pass, pass ends within 2 hours, waiting for you, parking pass. Each
// card's photo opens the full-screen viewer; the card opens the car's details
// in a panel beside the list (under its group on a phone): the photos, the
// details the Live / Passes panel shows (lib/presence.js detailSections), the
// documents, the unit's history, the visits, and Hold this car / Request a tow
// / Open pass. As before: polls every 30 s while visible, "As of … · Refresh",
// the week's numbers under the list, Registrations at the foot, and at a
// property with no camera one muted line over the registered vehicles. Every
// other role keeps the Passes screen (pages/lot/PassesTab.jsx), except
// LotLogic's platform admins at an apartment, who get this screen too
// (`audience="lotlogic"`: "Waiting for approval"; `cameraFree`: no camera in
// any line, docs/property-page.md).

const REFRESH_MS = 30000;
const METRIC_DAYS = 7;
const WIDE_QUERY = '(min-width: 1024px)';

function CarPanel({ row, now, propertyId, propertyAddress = '', permitsRow, onZoom, onOpenPass, onRequestTow, onHold, onClose, wide, audience = 'office' }) {
  const [openViewer, viewer] = usePhotoViewer();
  const [events, setEvents] = useState([]);
  const groups = useMemo(() => detailSections(row, { permitsRow, list: 'on_property', now }), [row, permitsRow, now]);
  const unit = String(row.pass?.unit ?? permitsRow?.unit_number ?? permitsRow?.host_unit ?? '').trim();
  const cards = permitsRow ? liveDocumentCards(permitsRow, { propertyAddress }) : [];
  const status = carStatus(row, now, { audience });
  const plate = String(row.plate ?? '').trim() || '—';
  // The car's photos: the entry photo, then every visit's camera photo.
  const photos = useMemo(() => {
    const entry = carPhoto(row, now, { audience });
    const seen = (events || []).filter(e => e?.photo_url).map(e => ({ key: e.photo_url, url: e.photo_url, plate, at: e.at ?? null }));
    const all = entry ? [entry, ...seen] : seen;
    const urls = new Set();
    return all.filter(p => (urls.has(p.url) ? false : (urls.add(p.url), true)));
  }, [row, events, plate, now, audience]);
  const headRef = useRef(null);
  useEffect(() => {
    if (wide) return;
    try { headRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* older Safari */ }
  }, [row, wide]);

  return (
    <div className="ov-panel" data-testid="vehicle-panel">
      {viewer}
      <PhotoFrame
        url={photos[0]?.url || null}
        plate={plate}
        className="ov-panel-photo"
        onOpen={photos.length ? () => openViewer(photos, 0) : null}
        openLabel={`Open the photos of ${plate} full screen`}
      >
        {photos.length > 1 && <span className="ob-photo-hint" aria-hidden="true">1 of {photos.length} photos</span>}
      </PhotoFrame>
      <div className="ov-panel-body">
        <div className="ov-panel-head" ref={headRef}>
          <h3 className="ov-panel-plate">{plate}</h3>
          <span className={`oc-chip is-${status.key}`}>{status.text}</span>
          {onClose && <button type="button" className="ot-link ov-panel-close" onClick={onClose}>Close</button>}
        </div>
        <p className="ov-panel-line">{carLine(row, now, { audience })}</p>
        {photos.length > 1 && (
          <div className="ov-strip" role="group" aria-label="Photos">
            {photos.slice(0, 4).map((p, k) => (
              <PhotoFrame key={p.key} url={p.url} plate={plate} className="ov-strip-photo" onOpen={() => openViewer(photos, k)}
                openLabel={`Open photo ${k + 1} of ${photos.length} full screen`} />
            ))}
          </div>
        )}
        <div className="ov-panel-acts">
          {onHold && <button type="button" className="pq-btn" onClick={() => onHold(plate)}>Hold this car</button>}
          {onRequestTow && <button type="button" className="pq-btn" onClick={() => onRequestTow(towRow(row))}>Request a tow</button>}
          {row.pass && onOpenPass && <button type="button" className="pq-btn pq-btn--quiet" onClick={() => onOpenPass(row.plate)}>Open pass</button>}
        </div>
        <div className="ls-panel ov-panel-details">
          <div className="ls-panel-grid">
            {groups.filter(g => g.key !== 'documents').map(g => <DetailGroup key={g.key} group={g} />)}
          </div>
          {permitsRow && (
            <section className="ls-panel-group" aria-label="Documents">
              <h4 className="ls-panel-label">Documents</h4>
              <div className="pq-evidence ls-panel-evidence">
                {cards.map(card => (
                  <EvidenceCard key={`${permitsRow.key}:${card.which}`} row={permitsRow} card={card} onZoom={onZoom} />
                ))}
              </div>
            </section>
          )}
          {unit && <UnitHistory key={`${propertyId}:${unit}`} propertyId={propertyId} unit={unit} excludeId={row.pass?.id ?? null} />}
          {row.plate && (
            <PlateTimeline key={`${propertyId}:${row.plate}`} propertyId={propertyId} plate={row.plate} title="Visits" blue
              onOpenPhoto={openViewer} onEvents={setEvents} />
          )}
        </div>
      </div>
    </div>
  );
}

export function OfficeVehicles({ propertyId, propertyAddress = '', onRequestTow, onOpenPass, onHold, onOpenRegistrations, noCameraList = null, audience = 'office', cameraFree = false }) {
  const [data, setData] = useState(null);
  const [permits, setPermits] = useState(null);
  const [visits, setVisits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState(null);
  const [selected, setSelected] = useState(null);
  const [q, setQ] = useState('');
  const [view, setView] = useState('cards');
  const [docView, setDocView] = useState(null);
  const now = useNowTick();
  const wide = useMediaQuery(WIDE_QUERY);
  const [openViewer, viewer] = usePhotoViewer();
  const token = useRef(0);
  const lastLoad = useRef(0);
  const rootRef = useRef(null);
  const [layer, setLayer] = useState(null);
  useEffect(() => { setLayer(rootRef.current?.closest('.app') || document.body); }, []);
  const docCache = useMemo(() => createDocCache(fetchDocBlob), [propertyId]);

  const refresh = useCallback(async () => {
    if (!propertyId) return;
    const mine = ++token.current;
    setLoading(true);
    try {
      const [res, vis] = await Promise.all([
        getPresence(propertyId),
        db.getVisits(propertyId, METRIC_DAYS).catch(() => []),
      ]);
      if (mine !== token.current) return;
      setData(res);
      setVisits(vis);
      setLoadErr(null);
      lastLoad.current = Date.now();
    } catch (e) {
      if (mine !== token.current) return;
      if (e?.status === 401) return;
      setLoadErr(e?.message || 'Could not load');
    } finally {
      if (mine === token.current) setLoading(false);
    }
  }, [propertyId]);

  useEffect(() => {
    setData(null);
    setLoadErr(null);
    setSelected(null);
    refresh();
    return () => { token.current += 1; };
  }, [refresh]);

  useEffect(() => {
    if (!propertyId) return undefined;
    let alive = true;
    setPermits(null);
    getPermits(propertyId).then(res => { if (alive) setPermits(res); }).catch(() => {});
    return () => { alive = false; };
  }, [propertyId]);

  useEffect(() => {
    const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
    const id = setInterval(() => { if (visible()) refresh(); }, REFRESH_MS);
    const onVisible = () => { if (visible() && Date.now() - lastLoad.current >= REFRESH_MS) refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, [refresh]);

  const asOf = data?.as_of;
  const hasCameras = data?.has_cameras !== false;
  const rows = data?.on_property;
  const shown = useMemo(() => filterCars(rows, { q }, now), [rows, q, now]);
  const groups = useMemo(() => groupCars(shown, now), [shown, now]);
  const tiles = useMemo(() => passesMetrics(visits, now), [visits, now]);
  // The selected car, found again in every refresh; a car that left closes its panel.
  const selectedRow = useMemo(() => (selected ? (rows || []).find(r => rowKey(r, 'on_property') === selected) || null : null), [rows, selected]);
  const closeDocView = useCallback(() => setDocView(null), []);
  const openPhoto = (row) => {
    const photo = carPhoto(row, now, { audience });
    if (photo) openViewer(carPhotos(CAR_KINDS.flatMap(k => groups[k]), now, { audience }), photo.key);
  };
  const select = (row) => {
    const key = rowKey(row, 'on_property');
    setSelected(cur => (cur === key ? null : key));
  };
  const panelId = 'ov-panel';
  const panel = selectedRow ? (
    <div id={panelId}>
      <CarPanel
        key={selected}
        row={selectedRow}
        now={now}
        wide={wide}
        propertyId={propertyId}
        propertyAddress={propertyAddress}
        permitsRow={findPermitsRow(permits, selectedRow.pass)}
        onZoom={setDocView}
        onOpenPass={onOpenPass}
        onRequestTow={onRequestTow}
        onHold={onHold}
        onClose={() => setSelected(null)}
        audience={audience}
      />
    </div>
  ) : null;

  let body;
  let metrics = null;
  if (!data && loadErr) {
    body = (
      <div className="pq-empty pq-empty--error">
        <p>Couldn't load who is on the property. This is not "nobody is here".</p>
        <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={refresh}>Retry</button>
      </div>
    );
  } else if (!data) {
    body = <SkeletonCards count={2} />;
  } else if (!hasCameras) {
    // No camera yet: no one to show "on the property", so the property's
    // registered vehicles (the page passes the list) sit under one muted line.
    body = (
      <>
        <p className="ls-note">{cameraFree ? PASSES_COPY.not_set_up : PASSES_COPY.no_camera}</p>
        {noCameraList && <div className="ot-nocam">{noCameraList}</div>}
      </>
    );
  } else {
    const any = shown.length > 0;
    body = (
      <>
        <div className="ov-tools">
          <label className="oc-search ov-search">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <span className="pq-sr">Find a plate, unit or car</span>
            <input type="search" value={q} maxLength={40} onChange={e => setQ(e.target.value)} placeholder="Find a plate, unit or car" autoComplete="off" spellCheck={false} enterKeyHint="search" />
          </label>
          <div className="pq-segments ov-view" role="group" aria-label="Show as">
            {[['cards', 'Cards'], ['list', 'List']].map(([id, label]) => (
              <button key={id} type="button" className="pq-segment" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>
            ))}
          </div>
        </div>
        <div className={`ov-layout${wide ? ' is-wide' : ''}`}>
          <div className="ov-groups">
            {!any && (
              <p className="ot-empty oc-empty">
                {q.trim() ? `No car here matches “${q.trim()}”.` : `No cars on the property right now. ${cameraFree ? 'The next car to drive in appears here within a minute.' : 'The next car the camera sees appears here within a minute.'}`}
              </p>
            )}
            {CAR_KINDS.filter(k => groups[k].length > 0).map(k => {
              const holdsSelected = !wide && selectedRow && groups[k].some(r => rowKey(r, 'on_property') === selected);
              return (
                <section key={k} className={`ov-group is-${k}`} aria-labelledby={`ov-g-${k}`} data-testid={`vehicles-group-${k}`}>
                  <h3 id={`ov-g-${k}`} className="ov-group-title">
                    <span className={`ov-dot is-${k}`} aria-hidden="true" />{groupTitle(k, { audience })} · {groups[k].length}
                  </h3>
                  <ul className={view === 'list' ? 'oc-rows' : 'oc-grid oc-grid--sm'}>
                    {groups[k].map(row => {
                      const key = rowKey(row, 'on_property');
                      return (
                        <CarCard key={key} row={row} now={now} list={view === 'list'} onOpenPhoto={openPhoto}
                          onSelect={select} selected={selected === key} panelId={panelId} audience={audience} />
                      );
                    })}
                  </ul>
                  {holdsSelected && panel}
                </section>
              );
            })}
          </div>
          {wide && (
            <aside className="ov-side" aria-label="Selected car">
              {panel || <p className="ov-side-empty">Pick a car to see its photos, its parking pass and its visits.</p>}
            </aside>
          )}
        </div>
      </>
    );
    metrics = (
      <dl className="ls-tiles ls-tiles--wrap" aria-label="This week" data-testid="passes-metrics" style={{ marginTop: 14 }}>
        {tiles.map(t => (
          <div key={t.key} className="ls-tile" data-testid={`passes-tile-${t.key}`}>
            <dt className="ls-tile-l">{t.label}</dt>
            <dd className="ls-tile-n">{t.value}</dd>
          </div>
        ))}
      </dl>
    );
  }

  return (
    <DocCacheContext.Provider value={docCache}>
      <section ref={rootRef} className="ls ls--blue ls-passes ov" aria-label="Vehicles" data-testid="office-vehicles">
        <div className="ls-head">
          <h2 className="pq-title">Vehicles</h2>
          <div className="ls-asof">
            <span data-testid="passes-asof">{asOf ? asOfLine(asOf) : ''}</span>
            {asOf && <span aria-hidden="true"> · </span>}
            <button type="button" className="ls-refresh" onClick={refresh}>{loading && data ? 'Refreshing…' : 'Refresh'}</button>
          </div>
        </div>

        {data && loadErr && (
          <div className="pq-banner" role="status">
            Couldn't refresh. What's shown may be out of date.
            <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={refresh}>Retry</button>
          </div>
        )}

        {body}
        {metrics}

        {onOpenRegistrations && (
          <div className="ls-foot">
            {/* LotLogic's screen: the place it opens is "Parking passes". */}
            <button type="button" className="ls-btn ls-btn--quiet" onClick={onOpenRegistrations}>{audience === 'lotlogic' ? 'Parking passes' : 'Registrations'}</button>
          </div>
        )}

        {viewer}
        {docView && layer && createPortal(
          <DocViewerModal blob={docView.blob} label={docView.label} filename={docView.filename} onClose={closeDocView} />,
          layer,
        )}
      </section>
    </DocCacheContext.Provider>
  );
}

export default OfficeVehicles;
