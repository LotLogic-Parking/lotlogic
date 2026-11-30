import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sheet } from '../../ui/Sheet.jsx';
import { usePhotoViewer } from '../../ui/PhotoViewer.jsx';
import { PhotoFrame } from '../lot/Photo.jsx';
import { createBootRequest, listBootCandidates, listBootRequests, uploadBootRequestPhoto } from '../../lib/requestsApi.js';
import { bootPhotos, reasonLabel, sentLine } from '../../lib/bootRequests.js';
import {
  addPhotos, addPhotosNote, CANDIDATE_HOURS, candidatePhoto, candidatePhotoLabel, candidatePhotos, candidatePlate, candidateStatus, cleanCandidates,
  cleanSent, decidedLine, defaultPropertyId, filterCandidates, loadErrorText, MAX_PHOTOS, NOTES_MAX, openRequestChip, patchPhoto,
  photoPercent, photosCountLine, reasonOptions, removePhoto, requestStatus, seenLine, sendBody, sendError, sendState, SENT_REFRESH_MS, sentFlash,
  suggestedReason, upsertSent, uploadErrorText,
} from '../../lib/bootSender.js';
import { normalizePlate, plateNote } from '../../lib/holdTime.js';
import { prepareFile } from '../../shared/docCard.js';

// ── Boot requests: LotLogic asks the office about one car (2026-11-30) ──
//
// The sending side, in the Enforcement tab, for LotLogic's admins and boot
// agents (lotlogic-backend spec 2026-11-30 boot requests). Pick the property
// (the boot portal's list of the properties you cover; the only one is picked
// for you), then a car the cameras saw in the last 24 hours without a
// long-term parking pass (or type a plate), then in a sheet: 1-8 photos from
// the phone's camera or library, each uploaded the moment it is chosen with
// its own progress and error, a reason, notes (required for Other), Send.
// The office answers by email or on its Today screen; no answer by the
// deadline means no boot. "Sent requests" lists what went out at the property
// and reads again every 30 s while the page is in view.
//
// Every call is the backend's `/boot-approvals*` with the dashboard session
// (lib/requestsApi.js), never the boot-portal function; the server decides who
// may send where. A sheet's work (photos, reason, notes) is kept per car while
// the section is open, so a stray tap outside the sheet loses nothing. Pure
// half: lib/bootSender.js. Styles: .br-* (and the office's .oc-* cards) in
// dashboard.html.

const STORE_KEY = 'lotlogic_boot_request_property';
const TYPED = 'typed';
const UPLOADS_AT_ONCE = 2;
const SENT_SHOWN = 10;

let photoSeq = 0;
const newPhotoId = () => `ph${++photoSeq}`;

function readStored() {
  try { return localStorage.getItem(STORE_KEY) || ''; } catch { return ''; }
}
function writeStored(id) {
  try { if (id) localStorage.setItem(STORE_KEY, id); } catch { /* storage may be blocked */ }
}
function revokeAll(draft) {
  for (const p of draft?.photos || []) if (p.preview) { try { URL.revokeObjectURL(p.preview); } catch { /* already gone */ } }
}

function newDraft({ propertyId, candidate = null, plate = '' }) {
  const open = candidate ? openRequestChip(candidate) : null;
  return {
    propertyId,
    candidate,
    plate: candidate ? candidatePlate(candidate) : plate,
    fixed: !!candidate,
    sessionId: candidate?.session_id || null,
    reason: candidate ? suggestedReason(candidate) : '',
    notes: '',
    photos: [],
    note: '',
    phase: open ? 'exists' : 'form', // form | sending | exists
    error: '',
    existingId: open ? String(candidate.open_request.id) : null,
  };
}

