import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { decideBootRequest, getPlateTimeline } from '../../../lib/requestsApi.js';
import { decisionError, reasonLabel } from '../../../lib/bootRequests.js';
import { detailSections, findPermitsRow, liveDocumentCards, towRow } from '../../../lib/presence.js';
import { createDocCache } from '../../../lib/permitsQueue.js';
import { describeCar } from '../../../lib/carIdentity.js';
import { displayPartnerName } from '../../../lib/towPartner.js';
import { periodLabel } from '../../../lib/dayParts.js';
import {
  actionCopy, actionsFor, bootAnswerOutcome, bootDeadlineLine, bootSentLine, earlierLabel, earlierVisits, firstTimeText,
  noActionsText, pendingBootFor, sentence, storyRows,
} from '../../../lib/carStory.js';
import { usePhotoViewer } from '../../../ui/PhotoViewer.jsx';
import { PhotoFrame } from '../../lot/Photo.jsx';
import { DetailGroup } from '../../lot/LiveTab.jsx';
import { DocCacheContext, fetchDocBlob } from '../../permits/docs.js';
import { DocViewerModal } from '../../permits/DocViewerModal.jsx';
import { EvidenceCard } from '../../permits/Evidence.jsx';
import { UnitHistory } from '../../permits/UnitHistory.jsx';
import { ExtendPassSheet, VoidSheet } from '../../permits/sheets.jsx';
import { AddVehicleSheet, EditPassSheet, GivePassSheet, RestorePassSheet } from '../passes/PassSheets.jsx';
import { canRestore } from '../../../lib/officePasses.js';
import { CarGlyph, CheckIcon, Chevron, PeriodIcon } from './Glyphs.jsx';

// ── The picked car (spec 2026-12-02 §4): the same panel on both tabs ──
//
// The mockup R5's panel with real data: Previous / Next over the tab's order,
// the big entry photo (opens the full-screen viewer; never a camera name),
// the plate, who it is with its glyph, what the car is, one sentence on where
// it stands, the boot request when one waits (Enforce / Do not enforce, each
// asked once: the server makes an answer final, so there is no Undo), "What
// happened" (lib/carStory.js), and "What you can do": only the actions the
// product has today. Hold / Ask for a photo / Request a tow open the Requests
// composer with the plate filled in (the composer's tap is the signature; a
// tow keeps its legal statement there). Extend / End / Remove open the
// registrations' own sheets. See registration opens the documents and the
// unit's history here. No money anywhere.
//
// The office's full control over a pass (owner, 2026-12-03): Give a parking
// pass on a car without one (pre-filled with its plate, or with the ended pass
// of a car that is back), Edit, Add another vehicle (a Resident's unit) and
// Restore a removed or ended pass, through ../passes/PassSheets.jsx.

// The photo viewer's chip colour for each kind (ui/PhotoViewer `oc-chip is-*`).
const CHIP_TONE = { res: 'muted', pass: 'wait', nopass: 'none' };

function useLayer(ref) {
  const [layer, setLayer] = useState(null);
  useEffect(() => { setLayer(ref.current?.closest('.app') || document.body); }, [ref]);
  return layer;
}

function StoryRow({ row, earlier = false }) {
  return (
    <div className={`od-story-row${earlier ? ' is-earlier' : ''}${row.kind === 'later' ? ' is-later' : ''}`}>
      <span className="od-story-when">
        {row.kind === 'now'
          ? <span className="od-now-chip"><span className="od-now-dot" aria-hidden="true" />Now</span>
          : <span className={`od-period-chip${row.night ? ' is-night' : ''}`}><PeriodIcon icon={row.icon} />{row.period}</span>}
        <span className="od-story-time">{row.time}</span>
      </span>
      <span className="od-story-what">
        <span className="od-story-title">
          {row.glyph && <span className={`od-glyph is-${row.glyph}`}><CarGlyph glyph={row.glyph} /></span>}
          <span>{row.title}</span>
        </span>
        {row.detail && <span className="od-story-detail">{row.detail}</span>}
      </span>
    </div>
  );
}

