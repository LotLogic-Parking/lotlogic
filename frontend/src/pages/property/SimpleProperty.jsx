import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getPermits, getPresence, listAllPauses, listBootRequests, listPauses, listRequests } from '../../lib/requestsApi.js';
import { queueRows } from '../../lib/permitsQueue.js';
import { carCounts, carKind, carPhotos, filterCars } from '../../lib/officeCars.js';
import { pauseBanners } from '../../lib/pause.js';
import { enforcementStatus } from '../../lib/bootRequests.js';
import { goLiveLabel, startsLater } from '../../lib/officeToday.js';
import {
  CAR_STATUS_TEXT, PP_TABS, attentionShown, bottomNavItems, carLineFor, checkVerdict, nowChips,
} from '../../lib/propertyPage.js';
import { usePhotoViewer } from '../../ui/PhotoViewer.jsx';
import { useMediaQuery } from '../permits/docs.js';
import { CarCard } from '../office/CarCard.jsx';
import { PlateCheck } from '../office/OfficeToday.jsx';

// ── The property page, simplified: its parts ──────────────────
//
// Gabe, 2026-11-30, on the property page: "on the mobile app it slides you
// down all the way, the dashboard is disorganized with how it displays
// everything" — and approved the mockup (Property.dc.html, PropertyPhone.dc.html).
// What a platform admin (LotLogic) and a tow company get at an apartment:
// the header with the plate check, one "Needs attention" list, then three
// tabs. ALPRPropertyDetailPage composes these with the sections it already
// had (Requests, the approval queue, Settings …), each moved into a tab or a
// place behind "More" / Settings instead of stacked. Pure half:
// lib/propertyPage.js. Styles: .pp-* in dashboard.html, over the office's
// .ot-* / .oc-* / .pq-* parts. No fee, no camera (decision 2026-11-30).

const REFRESH_MS = 60000;
const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

/** Re-run `load` every minute while the page is visible. */
function usePoll(load, enabled = true) {
  useEffect(() => {
    if (!enabled) return undefined;
    load();
    const id = setInterval(() => { if (visible()) load(); }, REFRESH_MS);
    return () => clearInterval(id);
  }, [load, enabled]);
}

/**
 * What the page reads for the header, "Needs attention", the cards and the
 * History list. Every route here is one the dashboard already calls
 * (Today, Passes, Live, the Properties panel, Enforcement); nothing new on
 * the backend. A failed read leaves its part out, never a guessed zero.
 */
