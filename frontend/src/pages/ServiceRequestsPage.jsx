import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/api.js';
import {
  STATUS_FILTERS, ageLabel, applyChange, emptyLine, handledLine, listFrom, listPath,
  mailtoHref, newestFirst, photoPath, spansProperties, telHref, whenLabel, whoLine,
} from '../lib/serviceRequests.js';
import { fetchDocBlob, useInView, useObjectUrl } from './permits/docs.js';
import { SkeletonCards } from '../ui/Skeletons.jsx';
import { useToast } from '../ui/Toast.jsx';

// ── Parking problems (the inbox) ──────────────────────────────
//
// Reports people at the property send from its QR page. One screen for every
// login that covers the property: the leasing office, LotLogic's platform
// admins, and the enforcement company / LotLogic agents. The backend decides
// which reports each session sees; this page never sends an owner or partner
// id. Nothing here dispatches anyone: a person reads the report and decides,
// then marks it handled.
//
// The route may not be deployed yet: a failed or 404 read is an empty inbox,
// quietly (no toast), and a later failure keeps the last list.

const POLL_MS = 60_000;

const BTN = {
  border: '1px solid var(--border)', borderRadius: 8, padding: '9px 14px',
  fontSize: 13, fontWeight: 700, cursor: 'pointer', minHeight: 44,
  background: 'var(--bg-inset)', color: 'var(--text-primary)', fontFamily: 'inherit',
};
const PRIMARY = { ...BTN, background: 'var(--accent)', color: 'var(--accent-ink)', border: '1px solid var(--accent)' };
const CARD = {
  background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 12,
  padding: 14, marginBottom: 10,
};
const LINK = { color: 'var(--accent-text)', fontWeight: 700, textDecoration: 'none', overflowWrap: 'anywhere' };

/**
 * @param {{propertyId?: string|null, onCountChange?: (n: number) => void}} props
 *   `propertyId` narrows the list to one property; `onCountChange` hands the
 *   server's open count to the nav badge after every read and write.
 */
export function ServiceRequestsPage({ propertyId = null, onCountChange }) {
  const { addToast } = useToast();
  const [filter, setFilter] = useState('open');
  const [requests, setRequests] = useState([]);
  const [openCount, setOpenCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const countRef = useRef(onCountChange);
  countRef.current = onCountChange;

  const load = useCallback(async (which = filterRef.current) => {
    let body = null;
    try { body = await apiFetch(listPath(which, propertyId)); } catch { body = undefined; }
    if (which !== filterRef.current) return;
    setNow(Date.now());
    setLoading(false);
    // undefined: the read failed. Keep what is shown; the first failure is an empty inbox.
    if (body === undefined) return;
    const { requests: list, openCount: n } = listFrom(body);
    setRequests(newestFirst(list));
    setOpenCount(n);
    countRef.current?.(n);
  }, [propertyId]);

  useEffect(() => {
    setLoading(true);
    setRequests([]);
    load(filter);
  }, [filter, load]);

  useEffect(() => {
    const tick = () => { if (document.visibilityState !== 'hidden') load(); };
    const t = setInterval(tick, POLL_MS);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  const act = useCallback(async (request, action) => {
    setBusyId(request.id);
    try {
      const body = await apiFetch(`/service-requests/${encodeURIComponent(request.id)}/${action}`, { method: 'POST' });
      const changed = body?.request || null;
      if (changed) setRequests(list => applyChange(list, changed, filterRef.current));
      addToast(action === 'handle' ? 'Marked handled.' : 'Reopened.', 'success');
      load();
    } catch (err) {
      addToast(err?.status === 404 ? 'That report is no longer here.' : 'Couldn’t save that. Try again.', 'error');
      load();
    } finally {
      setBusyId(null);
    }
  }, [addToast, load]);

  const showProperty = !propertyId && spansProperties(requests);

  return (
    <div style={{ padding: '0 2px 24px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12 }}>
        <h2 style={{ fontSize: 12, fontWeight: 800, letterSpacing: '.1em', margin: 0, color: 'var(--text-muted)' }}>
          PARKING PROBLEMS
        </h2>
        {openCount > 0 && (
          <span style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 700, color: 'var(--accent-text)' }}>
            {openCount} open
          </span>
        )}
      </div>

      <div role="tablist" aria-label="Filter reports" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        {STATUS_FILTERS.map(f => (
          <button
            key={f.id}
            role="tab"
            type="button"
            aria-selected={filter === f.id}
            onClick={() => setFilter(f.id)}
            style={{
              borderRadius: 999, padding: '7px 13px', fontSize: 12, fontWeight: 700,
              minHeight: 36, cursor: 'pointer', fontFamily: 'inherit',
              background: filter === f.id ? 'var(--accent)' : 'var(--bg-inset)',
              color: filter === f.id ? 'var(--accent-ink)' : 'var(--text-secondary)',
              border: `1px solid ${filter === f.id ? 'var(--accent)' : 'var(--border)'}`,
            }}
          >
            {f.label}{f.id === 'open' && openCount > 0 ? ` ${openCount}` : ''}
          </button>
        ))}
      </div>

      {loading && <SkeletonCards count={2} />}

      {!loading && requests.length === 0 && (
        <div style={{ ...CARD, padding: 18, textAlign: 'center', fontSize: 13, color: 'var(--text-muted)' }}>
          {emptyLine(filter)}
        </div>
      )}

      {!loading && requests.map(r => (
        <ReportCard
          key={r.id}
          request={r}
          now={now}
          showProperty={showProperty}
          busy={busyId === r.id}
          onHandle={() => act(r, 'handle')}
          onReopen={() => act(r, 'reopen')}
        />
      ))}
    </div>
  );
}

function ReportCard({ request: r, now, showProperty, busy, onHandle, onReopen }) {
  const tel = telHref(r.phone);
  const mail = mailtoHref(r.email);
  const who = whoLine(r);
  const handled = r.status === 'handled';
  return (
    <article style={{ ...CARD, opacity: handled ? 0.85 : 1 }} aria-label={`Report ${r.reference_id || ''}`.trim()}>
      {showProperty && r.property_name && (
        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.06em', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 4 }}>
          {r.property_name}
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text-primary)' }}>{who || 'Report'}</div>
        <div style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-muted)' }} title={whenLabel(r.created_at)}>
          {ageLabel(r.created_at, now)}
        </div>
      </div>
      {(tel || mail) && (
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 6, fontSize: 13 }}>
          {tel && <a href={tel} style={LINK}>{r.phone}</a>}
          {mail && <a href={mail} style={LINK}>{r.email}</a>}
        </div>
      )}
      {r.description && (
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '10px 0 0', fontSize: 14, lineHeight: 1.45, color: 'var(--text-primary)' }}>
          {r.description}
        </p>
      )}
      <ReportPhoto request={r} />
      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10 }}>
        {[whenLabel(r.created_at), r.reference_id].filter(Boolean).join(' · ')}
      </div>
      {handled && (
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>{handledLine(r)}</div>
      )}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
        {handled
          ? <button type="button" style={BTN} disabled={busy} onClick={onReopen}>{busy ? 'Saving…' : 'Reopen'}</button>
          : <button type="button" style={PRIMARY} disabled={busy} onClick={onHandle}>{busy ? 'Saving…' : 'Mark handled'}</button>}
      </div>
    </article>
  );
}