function BootBlock({ req, car, now, audience, onAnswered }) {
  const [ask, setAsk] = useState(null); // 'approve' | 'deny'
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const lotlogic = audience === 'lotlogic';
  const past = Date.parse(req.expires_at ?? '') <= now;
  const plate = car.plate || 'this car';

  async function send() {
    if (sending) return;
    setSending(true);
    setError('');
    try {
      const trimmed = note.trim();
      const out = await decideBootRequest(req.id, trimmed ? { decision: ask, note: trimmed } : { decision: ask });
      const text = bootAnswerOutcome(ask, out?.request, { audience });
      setResult(text);
      setAsk(null);
      onAnswered(text);
    } catch (err) {
      const { gone, text } = decisionError(err);
      setError(text);
      if (gone) { setAsk(null); onAnswered(text); }
    } finally {
      setSending(false);
    }
  }

  const note0 = String(req.notes ?? '').trim();
  return (
    <section className="od-boot" aria-label="Boot request">
      <div className="od-boot-head">
        <span className="od-pill is-boot">Boot request</span>
        <span className="od-boot-sent">{bootSentLine(req, now)}</span>
      </div>
      <p className="od-boot-quote">“{reasonLabel(req)}{note0 ? ` · ${note0}` : ''}”</p>
      {result ? (
        <p className="od-boot-result" role="status">{result}</p>
      ) : past ? (
        <p className="od-boot-deadline">Expired · the car will not be booted.</p>
      ) : !req.can_decide ? (
        <>
          <p className="od-boot-deadline">{bootDeadlineLine(req, now, { audience })}</p>
          <p className="od-muted">{lotlogic ? 'Waiting on the office to answer.' : 'An admin or manager of the property answers this.'}</p>
        </>
      ) : ask ? (
        <div className="od-confirm">
          <span className="od-confirm-words">
            <span className="od-confirm-title">{ask === 'approve' ? `Enforce on ${plate}?` : `Do not enforce on ${plate}?`}</span>
            <span>{ask === 'approve' ? 'LotLogic boots this car.' : 'The car is left alone.'} Your answer is final.</span>
          </span>
          {noteOpen ? (
            <label className="od-note">
              <span>Note for LotLogic (optional)</span>
              <textarea rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} />
            </label>
          ) : (
            <button type="button" className="od-link" onClick={() => setNoteOpen(true)}>Add a note</button>
          )}
          {error && <p className="req-error" role="alert">{error}</p>}
          <div className="od-confirm-btns">
            <button type="button" className="od-btn" onClick={() => { setAsk(null); setError(''); }} disabled={sending}>Cancel</button>
            <button type="button" className="od-btn is-strong" onClick={send} disabled={sending}>
              {sending ? 'Sending…' : ask === 'approve' ? 'Enforce' : 'Do not enforce'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="od-boot-btns">
            <button type="button" className="od-boot-btn" onClick={() => setAsk('approve')}>
              <span className="od-boot-btn-l">Enforce</span><span className="od-boot-btn-s">LotLogic boots this car.</span>
            </button>
            <button type="button" className="od-boot-btn" onClick={() => setAsk('deny')}>
              <span className="od-boot-btn-l">Do not enforce</span><span className="od-boot-btn-s">The car is left alone.</span>
            </button>
          </div>
          <p className="od-boot-deadline">{bootDeadlineLine(req, now, { audience })}</p>
          {error && <p className="req-error" role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}

function Registration({ car, permitsRow, propertyId, propertyAddress, onZoom, onOpenPass, onHide }) {
  const groups = useMemo(() => detailSections(car.row, { permitsRow, list: 'on_property' })
    .filter(g => g.key === 'contact' || g.key === 'vehicle' || g.key === 'pass'), [car.row, permitsRow]);
  const cards = permitsRow ? liveDocumentCards(permitsRow, { propertyAddress }) : [];
  const unit = String(car.row?.pass?.unit ?? permitsRow?.unit_number ?? permitsRow?.host_unit ?? '').trim();
  return (
    <div className="od-reg ls-panel">
      <div className="ls-panel-grid">{groups.map(g => <DetailGroup key={g.key} group={g} />)}</div>
      {permitsRow && cards.length > 0 && (
        <section className="ls-panel-group" aria-label="Documents">
          <h4 className="ls-panel-label">Documents</h4>
          <div className="pq-evidence ls-panel-evidence">
            {cards.map(card => <EvidenceCard key={`${permitsRow.key}:${card.which}`} row={permitsRow} card={card} onZoom={onZoom} />)}
          </div>
        </section>
      )}
      {unit && <UnitHistory key={`${propertyId}:${unit}`} propertyId={propertyId} unit={unit} excludeId={car.row?.pass?.id ?? null} />}
      <div className="od-reg-foot">
        {onOpenPass && <button type="button" className="od-link" onClick={() => onOpenPass(car.plate)}>Open in Registrations</button>}
        <button type="button" className="od-link" onClick={onHide}>Hide</button>
      </div>
    </div>
  );
}

/**
 * @param {object} p
 * @param {object} p.car  carIdentity.toCar
 * @param {object[]} p.flat  the tab's order, for Previous / Next
 * @param {string} p.counter  "Evening · car 3 of 7" / "Visitor 2 of 5 · longest here first"
 */
export function CarPanel({
  car, flat = [], counter = '', onPick, now, day, property, audience = 'office',
  canRequest = false, canManage = false, onHold, onAskPhoto, onRequestTow, onOpenPass, onClose = null, headingId,
}) {
  const propertyId = property?.id;
  const rootRef = useRef(null);
  const layer = useLayer(rootRef);
  const [openViewer, viewer] = usePhotoViewer();
  const [events, setEvents] = useState(null);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const [regOpen, setRegOpen] = useState(false);
  const [sheet, setSheet] = useState(null); // 'extend' | 'void' | 'give' | 'edit' | 'vehicle' | 'restore'
  const [done, setDone] = useState('');
  const [docView, setDocView] = useState(null);
  const docCache = useMemo(() => createDocCache(fetchDocBlob), [propertyId]);
  const [reload, setReload] = useState(0);
  // The last Enforce / Do not enforce outcome (or why it could not be sent),
  // kept here: once the boots are read again the request no longer waits and
  // its block goes, but the office still needs to see what happened.
  const [bootResult, setBootResult] = useState(null); // {key, text}

  useEffect(() => { setEarlierOpen(false); setRegOpen(false); setSheet(null); setDone(''); setBootResult(null); }, [car.key]);
  useEffect(() => {
    if (!propertyId || !car.plate) { setEvents([]); return undefined; }
    let live = true;
    setEvents(null);
    getPlateTimeline(propertyId, car.plate)
      .then(out => { if (live) setEvents(Array.isArray(out?.events) ? out.events : []); })
      .catch(() => { if (live) setEvents([]); });
    return () => { live = false; };
  }, [propertyId, car.plate, reload]);

  const boots = day?.boots || [];
  const requests = day?.requests || [];
  const permitsRow = useMemo(() => findPermitsRow(day?.permits, car.row?.pass), [day?.permits, car.row]);
  const story = useMemo(() => storyRows(car, { events: events || [], boots, now, audience }), [car, events, boots, now, audience]);
  const earlier = useMemo(() => earlierVisits(car, events || [], now), [car, events, now]);
  const waiting = pendingBootFor(car, boots, now);
  const ids = actionsFor(car, { canRequest, canManage, hasPermitsRow: !!permitsRow, canOpenPass: !!onOpenPass, canRestore: !!permitsRow && canRestore(permitsRow, now) });
  // The name the header shows ("N Style Towing", not "… LLC").
  const towName = displayPartnerName(property?.partner_name || property?.tow_company_name) || '';
  const desc = describeCar(car.row, permitsRow);
  const idx = flat.findIndex(c => c.key === car.key);
  const prev = idx > 0 ? flat[idx - 1] : null;
  const next = idx >= 0 && idx < flat.length - 1 ? flat[idx + 1] : null;

  // The photos: the entry photo, then every other photo the timeline carries.
  const photos = useMemo(() => {
    // The entry photo's chip says Resident / Visitor, as the rest of this screen does.
    const url = car.row?.entry_photo_url || null;
    const entry = url ? { key: url, url, plate: car.plate, at: car.row?.entered_at ?? null, status: { text: car.who, key: CHIP_TONE[car.kind] || 'muted' } } : null;
    const seen = (events || []).filter(e => e?.photo_url).map(e => ({ key: e.photo_url, url: e.photo_url, plate: car.plate, at: e.at ?? null }));
    const all = entry ? [entry, ...seen] : seen;
    const urls = new Set();
    return all.filter(p => (urls.has(p.url) ? false : (urls.add(p.url), true)));
  }, [car, events]);

  const refreshAll = useCallback(() => { day?.refresh?.(); setReload(n => n + 1); }, [day]);
  const run = (id) => {
    if (id === 'hold') onHold?.(car.plate);
    else if (id === 'photo') onAskPhoto?.(car.plate);
    else if (id === 'tow') onRequestTow?.(towRow(car.row));
    else if (id === 'open') onOpenPass?.(car.plate);
    else if (id === 'reg') setRegOpen(v => !v);
    else if (id === 'extend') setSheet('extend');
    else if (id === 'end' || id === 'remove') setSheet('void');
    else if (['give', 'edit', 'vehicle', 'restore'].includes(id)) setSheet(id);
  };
  // A pass sheet finished: say so here and read the day again.
  const passDone = (text) => { setSheet(null); setDone(text); refreshAll(); };
  const passStale = (text) => { setSheet(null); setDone(text); refreshAll(); };
  const unit = String(car.row?.pass?.unit ?? '').trim();

  const overlay = (node) => (layer ? createPortal(node, layer) : null);
  return (
    <DocCacheContext.Provider value={docCache}>
      <section ref={rootRef} className="od-panel" aria-labelledby={headingId} data-testid="car-panel">
        {viewer}
        <div className="od-panel-top">
          <span className="od-panel-counter">{counter}</span>
          <div className="od-panel-nav">
            {onClose && <button type="button" className="od-btn" onClick={onClose}>Close</button>}
            <button type="button" className="od-btn od-btn--nav" onClick={() => prev && onPick(prev)} disabled={!prev}><Chevron dir="left" />Previous</button>
            <button type="button" className="od-btn od-btn--nav" onClick={() => next && onPick(next)} disabled={!next}>Next<Chevron dir="right" /></button>
          </div>
        </div>
        <div className="od-panel-body">
          <div className="od-panel-photo">
            <PhotoFrame
              url={photos[0]?.url || null}
              plate={car.plate}
              className="od-photo"
              onOpen={photos.length ? () => openViewer(photos, 0) : null}
              openLabel={`Open the photos of ${car.plate} full screen`}
            >
              <span className="od-photo-label" aria-hidden="true">Coming in · {periodLabel(car.enteredAt, now)}</span>
              {photos.length > 1 && <span className="od-photo-more" aria-hidden="true">1 of {photos.length} photos</span>}
            </PhotoFrame>
          </div>
          <div className="od-panel-main">
            <div className="od-panel-id">
              <h3 id={headingId} className="od-panel-plate" tabIndex={-1}>{car.plate || '—'}</h3>
              <span className={`od-who is-${car.kind}${car.kind === 'nopass' ? ' is-pill' : ''}`}>
                <span className={`od-glyph is-${car.glyph}`}><CarGlyph glyph={car.glyph} size={18} /></span>
                <span>{car.who}</span>
              </span>
              {desc && <p className="od-panel-desc">{desc}</p>}
              <p className="od-panel-sentence">{sentence(car, { boots, requests, now, audience })}</p>
            </div>

            {waiting && <BootBlock key={waiting.id} req={waiting} car={car} now={now} audience={audience}
              onAnswered={(text) => { if (text) setBootResult({ key: car.key, text }); refreshAll(); }} />}
            {!waiting && bootResult?.key === car.key && (
              <section className="od-boot" aria-label="Boot request">
                <div className="od-boot-head"><span className="od-pill is-boot">Boot request</span></div>
                <p className="od-boot-result" role="status">{bootResult.text}</p>
              </section>
            )}

            <section className="od-story" aria-label="What happened">
              <h4 className="od-h4">What happened</h4>
              {events === null && <p className="od-muted od-story-note">Loading…</p>}
              {story.map(r => <StoryRow key={r.key} row={r} />)}
              {events !== null && earlier.visits.length === 0 && earlier.firstTime && (
                <p className="od-story-note">{firstTimeText(car)}</p>
              )}
              {earlier.visits.length > 0 && (
                <>
                  <div className="od-story-toggle">
                    <button type="button" className="od-link" aria-expanded={earlierOpen} onClick={() => setEarlierOpen(v => !v)}>
                      {earlierLabel(earlier.visits.length, earlierOpen)}<Chevron dir={earlierOpen ? 'up' : 'down'} />
                    </button>
                  </div>
                  {earlierOpen && earlier.visits.map(v => <StoryRow key={v.key} row={v} earlier />)}
                </>
              )}
            </section>

            <section className="od-acts" aria-label="What you can do">
              <h4 className="od-h4">What you can do</h4>
              {done && (
                <div className="od-act-done" role="status"><span className="od-done-icon"><CheckIcon /></span><span>{done}</span></div>
              )}
              {ids.map(id => {
                const c = actionCopy(id, { towName });
                return (
                  <div key={id} className={`od-act${id === 'tow' ? ' is-gap' : ''}`}>
                    <button type="button" className="od-act-btn" aria-expanded={id === 'reg' ? regOpen : undefined} onClick={() => run(id)}>
                      <span className="od-act-words">
                        <span className="od-act-label">{id === 'reg' && regOpen ? 'Hide registration' : c.label}</span>
                        <span className="od-act-line">{c.line}</span>
                      </span>
                      <Chevron dir={id === 'reg' ? (regOpen ? 'up' : 'down') : 'right'} />
                    </button>
                    {id === 'reg' && regOpen && (
                      <Registration car={car} permitsRow={permitsRow} propertyId={propertyId} propertyAddress={property?.address || ''}
                        onZoom={setDocView} onOpenPass={onOpenPass} onHide={() => setRegOpen(false)} />
                    )}
                  </div>
                );
              })}
              {ids.length === 0 && <p className="od-act-none">{car.here && !canRequest && !canManage ? 'Only an admin or manager of the property can act on a car.' : noActionsText(car)}</p>}
            </section>
          </div>
        </div>

        {sheet === 'extend' && permitsRow && overlay(
          <ExtendPassSheet row={permitsRow} onClose={() => setSheet(null)}
            onDone={(out) => { setSheet(null); setDone(`Parking pass extended${out?.valid_until || out?.pass?.valid_until ? ` until ${periodLabel(out?.valid_until || out?.pass?.valid_until, now)}` : ''}.`); refreshAll(); }}
            onStale={(text) => { setSheet(null); setDone(text); refreshAll(); }} />,
        )}
        {sheet === 'void' && permitsRow && overlay(
          <VoidSheet row={permitsRow} propertyName={property?.name || ''} restorable={canManage} onClose={() => setSheet(null)}
            onDone={() => { setSheet(null); setDone(car.resident ? `Removed from ${unit ? `Unit ${unit}` : 'its unit'}.` : 'Parking pass ended. The car must leave or register again.'); refreshAll(); }}
            onStale={(text) => { setSheet(null); setDone(text); refreshAll(); }} />,
        )}
        {sheet === 'give' && overlay(
          <GivePassSheet propertyId={propertyId} propertyName={property?.name || ''}
            seed={permitsRow ? { ...permitsRow, plate_text: car.plate } : { plate: car.plate }}
            kind={permitsRow?.kind || 'guest'}
            onClose={() => setSheet(null)} onDone={passDone} />,
        )}
        {sheet === 'edit' && permitsRow && overlay(
          <EditPassSheet row={permitsRow} onClose={() => setSheet(null)} onDone={passDone} onStale={passStale} />,
        )}
        {sheet === 'vehicle' && permitsRow && overlay(
          <AddVehicleSheet row={permitsRow} propertyId={propertyId} onClose={() => setSheet(null)} onDone={passDone} onStale={passStale} />,
        )}
        {sheet === 'restore' && permitsRow && overlay(
          <RestorePassSheet row={permitsRow} onClose={() => setSheet(null)} onDone={passDone} onStale={passStale} />,
        )}
        {docView && overlay(<DocViewerModal blob={docView.blob} label={docView.label} filename={docView.filename} onClose={() => setDocView(null)} />)}
      </section>
    </DocCacheContext.Provider>
  );
}

export default CarPanel;