// ── one car the cameras saw ──
function CandidateCard({ c, now, onOpen, onPhoto, cameraFree = false }) {
  const plate = candidatePlate(c);
  const status = candidateStatus(c, now);
  const open = openRequestChip(c, now);
  const seen = seenLine(c, now);
  const hasPhoto = !!candidatePhoto(c, now);
  return (
    <li className={`oc-card is-${status.key} br-cand`} data-testid="br-candidate">
      <PhotoFrame
        url={hasPhoto ? c.camera_photo_url : null}
        plate={plate}
        className="oc-photo"
        onOpen={hasPhoto ? onPhoto : null}
        openLabel={candidatePhotoLabel(plate, { cameraFree })}
      >
        <span className={`oc-chip oc-chip--on is-${status.key}`} aria-hidden="true">{status.text}</span>
      </PhotoFrame>
      <button type="button" className="oc-body oc-body--btn" aria-haspopup="dialog" onClick={onOpen}>
        <span className="oc-top"><span className="oc-plate">{plate}</span></span>
        <span className="pq-sr">{status.text}</span>
        {seen && <span className="oc-line">{seen}</span>}
        {open && <span className={`oc-chip is-${open.key} br-open`}>{open.text}</span>}
        <span className="br-cta">{open ? 'See the request' : 'Send a boot request'}</span>
      </button>
    </li>
  );
}

// ── one sent request ──
function SentRequest({ req, now, onPhotos = null, as: Tag = 'li' }) {
  const status = requestStatus(req, now);
  const photos = bootPhotos(req);
  const first = photos[0] || null;
  const plate = String(req.plate ?? '').trim() || 'This car';
  const notes = String(req.notes ?? '').trim();
  const note = String(req.decision_note ?? '').trim();
  return (
    <Tag className={`br-sent is-${status.key}`} data-testid="br-sent">
      <PhotoFrame
        url={first?.url || null}
        plate={plate}
        className="br-sent-photo"
        onOpen={first && onPhotos ? () => onPhotos(photos, first.key) : null}
        openLabel={`Open the ${photos.length === 1 ? 'photo' : `${photos.length} photos`} of ${plate} full screen`}
      >
        {first && photos.length > 1 && <span className="br-sent-count" aria-hidden="true">{photos.length}</span>}
      </PhotoFrame>
      <div className="br-sent-main">
        <div className="br-sent-top">
          <span className="br-sent-plate">{plate}</span>
          <span className={`oc-chip is-${status.key}`} data-testid="br-sent-status">{status.text}</span>
        </div>
        <span className="br-sent-reason">{reasonLabel(req)}</span>
        {notes && <span className="br-sent-notes">{notes}</span>}
        <span className="br-sent-line">{decidedLine(req, now)}</span>
        {note && <span className="br-sent-notes">Note from the office: {note}</span>}
        {sentLine(req) && <span className="br-sent-meta">{sentLine(req)}</span>}
      </div>
    </Tag>
  );
}

