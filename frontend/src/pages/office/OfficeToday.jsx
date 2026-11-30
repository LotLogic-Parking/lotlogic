import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNowTick } from '../../hooks.js';
import { getPermits, getPresence, getPropertySummary, listBootRequests, listPauses, listRequests } from '../../lib/requestsApi.js';
import { queueRows } from '../../lib/permitsQueue.js';
import { DASH, findPlate, goLiveLabel, plateVerdict, startsLater, todayTiles } from '../../lib/officeToday.js';
import { pauseBanners } from '../../lib/pause.js';
import { enforcementStatus, isPastDeadline, pendingBootRequests } from '../../lib/bootRequests.js';
import { carCounts, carPhoto, carPhotos, filterCars, filterChips } from '../../lib/officeCars.js';
import { normalizePlate } from '../../lib/holdTime.js';
import { usePhotoViewer } from '../../ui/PhotoViewer.jsx';
import { PauseSheet, PauseStopSheet } from './PauseSheet.jsx';
import { PauseBanners } from './PauseBanners.jsx';
import { BootDecisionSheet, BootRequestCard } from './BootRequests.jsx';
import { CarCard } from './CarCard.jsx';
import { ApartmentPermits } from '../ApartmentPermits.jsx';
import { Tag } from '../permits/parts.jsx';

// ── Today: the leasing office's home screen ───────────────────
//
// Spec 2026-11-16 Part 1 ("Today at a glance"), rebuilt 2026-11-30 to the
// office dashboard mockup Gabe approved ("the dashboard looks good"). Top to
// bottom: the pause banners, the tiles (what is happening), "Needs your
// answer" (our boot team's boot requests first, then the registrations, each
// with its answer on the card), the actions, the open requests, and the cars
// on the property now as photo cards with filters and a plate / unit search.
// The page header (the property, its tow company, the enforcement status this
// screen reports through `onStatus`, and the Today | Vehicles switch) belongs
// to ALPRPropertyDetailPage, which renders this. Pure halves:
// lib/officeToday.js, lib/officeCars.js, lib/bootRequests.js. No fee or
// amount appears here (CLAUDE.md boot rules).
//
// Data: presence every 60 s while the page is visible (skipped at a property
// with no camera), the week's summary once, the open requests once, the
// approval queue through ApartmentPermits (its counts feed the tiles), the
// boot requests and the pauses on open and every 60 s while visible. A plate
// check reads the queue fresh, so it answers for a registration approved a
// minute ago. The boot requests route may not be deployed yet: any error
// there hides the section and the tile counts registrations only; Today
// itself never breaks over it.
//
// Part 3 (enforcement pause): the pause banners are the first child of .ot
// (one per active or scheduled pause, the running one first), and "Pause
// enforcement" is the fourth action. Only an admin of the property sets, ends
// or cancels a pause (the backend's rule); everyone else sees the banner
// without its button. A platform admin sees Today too since 2026-11-30
// (`audience="lotlogic"`, LotLogic's own screen): the backend lets them pause
// any property, as the Properties panel (AdminPropertiesPage) already does,
// so Pause enforcement shows for them as well.
//
// `audience` ('office' by default) and `cameraFree` are for LotLogic's screen
// (docs/property-page.md): "Needs an answer" and "Waiting for an answer"
// instead of "your" / "for you", boot requests that wait on the office, and
// no camera in any line. The office's screen is unchanged.

const REFRESH_MS = 60000;
const NOTE_MS = 20000;
const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

