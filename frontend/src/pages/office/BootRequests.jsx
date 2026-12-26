import React, { useCallback, useRef, useState } from 'react';
import { Sheet } from '../../ui/Sheet.jsx';
import { decideBootRequest } from '../../lib/requestsApi.js';
import {
  bootPhotos, decisionCopy, decisionError, decisionOutcome, expiryLine, isPastDeadline, reasonLabel, sentLine,
} from '../../lib/bootRequests.js';
import { PhotoFrame } from '../lot/Photo.jsx';
import { PlateTimeline } from '../lot/PlateTimeline.jsx';

// ── Boot requests on Today (office redesign, 2026-11-30) ──────
//
// Our boot team asks the office about one car (lotlogic-backend spec
// 2026-11-30): the photos, the reason, the notes and the deadline, then
// Approve boot / Deny, each asked once in a sheet before anything is sent
// (`POST /boot-approvals/{id}/decide`). Only where the server says
// `can_decide` (an admin or manager of the property, while pending). No
// answer by the deadline means the car is not booted, and the card says so.
// The list is read by OfficeToday, which hides the whole section when the
// route answers with an error (it may not be deployed yet). Pure half:
// lib/bootRequests.js. Styles: .ob-* in dashboard.html.
//
// `audience` 'lotlogic' (LotLogic's own Today, a platform admin): the server
// never gives LotLogic `can_decide` (only the property office answers), so a
// waiting request reads "Waiting on the office to answer." with no buttons.

export function BootRequestCard({ req, now, propertyId, onDecide, onOpenPhotos, audience = 'office' }) {
  const [sightings, setSightings] = useState(false);
  const photos = bootPhotos(req);
  const past = isPastDeadline(req, now);
  const plate = String(req.plate ?? '').trim() || 'This car';
  const first = photos[0] || null;
  const panelId = `ob-seen-${String(req.id).replace(/[^A-Za-z0-9_-]/g, '_')}`;
  return (
    <li className={`ob-req${past ? ' is-past' : ''}`} data-testid="boot-request">
      <PhotoFrame
        url={first?.url || null}
        plate={plate}
        className="ob-photo"
        onOpen={first ? () => onOpenPhotos(photos, first.key) : null}
        openLabel={`Open the ${photos.length === 1 ? 'photo' : `${photos.length} photos`} of ${plate} full screen`}
      >
        {first && <span className="ob-photo-plate" aria-hidden="true">{plate}</span>}
        {first && <span className="ob-photo-hint" aria-hidden="true">{photos.length > 1 ? `${photos.length} photos · tap to enlarge` : 'Tap to enlarge'}</span>}
      </PhotoFrame>
      <div className="ob-main">
        <div className="ob-tags">
          <span className="oc-chip is-boot">Boot request</span>
          <span className="ob-exp">{expiryLine(req, now, { audience })}</span>
        </div>
        <span className="ob-plate">{plate}</span>
        <span className="ob-reason">{reasonLabel(req)}</span>
        {String(req.notes ?? '').trim() && <span className="ob-notes">{String(req.notes).trim()}</span>}
        {sentLine(req) && <span className="ob-sent">{sentLine(req)}</span>}
        <div className="ob-acts">
          {!past && req.can_decide && (
            <>
              <button type="button" className="pq-btn ob-approve" aria-haspopup="dialog" onClick={() => onDecide(req, 'approve')}>Approve boot</button>
              <button type="button" className="pq-btn ob-deny" aria-haspopup="dialog" onClick={() => onDecide(req, 'deny')}>Deny</button>
            </>
          )}
          {!past && !req.can_decide && (
            <span className="ob-who">{audience === 'lotlogic' ? 'Waiting on the office to answer.' : 'An admin or manager of the property answers this.'}</span>
          )}
          <button type="button" className="ot-link" aria-expanded={sightings} aria-controls={panelId} onClick={() => setSightings(v => !v)}>
            {sightings ? 'Hide the sightings' : 'See every sighting'}
          </button>
        </div>
      </div>
      <div id={panelId} className="ob-seen" hidden={!sightings}>
        {sightings && (
          <PlateTimeline propertyId={propertyId} plate={req.plate} title="Every sighting" blue onOpenPhoto={onOpenPhotos} />
        )}
      </div>
    </li>
  );
}

/**
 * The sheet's close handler, stable across re-renders: useFocusTrap re-arms on
 * a new one, which pulls focus out of the note on every keystroke (as in
 * PauseSheet.jsx). Does nothing while the answer is being sent.
 */
function useStableClose(onClose, busyRef) {
  const latest = useRef(onClose);
  latest.current = onClose;
  return useCallback(() => { if (!busyRef.current) latest.current(); }, [busyRef]);
}

/** Approve boot / Deny, asked once: what happens, an optional note, then the answer. */
export function BootDecisionSheet({ req, decision, propertyName, onClose, onDone, onGone }) {
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const close = useStableClose(onClose, busy);
  const copy = decisionCopy(decision, req, propertyName);

  async function go() {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setError('');
    try {
      const trimmed = note.trim();
      const out = await decideBootRequest(req.id, trimmed ? { decision, note: trimmed } : { decision });
      busy.current = false;
      onDone(out?.request || null, decisionOutcome(decision, out?.request, req));
    } catch (err) {
      busy.current = false;
      setSending(false);
      const { gone, text } = decisionError(err);
      if (gone) onGone(text);
      else setError(text);
    }
  }

  return (
    <Sheet title={copy.title} onClose={close}>
      <p className="pq-sheet-copy">{copy.body}</p>
      <label className="pq-label" htmlFor="ob-note">Note for our boot team (optional)</label>
      <textarea id="ob-note" className="ob-note-input" rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
      <div className="pq-sheet-actions ob-sheet-acts">
        {error && <p className="req-error" role="alert">{error}</p>}
        <button type="button" className={`pq-btn ${decision === 'approve' ? 'ob-approve' : 'pq-btn--primary'}`} onClick={go} disabled={sending}>
          {sending ? copy.busy : copy.confirm}
        </button>
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onClose} disabled={sending}>Go back</button>
      </div>
    </Sheet>
  );
}