// ── the sheet: photos, reason, notes, Send ──
function PhotoTile({ p, n, onRemove, onRetry }) {
  const [broken, setBroken] = useState(false);
  const pct = photoPercent(p);
  return (
    <li className={`br-shot-item is-${p.status}`} data-testid="br-shot">
      <div className="br-shot">
        {p.preview && !broken
          ? <img src={p.preview} alt={`Photo ${n}`} onError={() => setBroken(true)} />
          : <span className="br-shot-empty">Photo {n}</span>}
        <button type="button" className="br-shot-remove" onClick={onRemove} aria-label={`Remove photo ${n}`}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
        {p.status === 'uploading' && (
          <span className="br-shot-bar" role="progressbar" aria-label={`Photo ${n} upload`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span style={{ width: `${pct}%` }} />
          </span>
        )}
      </div>
      {p.status === 'uploading' && <span className="br-shot-state">{pct > 0 ? `Uploading ${pct}%` : 'Uploading…'}</span>}
      {p.status === 'done' && <span className="br-shot-state is-done">Uploaded</span>}
      {p.status === 'error' && (
        <>
          <span className="br-shot-state is-error" role="alert">{p.error}</span>
          <button type="button" className="pq-btn pq-btn--small br-retry" onClick={onRetry}>Retry</button>
        </>
      )}
    </li>
  );
}

function RequestSheet({ draft, sent, now, onClose, onChange, onAddFiles, onRemovePhoto, onRetryPhoto, onSend }) {
  const plate = draft.fixed ? draft.plate : (normalizePlate(draft.plate) || '');
  const title = `Boot request${plate ? ` · ${plate}` : ''}`;
  const c = draft.candidate;
  const sending = draft.phase === 'sending';

  if (draft.phase === 'exists') {
    const existing = draft.existingId ? (sent || []).find(r => String(r.id) === String(draft.existingId)) : null;
    return (
      <Sheet title={title} onClose={onClose}>
        <div data-testid="br-exists">
          <p className="pq-sheet-copy br-exists-copy">A request for {plate || 'this car'} is already open, so there is nothing more to send. Where it stands:</p>
          {existing
            ? <ul className="br-sent-list"><SentRequest req={existing} now={now} /></ul>
            : <p className="pq-sheet-copy">{sent === null ? 'Loading the request…' : 'It is in Sent requests below.'}</p>}
        </div>
        <div className="pq-sheet-actions">
          <button type="button" className="pq-btn pq-btn--primary" onClick={onClose}>Close</button>
        </div>
      </Sheet>
    );
  }

  const st = sendState(draft);
  const note = draft.fixed ? null : plateNote(draft.plate);
  const full = draft.photos.length >= MAX_PHOTOS;
  const onFiles = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) onAddFiles(files);
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="br-form" data-testid="br-sheet">
        {c && (
          <div className="br-sheet-car">
            <span className={`oc-chip is-${candidateStatus(c, now).key}`}>{candidateStatus(c, now).text}</span>
            {seenLine(c, now) && <span className="br-sheet-seen">{seenLine(c, now)}</span>}
          </div>
        )}
        {!draft.fixed && (
          <div className="pq-field">
            <label className="pq-label" htmlFor="br-plate">Plate</label>
            <input id="br-plate" className="br-input br-input--plate" value={draft.plate} disabled={sending}
              onChange={e => onChange({ plate: e.target.value })} autoComplete="off" autoCapitalize="characters" spellCheck={false}
              placeholder="ABC1234" maxLength={16} />
            {note && <p className="pq-hint">{note}</p>}
          </div>
        )}

        <fieldset className="pq-field br-photos">
          <legend className="pq-label">Photos <span className="br-legend-n">({photosCountLine(draft.photos)})</span></legend>
          <p className="pq-hint br-photos-hint">The car, its plate and what is wrong. 1 to {MAX_PHOTOS} photos; each uploads as soon as you add it.</p>
          {draft.photos.length > 0 && (
            <ul className="br-shots">
              {draft.photos.map((p, i) => (
                <PhotoTile key={p.id} p={p} n={i + 1} onRemove={() => onRemovePhoto(p.id)} onRetry={() => onRetryPhoto(p.id)} />
              ))}
            </ul>
          )}
          {draft.note && <p className="pq-hint" role="status">{draft.note}</p>}
          <div className="br-add">
            <label className={`pq-btn br-add-btn${full || sending ? ' is-off' : ''}`}>
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" /><circle cx="12" cy="13.5" r="3.5" /></svg>
              Take photo
              <input type="file" accept="image/*" capture="environment" multiple className="br-file" disabled={full || sending}
                onChange={onFiles} data-testid="br-camera" />
            </label>
            <label className={`pq-btn br-add-btn${full || sending ? ' is-off' : ''}`}>
              Upload photos
              <input type="file" accept="image/*" multiple className="br-file" disabled={full || sending}
                onChange={onFiles} data-testid="br-library" />
            </label>
          </div>
        </fieldset>

        <div className="pq-field">
          <label className="pq-label" htmlFor="br-reason">Reason</label>
          <select id="br-reason" className="br-input" value={draft.reason} disabled={sending} onChange={e => onChange({ reason: e.target.value })}>
            <option value="">Pick a reason</option>
            {reasonOptions().map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </div>

        <div className="pq-field">
          <label className="pq-label" htmlFor="br-notes">Notes{draft.reason === 'other' ? ' (required for Other)' : ' (optional)'}</label>
          <textarea id="br-notes" className="br-input" rows={3} maxLength={NOTES_MAX} value={draft.notes} disabled={sending}
            onChange={e => onChange({ notes: e.target.value })} placeholder="Where the car is, what you saw" />
        </div>

        <div className="pq-sheet-actions">
          {draft.error && <p className="req-error" role="alert" data-testid="br-error">{draft.error}</p>}
          {!draft.error && st.line && <p className="pq-hint" data-testid="br-missing">{st.line}</p>}
          <button type="button" className="pq-btn pq-btn--primary" onClick={onSend} disabled={!st.ready || sending}>
            {sending ? 'Sending…' : 'Send to the office'}
          </button>
          <button type="button" className="pq-btn pq-btn--quiet" onClick={onClose} disabled={sending}>Not now</button>
        </div>
      </div>
    </Sheet>
  );
}

