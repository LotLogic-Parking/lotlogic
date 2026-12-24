import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNowTick } from '../../hooks.js';
import { getPermits, getPropertySummary, listPauses } from '../../lib/requestsApi.js';
import { queueRows } from '../../lib/permitsQueue.js';
import { findPlate, goLiveLabel, plateVerdict, startsLater } from '../../lib/officeToday.js';
import { pauseBanners } from '../../lib/pause.js';
import { enforcementStatus, isPastDeadline, pendingBootRequests } from '../../lib/bootRequests.js';
import { normalizePlate } from '../../lib/holdTime.js';
import { PASSES_COPY } from '../../lib/passes.js';
import { usePhotoViewer } from '../../ui/PhotoViewer.jsx';
import { PauseSheet, PauseStopSheet } from './PauseSheet.jsx';
import { PauseBanners } from './PauseBanners.jsx';
import { BootDecisionSheet, BootRequestCard } from './BootRequests.jsx';
import { OfficeTodayDay, useSun } from './day/OfficeTodayDay.jsx';
import { ApartmentPermits } from '../ApartmentPermits.jsx';
import { Tag } from '../permits/parts.jsx';
import { FindBar } from './FindBar.jsx';
import { GivePassSheet } from './passes/PassSheets.jsx';
import { OfficeCameraSheet } from './OfficeCameraSheet.jsx';
import { officeCameras } from '../../lib/cameras.js';

// ── Today: the leasing office's home screen ───────────────────
//
// Spec 2026-11-16 Part 1, rebuilt 2026-12-02 to the office day timeline
// (docs/superpowers/specs/2026-12-02-office-day-timeline-design.md, mockup
// R5 approved by the owner). Top to bottom (owner, 2026-12-08: "Registrations
// and tools should be at the top"): the pause banners, then "Registrations and
// tools": the one search ("Find a plate, unit or name", FindBar.jsx — it filters
// the day below, lists every matching parking pass and answers for a plate,
// which replaced "Check a plate"), "Needs your answer" (the registrations, and
// any boot request whose car is not on today's list), the actions and the open
// requests; then the day (day/OfficeTodayDay.jsx: the date and part of the day,
// the headline, the boot request waiting, the day ribbon, the filters, the day
// in periods and the shared car panel).
// The page header (the property, its tow company, the enforcement status
// this screen reports through `onStatus`, and the Today | On Property
// switch) belongs to ALPRPropertyDetailPage, which renders this and holds the
// data both tabs share (day/useOfficeDay.js: presence, boot requests, open
// requests, registrations) and the picked car. No fee, no amount, no camera.
//
// Part 3 (enforcement pause): the pause banners are the first child of .ot
// (one per active or scheduled pause, the running one first), and "Pause
// enforcement" is one of the actions. Only an admin of the property sets,
// ends or cancels a pause (the backend's rule); a platform admin on
// LotLogic's screen (`audience="lotlogic"`) may too.
//
// `audience` ('office' by default) is for LotLogic's screen
// (docs/property-page.md): "Needs an answer", "the office's answer".

const REFRESH_MS = 60000;
const NOTE_MS = 20000;
const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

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