export function useSimpleFeeds({ propertyId, isOwner, isPartner, platformAdmin, cameras, polls = null }) {
  const [presence, setPresence] = useState(null);
  const [presenceFailed, setPresenceFailed] = useState(false);
  const [permits, setPermits] = useState(null);
  // The permits payload as the route answers it (Now › List reads the documents' flags from it).
  const [permitsRaw, setPermitsRaw] = useState(null);
  const [requests, setRequests] = useState(null);
  const [boots, setBoots] = useState(null);
  const [pauses, setPauses] = useState(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const loadPresence = useCallback(async () => {
    if (!propertyId || cameras === false) return;
    try { const out = await getPresence(propertyId); if (live.current) { setPresence(out); setPresenceFailed(false); } } catch { if (live.current) setPresenceFailed(true); }
  }, [propertyId, cameras]);
  const loadPermits = useCallback(async () => {
    if (!propertyId) return;
    try { const out = await getPermits(propertyId); if (live.current) { setPermitsRaw(out); setPermits(queueRows(out)); } } catch { /* keep the last answer */ }
  }, [propertyId]);
  const loadRequests = useCallback(async () => {
    if (!propertyId) return;
    try { const out = await listRequests({ property_id: propertyId, view: 'active' }); if (live.current) setRequests(Array.isArray(out?.items) ? out.items : []); } catch { /* keep the last answer */ }
  }, [propertyId]);
  // Boot requests: LotLogic's own (the sending side lists them on Enforcement).
  // A route that is not there yet hides them, as on the office's Today.
  const bootsLoaded = useRef(false);
  const loadBoots = useCallback(async () => {
    if (!propertyId || !platformAdmin) return;
    try {
      const out = await listBootRequests(propertyId, 'pending');
      if (!live.current) return;
      if (Array.isArray(out?.requests)) { bootsLoaded.current = true; setBoots(out.requests); }
    } catch { if (live.current && !bootsLoaded.current) setBoots(null); }
  }, [propertyId, platformAdmin]);
  // The pauses behind the enforcement status: the property's own list for
  // LotLogic (as on the Properties panel), the company-wide one for a tow
  // company (as on its Requests tab). Nothing shows until one has answered.
  const loadPauses = useCallback(async () => {
    if (!propertyId) return;
    try {
      const out = isPartner || !isOwner ? await listAllPauses() : await listPauses(propertyId);
      const list = Array.isArray(out?.pauses) ? out.pauses : null;
      if (live.current && list) setPauses(isPartner || !isOwner ? list.filter(p => !p?.property_id || p.property_id === propertyId) : list);
    } catch { /* keep the last answer */ }
  }, [propertyId, isPartner, isOwner]);

  // A view that reads one of these itself (lib/propertyPage.js pagePolls)
  // stops the page's poll while it is open and hands each answer up through
  // take*, so the header, "Needs attention" and More stay as fresh as it is.
  usePoll(loadPresence, cameras !== false && polls?.presence !== false);
  usePoll(loadPermits, polls?.permits !== false);
  usePoll(loadRequests, polls?.requests !== false);
  const takePresence = useCallback((out) => { if (live.current && out) { setPresence(out); setPresenceFailed(false); } }, []);
  const takePermitRows = useCallback((rows) => { if (live.current && Array.isArray(rows)) setPermits(rows); }, []);
  const takeRequests = useCallback((items) => { if (live.current && Array.isArray(items)) setRequests(items); }, []);
  // LotLogic's screen turns these two off: its Today reads them itself.
  usePoll(loadBoots, !!platformAdmin && polls?.boots !== false);
  usePoll(loadPauses, polls?.pauses !== false);

  return {
    presence, presenceFailed, permits, permitsRaw, requests, boots, pauses, loadPresence, loadPermits, loadRequests,
    takePresence, takePermitRows, takeRequests,
  };
}

/** On / paused until … / starts …, or null until the pauses have been read. */
export function useEnforcementStatus(pauses, goLiveDate, now) {
  return useMemo(() => enforcementStatus({
    banners: pauses === null ? null : pauseBanners(pauses, now),
    beforeGoLive: startsLater(goLiveDate, now),
    goLiveLabel: goLiveLabel(goLiveDate),
  }), [pauses, goLiveDate, now]);
}

// ── The header ───────────────────────────────────────────────

export function PropertyHeader({ property, line, status, onAdd, onSettings, settingsOpen, presence, permitsRows, holds, canRequest, onTow }) {
  return (
    <header className="pp-head" data-testid="pp-head">
      <div className="pp-head-row">
        <div className="pp-head-id">
          <h1 className="pp-head-name">{property.name}</h1>
          {line && <div className="pp-head-sub">{line}</div>}
          {/* A phone says the status as a line under the name (the mockup); the chip is the laptop's. */}
          {status && <div className={`pp-head-status is-${status.key}`}>{status.text}</div>}
        </div>
        {status && (
          <span className={`ot-enf pp-enf is-${status.key}`} role="status" data-testid="enforcement-status">
            <span className="ot-enf-dot" aria-hidden="true" />{status.text}
          </span>
        )}
        <div className="pp-head-tools">
          {onSettings && (
            <button type="button" className="pq-btn pp-settings-btn" aria-pressed={settingsOpen} onClick={onSettings}>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
              <span className="pp-settings-words">Settings</span>
            </button>
          )}
          {onAdd && (
            <button type="button" className="pq-btn pq-btn--primary pp-add" onClick={onAdd}>
              <span aria-hidden="true">+</span> <span className="pp-add-words">Parking pass</span>
            </button>
          )}
        </div>
      </div>
      <PlateCheck
        property={property}
        presence={presence}
        permitsRows={permitsRows}
        holds={holds}
        canRequest={canRequest}
        onTow={onTow}
        search
        verdictFor={checkVerdict}
      />
    </header>
  );
}

// ── Needs attention ──────────────────────────────────────────

export function AttentionList({ rows, loading, onOpen }) {
  const phone = useMediaQuery('(max-width: 640px)');
  const [expanded, setExpanded] = useState(false);
  const { rows: shown, more } = attentionShown(rows, expanded, phone ? 2 : 4);
  return (
    <section className="ot-card pp-att" aria-labelledby="pp-att-title" data-testid="needs-attention">
      <div className="pp-att-head">
        <h2 id="pp-att-title" className="ot-sec-title">Needs attention{rows.length > 0 && <span className="pp-att-n"> · {rows.length}</span>}</h2>
        <span className="pp-att-hint">Everything that needs a person, in one list</span>
      </div>
      {rows.length === 0 ? (
        <p className="pp-att-empty">{loading ? 'Checking…' : 'Nothing needs attention right now.'}</p>
      ) : (
        <ul className="pp-att-list">
          {shown.map(r => (
            <li key={r.key} className="pp-att-row" data-testid="attention-row" data-kind={r.kind}>
              <button type="button" className="pp-att-btn" onClick={() => onOpen(r.target)}>
                <span className={`pp-dot is-${r.tone}`} aria-hidden="true" />
                <span className="pp-att-text"><strong className="pp-att-plate">{r.plate || '—'}</strong> {r.text}</span>
                <span className="pp-att-go">{r.action}<span aria-hidden="true"> ›</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {(more || (expanded && rows.length > (phone ? 2 : 4))) && (
        <button type="button" className="pp-att-more" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
          {more || 'Show fewer'}
        </button>
      )}
    </section>
  );
}

// ── The tabs, and "More" ─────────────────────────────────────

/**
 * "More": a disclosure (a button that shows a list of buttons), not an ARIA
 * menu: aria-expanded + aria-controls, Tab moves through the list, Escape
 * closes it and gives the focus back to the button, a click anywhere else
 * closes it. Escape pressed somewhere else (Check a plate, a form opened over
 * the page) only closes the list: the focus stays there. The simplified page
 * puts it beside its tabs; LotLogic's screen beside its Today | Vehicles
 * switch (`className` adds that header's look). Items: `{id, label, count?}`.
 */
export function MoreMenu({ items, onPick, className = '' }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef(null);
  const moreBtn = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!wrap.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => {
      if (e.key !== 'Escape') return;
      const inside = !!wrap.current?.contains(document.activeElement);
      setOpen(false);
      if (inside) moreBtn.current?.focus();
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!items || items.length === 0) return null;
  return (
    <div className="pp-more" ref={wrap}>
      <button ref={moreBtn} type="button" className={`pq-btn pp-more-btn${className ? ` ${className}` : ''}`} aria-expanded={open} aria-controls={open ? 'pp-more-list' : undefined} onClick={() => setOpen(v => !v)}>More</button>
      {open && (
        <ul id="pp-more-list" className="pp-more-menu" data-testid="pp-more-menu">
          {items.map(i => (
            <li key={i.id}>
              <button type="button" className="pp-more-item" onClick={() => { setOpen(false); onPick(i.id); }}>
                {i.label}{i.count > 0 && <span className="pp-more-n"> · {i.count}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function PropertyTabs({ view, onTab, moreItems, onMore }) {
  const onTabKey = (e) => {
    const i = PP_TABS.findIndex(t => t.id === view);
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    let next = null;
    if (e.key === 'Home') next = PP_TABS[0];
    else if (e.key === 'End') next = PP_TABS[PP_TABS.length - 1];
    else if (step) next = PP_TABS[(Math.max(0, i) + step + PP_TABS.length) % PP_TABS.length];
    if (!next) return;
    e.preventDefault();
    onTab(next.id);
    requestAnimationFrame(() => document.getElementById(`pp-tab-${next.id}`)?.focus());
  };
  return (
    <div className="pp-tabbar">
      <div className="pp-tabs" role="tablist" aria-label="Property" onKeyDown={onTabKey}>
        {PP_TABS.map(t => (
          <button
            key={t.id}
            id={`pp-tab-${t.id}`}
            type="button"
            role="tab"
            className="pp-tab"
            aria-selected={view === t.id}
            aria-controls="pp-panel"
            tabIndex={view === t.id || (!PP_TABS.some(x => x.id === view) && t.id === 'now') ? 0 : -1}
            onClick={() => onTab(t.id)}
          >
            <span className="pp-tab-long">{t.label}</span>
            <span className="pp-tab-short">{t.short}</span>
          </button>
        ))}
      </div>
      <MoreMenu items={moreItems} onPick={onMore} />
    </div>
  );
}

/** A small segmented switch inside a tab (Cards | List, Activity | Visits). */
export function SubSwitch({ label, items, value, onChange }) {
  if (!items || items.length < 2) return null;
  return (
    <div className="pq-segments pp-sub" role="group" aria-label={label}>
      {items.map(i => (
        <button key={i.id} type="button" className="pq-segment" aria-pressed={value === i.id} onClick={() => onChange(i.id)}>{i.label}</button>
      ))}
    </div>
  );
}

/**
 * The title line of a place that is not a tab (Requests, Settings …), with the
 * way back. The title takes the focus when a place is opened from More, a
 * row or the bar (`#pp-place-title`, tabIndex -1), so the keyboard and a
 * screen reader land where the page now is instead of on the page body.
 */
export function PlaceHead({ title, onBack }) {
  return (
    <div className="pp-place-head">
      <button type="button" className="pp-back" onClick={onBack}><span aria-hidden="true">← </span>Back</button>
      <h2 id="pp-place-title" className="ot-sec-title" tabIndex={-1}>{title}</h2>
    </div>
  );
}

// ── On the property now: the cards ───────────────────────────

export function NowCards({ presence, failed, onRetry, now, filter, onFilter, q, onClearQ, noCamera }) {
  const [openViewer, viewer] = usePhotoViewer();
  const rows = presence?.on_property;
  const counts = useMemo(() => carCounts(rows, now), [rows, now]);
  const chips = nowChips(counts);
  const shown = useMemo(() => filterCars(rows, { filter, q }, now), [rows, filter, q, now]);
  useEffect(() => { if (presence && !chips.some(c => c.key === filter)) onFilter('all'); }, [presence, chips, filter, onFilter]);
  const photos = useMemo(() => carPhotos(shown, now).map(p => ({ ...p, status: p.status && { ...p.status, text: CAR_STATUS_TEXT[p.status.key] || p.status.text } })), [shown, now]);
  const openPhoto = (row) => {
    const key = `car:${row?.session_id ?? ''}:${row?.plate ?? ''}`;
    if (photos.some(p => p.key === key)) openViewer(photos, key);
  };

  if (noCamera) {
    return <p className="ot-empty pp-empty" data-testid="pp-now-empty">This property does not list the cars on it yet. The registered vehicles are under Parking passes.</p>;
  }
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
      <ul className="oc-grid pp-grid" aria-hidden="true">
        {[0, 1, 2, 3].map(i => <li key={i} className="oc-card oc-card--skel"><span className="ot-skel oc-skel-photo" /><span className="ot-skel ot-skel--name" /></li>)}
      </ul>
    );
  } else if (shown.length === 0) {
    body = <p className="ot-empty pp-empty">{q ? `No car here matches “${q}”.` : counts.all === 0 ? 'No cars on the property right now.' : 'No cars here right now match this filter.'}</p>;
  } else {
    body = (
      <ul className="oc-grid pp-grid" aria-label="Cars on the property now">
        {shown.map(row => (
          <CarCard
            key={`${row.session_id ?? ''}:${row.plate ?? ''}`}
            row={row}
            now={now}
            statusText={CAR_STATUS_TEXT[carKind(row, now)]}
            lineText={carLineFor(row, now)}
            onOpenPhoto={openPhoto}
          />
        ))}
      </ul>
    );
  }
  return (
    <div className="pp-now" data-testid="pp-now-cards">
      {presence && counts.all > 0 && (
        <div className="oc-filters pp-filters" role="group" aria-label="Filter">
          {chips.map(c => (
            <button key={c.key} type="button" className="oc-filter" aria-pressed={filter === c.key} onClick={() => onFilter(c.key)}>
              {c.label} <span className="oc-filter-n">{c.count}</span>
            </button>
          ))}
        </div>
      )}
      {q && (
        <p className="pp-q">Showing <span className="pq-plate">{q}</span> <button type="button" className="ot-link" onClick={onClearQ}>Show every car</button></p>
      )}
      {body}
      {viewer}
    </div>
  );
}

// ── History ──────────────────────────────────────────────────

export function HistoryList({ rows }) {
  if (!rows.length) return <p className="ot-empty pp-empty">Nothing yet. Cars coming and going, parking passes and requests show here.</p>;
  return (
    <ol className="ot-card pp-history" aria-label="What happened here" data-testid="pp-history">
      {rows.map(h => (
        <li key={h.key} className="pp-history-row">
          <span className="pp-history-when">{h.when}</span>
          <span className="pp-history-plate">{h.plate || '—'}</span>
          <span className="pp-history-what">{h.what}</span>
        </li>
      ))}
    </ol>
  );
}

// ── The phone's bottom navigation ────────────────────────────

const NAV_ICONS = {
  properties: <path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  requests: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  boots: <><rect x="4" y="9" width="16" height="11" rx="2" /><path d="M8 9V6a4 4 0 0 1 8 0v3" /></>,
  problems: <><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M12 7v4M12 14h.01" /></>,
  account: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
};

/**
 * Properties · Requests · Boots · Account on a phone (≤ 640 px), in place of
 * the app's own bar while this page is open (dashboard.html hides
 * `.bottom-nav` when `.pp-nav` is on the page). Rendered into `.app` so the
 * page's entrance transform cannot pin it to the page box. Clears the iPhone
 * home indicator (env(safe-area-inset-bottom)), in Safari and in the app's
 * WebView alike.
 */
export function PropertyBottomNav({ anchorRef, canGoBack, appTabs, current, onGo, badges = {} }) {
  const [layer, setLayer] = useState(null);
  useEffect(() => { setLayer(anchorRef.current?.closest('.app') || document.body); }, [anchorRef]);
  const items = bottomNavItems({ canGoBack, appTabs, current });
  if (!layer) return null;
  return createPortal(
    <nav className="pp-nav" aria-label="Property navigation" data-testid="pp-bottom-nav">
      {items.map(i => {
        // The app's badge for this item (Requests), worded as the app's bar words it.
        const n = Number(badges?.[i.id]) || 0;
        return (
          <button
            key={i.id}
            type="button"
            className={`pp-nav-item${i.current ? ' is-current' : ''}`}
            aria-current={i.current ? 'page' : undefined}
            aria-label={n > 0 ? `${i.label}, ${n} pending` : undefined}
            onClick={() => onGo(i.to)}
          >
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">{NAV_ICONS[i.id]}</svg>
            <span>{i.label}</span>
            {n > 0 && <span className="pp-nav-badge" aria-hidden="true">{n}</span>}
          </button>
        );
      })}
    </nav>,
    layer,
  );
}