// The photo of the car, fetched with the session's token once the card nears
// the screen (an <img src> cannot carry it). Tap opens it full size; a file the
// browser cannot draw (HEIC on Chrome) offers Download instead.
function ReportPhoto({ request }) {
  const ref = useRef(null);
  const seen = useInView(ref);
  const path = photoPath(request);
  const [state, setState] = useState({ status: 'idle', blob: null });
  const [broken, setBroken] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path || !seen) return undefined;
    let live = true;
    setState({ status: 'loading', blob: null });
    setBroken(false);
    fetchDocBlob(path).then(
      blob => { if (live) setState({ status: 'ready', blob }); },
      () => { if (live) setState({ status: 'error', blob: null }); },
    );
    return () => { live = false; };
  }, [path, seen, attempt]);
  const url = useObjectUrl(state.status === 'ready' ? state.blob : null);
  if (!path) return null;
  const label = `Photo of the car${request.reference_id ? ` · ${request.reference_id}` : ''}`;
  const box = { display: 'block', marginTop: 10, borderRadius: 10, overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--bg-inset)' };
  return (
    <div ref={ref}>
      {state.status === 'ready' && url && !broken && (
        <a href={url} target="_blank" rel="noopener noreferrer" style={box} aria-label={`${label}, open full size`}>
          <img src={url} alt={label} onError={() => setBroken(true)}
            style={{ display: 'block', width: '100%', maxHeight: 320, objectFit: 'cover' }} />
        </a>
      )}
      {state.status === 'ready' && url && broken && (
        <a href={url} download={`car-${request.reference_id || 'photo'}`} style={{ ...LINK, display: 'inline-block', marginTop: 10, fontSize: 13 }}>
          Download photo of the car
        </a>
      )}
      {(state.status === 'idle' || state.status === 'loading') && (
        <div style={{ ...box, height: 160 }} aria-label="Loading photo of the car" role="img" />
      )}
      {state.status === 'error' && (
        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-muted)' }}>
          Couldn’t load the photo.{' '}
          <button type="button" onClick={() => setAttempt(n => n + 1)}
            style={{ ...BTN, minHeight: 32, padding: '4px 10px', fontSize: 12 }}>Try again</button>
        </div>
      )}
    </div>
  );
}

export default ServiceRequestsPage;