// `onOpen[tile id]`: a tile that opens its list. "Registered vehicles" (no
// camera) opens them on Vehicles; the label is the button, stretched over the
// whole tile.
function Tiles({ tiles, onOpen = {} }) {
  return (
    <dl className={`ot-tiles${tiles.length > 3 ? ' ot-tiles--4' : tiles.length === 2 ? ' ot-tiles--2' : ''}`} aria-label="Right now">
      {tiles.map(t => (
        <div key={t.id} className={`ot-tile${t.tone === 'attention' ? ' is-waiting' : ''}${t.tone === 'warn' ? ' is-warn' : ''}${onOpen[t.id] ? ' is-link' : ''}`} data-testid={`tile-${t.id}`}>
          <dt className="ot-tile-l">
            {onOpen[t.id]
              ? <button type="button" className="ot-tile-btn" onClick={onOpen[t.id]}>{t.label}<span className="ot-tile-go" aria-hidden="true">›</span></button>
              : t.label}
          </dt>
          <dd className={`ot-tile-n${t.value === DASH ? ' ot-none' : ''}`}>
            {t.value === DASH
              ? <><span aria-hidden="true">{DASH}</span><span className="pq-sr">Not available</span></>
              : Number.isInteger(t.of)
                ? <><span aria-hidden="true">{t.value}<span className="ot-tile-of"> / {t.of}</span></span><span className="pq-sr">{t.value} of {t.of} reporting</span></>
                : t.value}
          </dd>
          <dd className="ot-tile-s">{t.sub}</dd>
        </div>
      ))}
    </dl>
  );
}

// "On the property now": the filter chips, the plate / unit search and the
// photo cards. Each photo opens the viewer over the cards being shown.
function CarsHere({ presence, failed, onRetry, now, bootPlates, openViewer, audience = 'office', cameraFree = false }) {
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const rows = presence?.on_property;
  const counts = useMemo(() => carCounts(rows, now), [rows, now]);
  const shown = useMemo(() => filterCars(rows, { filter, q }, now), [rows, filter, q, now]);
  const chips = filterChips(counts, { audience });
  // A filter whose chip went away (the last car waiting for you left) falls back to All.
  useEffect(() => { if (!chips.some(c => c.key === filter)) setFilter('all'); }, [chips, filter]);
  const openPhoto = (row) => {
    const photo = carPhoto(row, now, { audience });
    if (photo) openViewer(carPhotos(shown, now, { audience }), photo.key);
  };
  const nextCar = cameraFree
    ? 'The next car to drive in appears here within a minute.'
    : 'The next car the camera sees appears here within a minute.';

  let body;
  if (!presence && failed) {
    body = (
      <div className="pq-empty pq-empty--error">
        <p>Couldn't load who is on the property. This is not "nobody is here".</p>
        <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={onRetry}>Retry</button>
      </div>
    );
  } else if (!presence) {
    body = (
      <ul className="oc-grid" aria-hidden="true">
        {[0, 1, 2, 3].map(i => <li key={i} className="oc-card oc-card--skel"><span className="ot-skel oc-skel-photo" /><span className="ot-skel ot-skel--name" /></li>)}
      </ul>
    );
  } else if (shown.length === 0) {
    body = (
      <p className="ot-empty oc-empty">
        {q.trim() ? `No car here matches “${q.trim()}”.` : counts.all === 0 ? `No cars on the property right now. ${nextCar}` : 'No cars here right now match this filter.'}
      </p>
    );
  } else {
    body = (
      <ul className="oc-grid" aria-label="Cars on the property now">
        {shown.map(row => (
          <CarCard
            key={`${row.session_id ?? ''}:${row.plate ?? ''}`}
            row={row}
            now={now}
            bootRequest={bootPlates.get(normalizePlate(row.plate)) || null}
            onOpenPhoto={openPhoto}
            audience={audience}
          />
        ))}
      </ul>
    );
  }

  return (
    <section className="oc-here" aria-labelledby="oc-here-title" data-testid="today-cars">
      <div className="oc-here-head">
        <h2 id="oc-here-title" className="ot-sec-title">On the property now</h2>
        {presence && counts.all > 0 && (
          <div className="oc-filters" role="group" aria-label="Filter">
            {chips.map(c => (
              <button key={c.key} type="button" className="oc-filter" aria-pressed={filter === c.key} onClick={() => setFilter(c.key)}>
                {c.label} <span className="oc-filter-n">{c.count}</span>
              </button>
            ))}
          </div>
        )}
        {presence && counts.all > 0 && (
          <label className="oc-search">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <span className="pq-sr">Find a plate or unit</span>
            <input type="search" value={q} maxLength={40} onChange={e => setQ(e.target.value)} placeholder="Plate or unit" autoComplete="off" spellCheck={false} enterKeyHint="search" />
          </label>
        )}
      </div>
      {body}
    </section>
  );
}