export default function OfficeToday({
  property, cameras, day, picked, onPick, onHold, onTow, onAskPhoto, onRequestTow, onOpenPass, onOpenRequests, onOpenOnProperty, onStatus,
  audience = 'office',
}) {
  const propertyId = property?.id;
  const lotlogic = audience === 'lotlogic';
  // Hold a car / Request a tow open the Requests composer, which renders for
  // the property's admin and manager only (RequestsSection): a platform admin
  // ('platform_admin' in /auth/me) does not get them, as on every other page.
  const canRequest = ['admin', 'manager'].includes(property?.role);
  // Extend / end / remove a registration: the registrations' own sheets,
  // for the office's admin and manager, and on LotLogic's screen.
  const canManage = canRequest || lotlogic;
  const canPause = (property?.role === 'admin' || lotlogic) && property?.property_type !== 'truck_plaza';
  const now = useNowTick();
  const sun = useSun(property, now);

  const [summary, setSummary] = useState(null);
  const [counts, setCounts] = useState(null);
  // Today's one search: the FindBar at the top and the day's list below share it.
  const [query, setQuery] = useState('');
  // null | {plate}: Give a parking pass from the search's answer.
  const [give, setGive] = useState(null);
  const [findReload, setFindReload] = useState(0);
  const [pauses, setPauses] = useState(null);
  // null | {kind: 'new'} | {kind: 'stop', banner}
  const [pauseSheet, setPauseSheet] = useState(null);
  // Open tow requests and sent tow notices that a pause set now would not hold (contract C).
  const [openBefore, setOpenBefore] = useState(0);
  const [pauseNote, setPauseNote] = useState('');
  // null | {req, decision}
  const [decide, setDecide] = useState(null);
  const [bootNote, setBootNote] = useState('');
  // The property's own pan/tilt cameras (e.g. "Dumpster"): a button each, next to Pause enforcement.
  const [ptzCams, setPtzCams] = useState([]);
  const [camSheet, setCamSheet] = useState(null);
  const [openViewer, viewer] = usePhotoViewer();
  // The pause sheets render into the app root, as ApartmentPermits' do: the
  // page wrappers keep an entrance-animation transform, which would anchor a
  // position: fixed sheet to the page box instead of the screen.
  const rootRef = useRef(null);
  const [layer, setLayer] = useState(null);
  useEffect(() => { setLayer(rootRef.current?.closest('.app') || document.body); }, []);
  const overlay = (node) => (layer ? createPortal(node, layer) : null);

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
    setDecide(null);
    setBootNote(note || '');
    day?.loadBoots?.();
  }, [day]);
  const onDecisionGone = useCallback((note) => { setDecide(null); setBootNote(note || ''); day?.loadBoots?.(); }, [day]);

  useEffect(() => {
    let live = true;
    setPtzCams([]);
    officeCameras(propertyId).then(c => { if (live) setPtzCams(c); });
    return () => { live = false; };
  }, [propertyId]);

  // The go-live date (the summary's, else the property's): once per property.
  useEffect(() => {
    if (!propertyId) return undefined;
    let live = true;
    setSummary(null);
    getPropertySummary(propertyId).then(s => { if (live) setSummary(s); }, () => {});
    return () => { live = false; };
  }, [propertyId]);

  const presence = day?.presence || null;
  const requests = day?.requests || null;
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

  // Boot requests for a car not on today's list (it left, or the camera has
  // no read of it) are answered here, on their card, so nothing waits unseen;
  // every other one is answered in the car's panel above.
  const herePlates = useMemo(() => new Set((presence?.on_property || []).map(r => normalizePlate(r?.plate))), [presence]);
  const boots = Array.isArray(day?.boots) ? pendingBootRequests(day.boots) : null;
  const otherBoots = (boots || []).filter(r => !herePlates.has(normalizePlate(r.plate)) || !hasCameras);
  const regsWaiting = counts ? counts.pending : null;
  const needCount = (regsWaiting ?? 0) + otherBoots.filter(r => !isPastDeadline(r, now)).length;
  const nothing = regsWaiting === 0 && otherBoots.length === 0;

  return (
    <section ref={rootRef} className="ot" aria-label="Today" data-testid="office-today">
      <PauseBanners banners={banners} onAct={canPause ? (banner) => setPauseSheet({ kind: 'stop', banner }) : null} />
      {pauseNote && <p className="ot-check-hint" role="status">{pauseNote}</p>}

      <h2 className="ot-tools-title is-top">Registrations and tools</h2>

      <FindBar
        property={property} query={query} onQuery={setQuery} now={now}
        presence={presence} holds={holds} canRequest={canRequest} canManage={canManage}
        onTow={onTow} onOpenPass={onOpenPass} reloadKey={findReload} dayBelow={hasCameras}
        onGive={canManage && property?.property_type !== 'truck_plaza' ? (plate) => setGive({ plate }) : undefined}
      />

      <section className="ot-card ot-needs" aria-labelledby="ot-needs-title" data-testid="today-needs">
        <div className="ot-card-head ot-needs-head">
          <h2 id="ot-needs-title" className="ot-sec-title">{lotlogic ? 'Needs an answer' : 'Needs your answer'}</h2>
          {needCount > 0 && <span className="ot-count" data-testid="needs-count">{needCount}</span>}
        </div>
        <div className="pq-sr" role="status" aria-live="polite">{bootNote}</div>
        {bootNote && <p className="ot-needs-note" aria-hidden="true">{bootNote}</p>}
        {otherBoots.length > 0 && (
          <ul className="ob-list" aria-label="Boot requests" data-testid="today-boot-requests">
            {otherBoots.map(req => (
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
        {canRequest && <button type="button" className="pq-btn ot-action" onClick={() => onHold('')}>Hold a car</button>}
        {canRequest && <button type="button" className="pq-btn ot-action" onClick={() => onTow('')}>Request a tow</button>}
        {canPause && (
          <button type="button" className="pq-btn ot-action" aria-haspopup="dialog" onClick={() => setPauseSheet({ kind: 'new' })}>
            Pause enforcement
          </button>
        )}
        {ptzCams.map(cam => (
          <button key={cam.id} type="button" className="pq-btn ot-action" aria-haspopup="dialog" data-testid="ot-camera" onClick={() => setCamSheet(cam)}>
            {cam.name}
          </button>
        ))}
      </div>

      {open > 0 && (
        <button type="button" className="ot-reqline" onClick={onOpenRequests}>
          <span><span className="ot-reqline-n">{open}</span> open {open === 1 ? 'request' : 'requests'}</span>
          <span className="ot-reqline-go">See all <span aria-hidden="true">›</span></span>
        </button>
      )}


      {hasCameras ? (
        <OfficeTodayDay
          day={day} now={now} property={property} audience={audience} sun={sun}
          picked={picked} onPick={onPick} canRequest={canRequest} canManage={canManage}
          onHold={canRequest ? (plate) => onHold(plate) : undefined}
          onAskPhoto={canRequest ? onAskPhoto : undefined}
          onRequestTow={canRequest ? onRequestTow : undefined}
          onOpenPass={onOpenPass}
          query={query} onQuery={setQuery}
          onSeeOtherBoot={() => { try { document.getElementById('ot-needs-title')?.scrollIntoView({ block: 'start' }); } catch { /* ignore */ } }}
        />
      ) : (
        <div className="od od-nocam">
          <p className="od-lede">{PASSES_COPY.not_set_up}</p>
          {onOpenOnProperty && <button type="button" className="od-btn" onClick={onOpenOnProperty}>Registered vehicles</button>}
        </div>
      )}

      {pauseSheet?.kind === 'new' && overlay(
        <PauseSheet property={property} pauses={pauses} openBefore={openBefore} onClose={() => setPauseSheet(null)} onSaved={onPauseDone} onRefresh={loadPauses} />,
      )}
      {pauseSheet?.kind === 'stop' && overlay(
        <PauseStopSheet property={property} banner={pauseSheet.banner} onClose={() => setPauseSheet(null)} onDone={onPauseDone} />,
      )}
      {camSheet && overlay(
        <OfficeCameraSheet property={property} title={camSheet.name} onClose={() => setCamSheet(null)} />,
      )}
      {give && overlay(
        <GivePassSheet
          propertyId={propertyId} propertyName={property?.name || ''} seed={{ plate_text: give.plate }}
          onClose={() => setGive(null)}
          onDone={(note) => { setGive(null); setBootNote(note || ''); setFindReload(n => n + 1); day?.refresh?.(); }}
        />,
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