// `cameraFree`: no camera word in the car cards' names (LotLogic's property
// screen, Gabe 2026-11-30: "dont want cameras on there"). `remember` false:
// the picked property is not stored, so a section scoped to one property
// (that screen's "Send a boot request") leaves the Enforcement tab's choice
// alone. The defaults are the Enforcement tab's.
export default function BootRequestsSection({ properties, cameraFree = false, remember = true }) {
  const list = Array.isArray(properties) ? properties.filter(p => p && p.id != null) : [];
  const [pid, setPid] = useState(() => defaultPropertyId(list, remember ? readStored() : ''));
  const [cands, setCands] = useState(null);
  const [candErr, setCandErr] = useState('');
  const [sent, setSent] = useState(null);
  const [sentErr, setSentErr] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [q, setQ] = useState('');
  const [drafts, setDrafts] = useState({});
  const [openKey, setOpenKey] = useState(null);
  const [flash, setFlash] = useState('');
  const [openViewer, viewer] = usePhotoViewer();
  const now = Date.now();

  const sectionRef = useRef(null);
  const pidRef = useRef(pid);
  pidRef.current = pid;
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const openKeyRef = useRef(openKey);
  openKeyRef.current = openKey;

  // The list arrives after the first render: pick the only property, or the remembered one.
  const ids = list.map(p => String(p.id)).join('|');
  useEffect(() => {
    setPid(prev => (prev && list.some(p => String(p.id) === prev) ? prev : defaultPropertyId(list, remember ? readStored() : '')));
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadCandidates = useCallback(async () => {
    const at = pidRef.current;
    if (!at) return;
    try {
      const r = await listBootCandidates(at, CANDIDATE_HOURS);
      if (pidRef.current !== at) return;
      setCands(cleanCandidates(r));
      setCandErr('');
    } catch (e) {
      if (pidRef.current === at) setCandErr(loadErrorText(e, 'the cars'));
    }
  }, []);

  const loadSent = useCallback(async () => {
    const at = pidRef.current;
    if (!at) return;
    try {
      const r = await listBootRequests(at);
      if (pidRef.current !== at) return;
      setSent(cleanSent(r));
      setSentErr('');
    } catch (e) {
      if (pidRef.current === at) setSentErr(loadErrorText(e, 'the sent requests'));
    }
  }, []);

  const updateDraft = useCallback((key, fn) => {
    setDrafts(d => (d[key] ? { ...d, [key]: fn(d[key]) } : d));
  }, []);
  const discardDraft = useCallback((key) => {
    setDrafts(d => {
      if (!d[key]) return d;
      revokeAll(d[key]);
      const { [key]: _gone, ...rest } = d;
      return rest;
    });
  }, []);

  // A new property: its cars and its sent list; the last property's sheets go.
  useEffect(() => {
    setCands(null); setCandErr(''); setSent(null); setSentErr(''); setQ(''); setFlash(''); setShowAll(false); setOpenKey(null);
    setDrafts(d => { Object.values(d).forEach(revokeAll); return {}; });
    if (!pid) return;
    if (remember) writeStored(pid);
    loadCandidates();
    loadSent();
  }, [pid, loadCandidates, loadSent, remember]);

  // The sent list again every 30 s while the page is in view, and on coming back to it.
  useEffect(() => {
    if (!pid) return undefined;
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const id = setInterval(() => { if (visible()) loadSent(); }, SENT_REFRESH_MS);
    const onVis = () => { if (visible()) loadSent(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [pid, loadSent]);

  // Previews are object URLs: let them go with the section.
  useEffect(() => () => { Object.values(draftsRef.current).forEach(revokeAll); }, []);

  // ── uploads: two at a time, each photo its own progress and error ──
  const queue = useRef([]);
  const active = useRef(0);
  const runUpload = useCallback(async ({ key, id }) => {
    const d = draftsRef.current[key];
    const item = d?.photos.find(p => p.id === id);
    if (!d || !item) return;
    const patch = (p) => updateDraft(key, x => ({ ...x, photos: patchPhoto(x.photos, id, p) }));
    patch({ status: 'uploading', loaded: 0, error: '' });
    let blob = item.file;
    try {
      // Shrunk to 2000 px and re-encoded as JPEG, which also drops the photo's location.
      blob = (await prepareFile(item.file)).blob;
    } catch { /* a photo this browser cannot decode goes as chosen; the server decides */ }
    patch({ total: blob.size || item.total });
    try {
      const r = await uploadBootRequestPhoto(blob, d.propertyId, { onProgress: (loaded, total) => patch({ loaded, total }) });
      if (!r?.photo_key) throw Object.assign(new Error('no photo key'), { status: 500 });
      patch({ status: 'done', key: r.photo_key });
    } catch (e) {
      patch({ status: 'error', error: uploadErrorText(e) });
    }
  }, [updateDraft]);
  const pump = useCallback(() => {
    while (active.current < UPLOADS_AT_ONCE && queue.current.length) {
      const job = queue.current.shift();
      active.current += 1;
      runUpload(job).finally(() => { active.current -= 1; pump(); });
    }
  }, [runUpload]);
  const enqueue = useCallback((key, id) => { queue.current.push({ key, id }); pump(); }, [pump]);

  // ── the sheet ──
  const openCandidate = (c) => {
    const key = normalizePlate(c.normalized_plate || c.plate);
    setFlash('');
    setDrafts(d => {
      const prev = d[key];
      // A request opened since the sheet was last up wins over the kept draft.
      if (prev && !(openRequestChip(c) && prev.phase === 'form')) return { ...d, [key]: { ...prev, candidate: c } };
      if (prev) revokeAll(prev);
      return { ...d, [key]: newDraft({ propertyId: pid, candidate: c }) };
    });
    setOpenKey(key);
  };
  const openTyped = (plate = '') => {
    setFlash('');
    setDrafts(d => {
      const prev = d[TYPED];
      if (prev && (!plate || normalizePlate(plate) === normalizePlate(prev.plate))) return d;
      // Another plate is another car: none of the kept draft's photos, reason or notes go with it.
      if (prev) revokeAll(prev);
      return { ...d, [TYPED]: newDraft({ propertyId: pid, plate }) };
    });
    setOpenKey(TYPED);
  };
  const closeSheet = useCallback(() => {
    const key = openKeyRef.current;
    const d = key ? draftsRef.current[key] : null;
    if (d?.phase === 'sending') return;
    if (d?.phase === 'exists') discardDraft(key);
    setOpenKey(null);
  }, [discardDraft]);

  const draft = openKey ? drafts[openKey] : null;
  const onChange = (patch) => updateDraft(openKey, d => ({ ...d, ...patch, error: '' }));
  const onAddFiles = (files) => {
    const key = openKey;
    const d = draftsRef.current[key];
    if (!d) return;
    const out = addPhotos(d.photos, files, newPhotoId);
    const added = out.items.slice(d.photos.length).map(p => {
      try { return { ...p, preview: URL.createObjectURL(p.file) }; } catch { return p; }
    });
    // The queue reads the draft before React commits the new photos.
    draftsRef.current = { ...draftsRef.current, [key]: { ...d, photos: [...d.photos, ...added] } };
    updateDraft(key, x => ({ ...x, photos: [...x.photos, ...added], note: addPhotosNote(out), error: '' }));
    added.forEach(p => enqueue(key, p.id));
  };
  const onRemovePhoto = (id) => updateDraft(openKey, d => {
    const p = d.photos.find(x => x.id === id);
    if (p?.preview) { try { URL.revokeObjectURL(p.preview); } catch { /* already gone */ } }
    return { ...d, photos: removePhoto(d.photos, id), note: '' };
  });
  const onRetryPhoto = (id) => {
    updateDraft(openKey, d => ({ ...d, photos: patchPhoto(d.photos, id, { status: 'uploading', loaded: 0, error: '' }) }));
    enqueue(openKey, id);
  };

  const onSend = async () => {
    const key = openKey;
    const d = draftsRef.current[key];
    if (!d || d.phase !== 'form' || !sendState(d).ready) return;
    updateDraft(key, x => ({ ...x, phase: 'sending', error: '' }));
    try {
      const r = await createBootRequest(sendBody(d));
      discardDraft(key);
      setOpenKey(k => (k === key ? null : k));
      if (r?.request) setSent(prev => upsertSent(prev, r.request));
      setFlash(sentFlash(r?.request, d.plate));
      loadCandidates();
      loadSent();
    } catch (e) {
      const err = sendError(e);
      if (err.kind === 'exists') {
        updateDraft(key, x => ({ ...x, phase: 'exists', existingId: err.requestId, error: '' }));
        loadSent();
        loadCandidates();
      } else {
        updateDraft(key, x => ({ ...x, phase: 'form', error: err.text }));
      }
    }
  };

  const refresh = () => { setFlash(''); loadCandidates(); loadSent(); };

  const prop = list.find(p => String(p.id) === pid) || null;
  const shown = filterCandidates(cands || [], q);
  const typedQ = normalizePlate(q);
  const sentShown = sent ? (showAll ? sent : sent.slice(0, SENT_SHOWN)) : [];

  return (
    <section ref={sectionRef} className="ls-card br" aria-labelledby="br-title" data-testid="boot-requests">
      <div className="ls-card-head">
        <h3 id="br-title" className="ls-card-title">Boot requests</h3>
        {pid && <button type="button" className="ls-refresh" onClick={refresh}>Refresh</button>}
      </div>
      <p className="ls-note br-intro">Ask the property office about one car. Boot it only after the office approves; no answer means no boot.</p>

      {list.length === 0 && <p className="ls-note">No properties to send from yet.</p>}
      {list.length > 1 && (
        <div className="pq-field br-prop">
          <label className="pq-label" htmlFor="br-property">Property</label>
          <select id="br-property" className="br-input" value={pid} onChange={e => setPid(e.target.value)}>
            <option value="">Pick a property</option>
            {list.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
          </select>
        </div>
      )}
      {list.length === 1 && prop && <p className="br-prop-name">{prop.name}</p>}
      {list.length > 1 && !pid && <p className="ls-note">Pick a property to see the cars seen there.</p>}

      {flash && <p className="enf-ok br-flash" role="status" data-testid="br-flash">{flash}</p>}

      {pid && (
        <>
          <div className="br-sec">
            <div className="br-sec-head">
              <h4 className="br-sec-title">Cars seen in the last {CANDIDATE_HOURS} hours</h4>
            </div>
            <p className="ls-note br-sec-note">Cars with a long-term parking pass are left out. Tap a car to send a request.</p>
            <div className="br-tools">
              <label className="oc-search br-search">
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
                <span className="pq-sr">Search plates</span>
                <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search plates" autoComplete="off" autoCapitalize="characters" spellCheck={false} />
              </label>
              <button type="button" className="pq-btn pq-btn--small" aria-haspopup="dialog" onClick={() => openTyped('')} data-testid="br-type-plate">
                Not in the list? Type the plate
              </button>
            </div>
            {candErr && (
              <div className="br-err" role="alert">
                <span>{candErr}</span>
                <button type="button" className="pq-btn pq-btn--small" onClick={loadCandidates}>Try again</button>
              </div>
            )}
            {cands === null && !candErr && <p className="ls-note">Loading the cars…</p>}
            {cands && cands.length === 0 && <p className="ls-note" data-testid="br-no-cars">No cars without a long-term parking pass were seen here in the last {CANDIDATE_HOURS} hours.</p>}
            {cands && cands.length > 0 && shown.length === 0 && (
              <div className="br-nomatch">
                <span className="ls-note">No car matching {typedQ || q.trim()} was seen.</span>
                {typedQ.length >= 2 && (
                  <button type="button" className="pq-btn pq-btn--small" aria-haspopup="dialog" onClick={() => openTyped(typedQ)}>
                    Send a request for {typedQ}
                  </button>
                )}
              </div>
            )}
            {shown.length > 0 && (
              <ul className="oc-grid oc-grid--sm br-grid">
                {shown.map(c => {
                  const photo = candidatePhoto(c, now);
                  return (
                    <CandidateCard key={c.normalized_plate || c.plate} c={c} now={now} cameraFree={cameraFree}
                      onOpen={() => openCandidate(c)}
                      onPhoto={() => photo && openViewer(candidatePhotos(shown, now), photo.key)} />
                  );
                })}
              </ul>
            )}
          </div>

          <div className="br-sec">
            <div className="br-sec-head">
              <h4 className="br-sec-title">Sent requests{sent && sent.length ? ` · ${sent.length}` : ''}</h4>
            </div>
            {sentErr && (
              <div className="br-err" role="alert">
                <span>{sentErr}</span>
                <button type="button" className="pq-btn pq-btn--small" onClick={loadSent}>Try again</button>
              </div>
            )}
            {sent === null && !sentErr && <p className="ls-note">Loading the sent requests…</p>}
            {sent && sent.length === 0 && <p className="ls-note" data-testid="br-no-sent">No requests sent at this property yet.</p>}
            {sentShown.length > 0 && (
              <ul className="br-sent-list">
                {sentShown.map(r => <SentRequest key={r.id} req={r} now={now} onPhotos={openViewer} />)}
              </ul>
            )}
            {sent && sent.length > SENT_SHOWN && (
              <button type="button" className="pq-btn pq-btn--small br-more" onClick={() => setShowAll(v => !v)}>
                {showAll ? 'Show fewer' : `Show all ${sent.length}`}
              </button>
            )}
          </div>
        </>
      )}

      {/* Straight into the themed .app shell: inline, the page's stacking put the phone's bottom nav over the Send row. */}
      {draft && createPortal(
        <RequestSheet draft={draft} sent={sent} now={now} onClose={closeSheet} onChange={onChange}
          onAddFiles={onAddFiles} onRemovePhoto={onRemovePhoto} onRetryPhoto={onRetryPhoto} onSend={onSend} />,
        sectionRef.current?.closest('.app') || document.body,
      )}
      {viewer}
    </section>
  );
}