// Also the property page's header search for LotLogic and the tow company
// (`search`: the label read aloud only, a placeholder, no focus on mount, and
// `verdictFor` for its own words). Today passes neither.
// `permitsRows` (optional): the approval-queue rows the caller already holds
// and keeps fresh (the simplified property page's minute poll). Given, a check
// answers from them; left out, each check reads them (the office, as before).
export function PlateCheck({ property, presence, holds, canRequest, onTow, search = false, verdictFor = plateVerdict, permitsRows = null }) {
  const [plate, setPlate] = useState('');
  const [state, setState] = useState({ status: 'idle' });
  const inputRef = useRef(null);
  useEffect(() => { if (!search) inputRef.current?.focus(); }, [search]);

  const check = useCallback(async (e) => {
    e.preventDefault();
    const typed = plate.trim();
    if (!typed) { setState({ status: 'empty' }); inputRef.current?.focus(); return; }
    setState({ status: 'checking' });
    try {
      const rows = Array.isArray(permitsRows) ? permitsRows : queueRows(await getPermits(property.id));
      const found = findPlate(typed, { permitsRows: rows, onProperty: presence?.on_property || [], holds, now: Date.now() });
      setState({ status: 'done', plate: typed, found, verdict: verdictFor(found, property.name) });
    } catch {
      setState({ status: 'error' });
    }
  }, [plate, property, presence, holds, verdictFor, permitsRows]);

  return (
    <form id="ot-check" className={`ot-check${search ? ' ot-check--search' : ''}`} role={search ? 'search' : undefined} aria-label="Check a plate" onSubmit={check}>
      <label className={search ? 'pq-sr' : 'pq-label'} htmlFor="ot-plate">{search ? 'Check a plate' : 'Plate'}</label>
      <div className="ot-check-form">
        {search && <svg className="ot-check-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>}
        <input
          id="ot-plate"
          ref={inputRef}
          className="req-plate-input"
          value={plate}
          onChange={e => { setPlate(e.target.value.toUpperCase()); if (state.status !== 'checking') setState({ status: 'idle' }); }}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={10}
          enterKeyHint="search"
          placeholder={search ? 'Check a plate' : undefined}
          aria-invalid={state.status === 'empty' ? 'true' : undefined}
          aria-describedby="ot-check-result"
        />
        <button type="submit" className="pq-btn pq-btn--primary" disabled={state.status === 'checking'}>
          {state.status === 'checking' ? 'Checking…' : 'Check'}
        </button>
      </div>
      <div id="ot-check-result" role="status" aria-live="polite">
        {state.status === 'empty' && <p className="ot-check-hint">Type a plate first.</p>}
        {state.status === 'error' && <p className="ot-check-hint is-error">Couldn't check right now. Try again.</p>}
        {state.status === 'done' && state.verdict && (
          <div className="ot-check-result" data-testid="plate-result">
            <Tag tone={state.verdict.tone}>{state.verdict.word}</Tag>
            <span className="pq-plate">{state.found?.row?.plate_text || state.found?.hold?.plate || state.plate}</span>
            <span className="ot-check-detail">{state.verdict.detail}</span>
            {state.found?.verdict === 'not_registered' && canRequest && (
              <button type="button" className="ot-link ot-check-act" onClick={() => onTow(state.plate)}>Request a tow</button>
            )}
          </div>
        )}
      </div>
    </form>
  );
}

export default function OfficeToday({ property, cameras, onHold, onTow, onOpenRequests, onOpenVehicles, onStatus, audience = 'office', cameraFree = false }) {
  const propertyId = property?.id;
  const lotlogic = audience === 'lotlogic';
  // Hold a car / Request a tow open the Requests composer, which renders for
  // the property's admin and manager only (RequestsSection): a platform admin
  // ('platform_admin' in /auth/me) does not get them, as on every other page.
  const canRequest = ['admin', 'manager'].includes(property?.role);
  const canPause = (property?.role === 'admin' || lotlogic) && property?.property_type !== 'truck_plaza';
  const now = useNowTick();

  const [presence, setPresence] = useState(null);
  const [presenceFailed, setPresenceFailed] = useState(false);
  const [summary, setSummary] = useState(null);
  const [counts, setCounts] = useState(null);
  const [requests, setRequests] = useState(null);
  const [checkOpen, setCheckOpen] = useState(false);
  const [pauses, setPauses] = useState(null);
  // null | {kind: 'new'} | {kind: 'stop', banner}
  const [pauseSheet, setPauseSheet] = useState(null);
  // Open tow requests and sent tow notices that a pause set now would not hold (contract C).
  const [openBefore, setOpenBefore] = useState(0);
  const [pauseNote, setPauseNote] = useState('');
  // Boot requests waiting for the office: null = nothing to show (not loaded,
  // or the route answered with an error), else the pending list.
  const [boots, setBoots] = useState(null);
  // null | {req, decision}
  const [decide, setDecide] = useState(null);
  const [bootNote, setBootNote] = useState('');
  const [openViewer, viewer] = usePhotoViewer();
  // The pause sheets render into the app root, as ApartmentPermits' do: the
  // page wrappers keep an entrance-animation transform, which would anchor a
  // position: fixed sheet to the page box instead of the screen.
  const rootRef = useRef(null);
  const [layer, setLayer] = useState(null);
  useEffect(() => { setLayer(rootRef.current?.closest('.app') || document.body); }, []);
  const overlay = (node) => (layer ? createPortal(node, layer) : null);

  // Presence: every minute while the page is visible, never at a property
  // with no camera (it would say "no camera" every time).
  const lastLoad = useRef(0);
  const loadPresence = useCallback(async () => {
    if (!propertyId || cameras === false) return;
    lastLoad.current = Date.now();
    try { setPresence(await getPresence(propertyId)); setPresenceFailed(false); } catch { setPresenceFailed(true); }
  }, [propertyId, cameras]);
  useEffect(() => {
    setPresence(null);
    setPresenceFailed(false);
    loadPresence();
    if (cameras === false) return undefined;
    const id = setInterval(() => { if (visible()) loadPresence(); }, REFRESH_MS);
    const onVisible = () => { if (visible() && Date.now() - lastLoad.current >= REFRESH_MS) loadPresence(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, [loadPresence, cameras]);

  // The property's pauses: on open, every minute while visible, and after
  // every change. A failed read keeps what was shown; it never invents one.
  const pausesReq = useRef(0);
  const loadPauses = useCallback(async () => {
    if (!propertyId) return;
    const req = ++pausesReq.current;
    try {
      const out = await listPauses(propertyId);
      if (req === pausesReq.current) {
        setPauses(Array.isArray(out?.pauses) ? out.pauses : []);
        setOpenBefore(Number.isInteger(out?.open_before_pause_count) ? out.open_before_pause_count : 0);
      }
    } catch { /* keep the last answer */ }
  }, [propertyId]);
  useEffect(() => {
    setPauses(null);
    setOpenBefore(0);
    loadPauses();
    const id = setInterval(() => { if (visible()) loadPauses(); }, REFRESH_MS);
    return () => clearInterval(id);
  }, [loadPauses]);

  // Boot requests: on open and every minute while visible. The first read
  // failing (a 404 before the backend ships, a 500) hides the section; a later
  // failure keeps the last list rather than dropping a car the office is
  // looking at.
  const bootsReq = useRef(0);
  const bootsLoaded = useRef(false);
  const loadBoots = useCallback(async () => {
    if (!propertyId) return;
    const req = ++bootsReq.current;
    try {
      const out = await listBootRequests(propertyId, 'pending');
      if (req !== bootsReq.current) return;
      if (Array.isArray(out?.requests)) { bootsLoaded.current = true; setBoots(pendingBootRequests(out.requests)); }
      else if (!bootsLoaded.current) setBoots(null);
    } catch {
      if (req === bootsReq.current && !bootsLoaded.current) setBoots(null);
    }
  }, [propertyId]);
  useEffect(() => {
    bootsLoaded.current = false;
    setBoots(null);
    loadBoots();
    const id = setInterval(() => { if (visible()) loadBoots(); }, REFRESH_MS);
    return () => clearInterval(id);
  }, [loadBoots]);

  const onPauseDone = useCallback((_pause, note) => { setPauseSheet(null); setPauseNote(note || ''); loadPauses(); }, [loadPauses]);
  // A note ("This pause has already ended.") is about the moment it was
  // said: it goes after a while instead of staying under the banners all day.
  useEffect(() => {
    if (!pauseNote) return undefined;
    const t = setTimeout(() => setPauseNote(''), NOTE_MS);
    return () => clearTimeout(t);
  }, [pauseNote]);
  useEffect(() => {
    if (!bootNote) return undefined;
    const t = setTimeout(() => setBootNote(''), NOTE_MS);
    return () => clearTimeout(t);
  }, [bootNote]);

  const onDecided = useCallback((_request, note) => {
    const id = decide?.req?.id;
    setDecide(null);
    setBootNote(note || '');
    if (id != null) setBoots(list => (Array.isArray(list) ? list.filter(r => r.id !== id) : list));
    loadBoots();
  }, [decide, loadBoots]);
  const onDecisionGone = useCallback((note) => { setDecide(null); setBootNote(note || ''); loadBoots(); }, [loadBoots]);

  // The week's numbers and the open requests: once per property.
  useEffect(() => {
    if (!propertyId) return undefined;
    let live = true;
    setSummary(null);
    setRequests(null);
    getPropertySummary(propertyId).then(s => { if (live) setSummary(s); }, () => {});
    listRequests({ property_id: propertyId, view: 'active' })
      .then(r => { if (live) setRequests(Array.isArray(r?.items) ? r.items : []); }, () => {});
    return () => { live = false; };
  }, [propertyId]);

  const bootsWaiting = Array.isArray(boots) ? boots.filter(r => !isPastDeadline(r, now)).length : null;
  const tiles = todayTiles({ presence, counts, summary, cameras, goLiveDate: property?.go_live_date, boots: bootsWaiting, now, audience });
  const holds = (requests || []).filter(r => r?.kind === 'hold');
  const open = requests ? requests.length : null;
  const banners = pauseBanners(pauses, now);
  const hasCameras = typeof presence?.has_cameras === 'boolean' ? presence.has_cameras : cameras !== false;

  // The header's enforcement status (on / paused / starts), told to the page.
  const goLive = summary?.go_live_date ?? property?.go_live_date ?? null;
  const status = enforcementStatus({ banners: pauses === null ? null : banners, beforeGoLive: startsLater(goLive, now), goLiveLabel: goLiveLabel(goLive) });
  const statusKey = status ? `${status.key}|${status.text}` : '';
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  useEffect(() => { onStatusRef.current?.(status); }, [statusKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onStatusRef.current?.(null), []);

  // Plates with a boot request waiting, for the car cards' line.
  const bootPlates = useMemo(() => {
    const m = new Map();
    for (const r of boots || []) m.set(normalizePlate(r.plate), r);
    return m;
  }, [boots]);

  const regsWaiting = counts ? counts.pending : null;
  const needCount = (regsWaiting ?? 0) + (bootsWaiting ?? 0);
  const nothing = regsWaiting === 0 && !(boots && boots.length);

  return (
    <section ref={rootRef} className="ot" aria-label="Today" data-testid="office-today">
      <PauseBanners banners={banners} onAct={canPause ? (banner) => setPauseSheet({ kind: 'stop', banner }) : null} />
      {pauseNote && <p className="ot-check-hint" role="status">{pauseNote}</p>}

      <Tiles tiles={tiles} onOpen={cameras === false && onOpenVehicles ? { onsite: onOpenVehicles } : {}} />

      <section className="ot-card ot-needs" aria-labelledby="ot-needs-title" data-testid="today-needs">
        <div className="ot-card-head ot-needs-head">
          <h2 id="ot-needs-title" className="ot-sec-title">{lotlogic ? 'Needs an answer' : 'Needs your answer'}</h2>
          {needCount > 0 && <span className="ot-count" data-testid="needs-count">{needCount}</span>}
        </div>
        <div className="pq-sr" role="status" aria-live="polite">{bootNote}</div>
        {bootNote && <p className="ot-needs-note" aria-hidden="true">{bootNote}</p>}
        {Array.isArray(boots) && boots.length > 0 && (
          <ul className="ob-list" aria-label="Boot requests" data-testid="today-boot-requests">
            {boots.map(req => (
              <BootRequestCard
                key={req.id}
                req={req}
                now={now}
                propertyId={propertyId}
                onDecide={(r, decision) => setDecide({ req: r, decision })}
                onOpenPhotos={openViewer}
                audience={audience}
              />
            ))}
          </ul>
        )}
        <ApartmentPermits property={property} pendingOnly bare title="Registrations waiting" onCounts={setCounts} />
        {nothing && <p className="ot-empty">Nothing waiting.</p>}
      </section>

      <div className="ot-actions" role="group" aria-label="Actions">
        {canRequest && <button type="button" className="pq-btn ot-action" onClick={onHold}>Hold a car</button>}
        {canRequest && <button type="button" className="pq-btn ot-action" onClick={() => onTow('')}>Request a tow</button>}
        <button
          type="button"
          className="pq-btn ot-action"
          aria-expanded={checkOpen}
          aria-controls="ot-check"
          onClick={() => setCheckOpen(v => !v)}
        >Check a plate</button>
        {canPause && (
          <button type="button" className="pq-btn ot-action" aria-haspopup="dialog" onClick={() => setPauseSheet({ kind: 'new' })}>
            Pause enforcement
          </button>
        )}
      </div>

      {checkOpen && <PlateCheck property={property} presence={presence} holds={holds} canRequest={canRequest} onTow={onTow} />}

      {open > 0 && (
        <button type="button" className="ot-reqline" onClick={onOpenRequests}>
          <span><span className="ot-reqline-n">{open}</span> open {open === 1 ? 'request' : 'requests'}</span>
          <span className="ot-reqline-go">See all <span aria-hidden="true">›</span></span>
        </button>
      )}

      {hasCameras && (
        <CarsHere presence={presence} failed={presenceFailed} onRetry={loadPresence} now={now} bootPlates={bootPlates} openViewer={openViewer} audience={audience} cameraFree={cameraFree} />
      )}

      {pauseSheet?.kind === 'new' && overlay(
        <PauseSheet property={property} pauses={pauses} openBefore={openBefore} onClose={() => setPauseSheet(null)} onSaved={onPauseDone} onRefresh={loadPauses} />,
      )}
      {pauseSheet?.kind === 'stop' && overlay(
        <PauseStopSheet property={property} banner={pauseSheet.banner} onClose={() => setPauseSheet(null)} onDone={onPauseDone} />,
      )}
      {decide && overlay(
        <BootDecisionSheet
          req={decide.req}
          decision={decide.decision}
          propertyName={property?.name || ''}
          onClose={() => setDecide(null)}
          onDone={onDecided}
          onGone={onDecisionGone}
        />,
      )}
      {viewer}
    </section>
  );
}
