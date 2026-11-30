import React from 'react';
import { PhotoFrame } from '../lot/Photo.jsx';
import { carKind, carLine, carStatus, seenLabel } from '../../lib/officeCars.js';

// ── One car on the property, as a photo card (office redesign, 2026-11-30) ──
//
// Today's "On the property now" grid and the Vehicles groups. The photo is a
// button that opens the full-screen viewer; the status tag sits on it (the
// same words are in the card for a screen reader). On Vehicles the card's body
// is a second button that opens the car's details beside the list (`onSelect`).
// `list`: the compact row Vehicles shows in its List view. Pure half:
// lib/officeCars.js. Styles: .oc-* in dashboard.html.
// `statusText` / `lineText` (the property page for LotLogic and the tow
// company, lib/propertyPage.js): their own words in place of the office's
// ("Waiting for approval", not "Waiting for you"). The office passes neither.
// `audience` ('office' by default; 'lotlogic' on LotLogic's own Today /
// Vehicles): the words lib/officeCars.js has for who is reading.

export function CarCard({ row, now, bootRequest = null, onOpenPhoto, onSelect = null, selected = false, list = false, panelId, statusText = null, lineText = null, audience = 'office' }) {
  const kind = carKind(row, now);
  const status = statusText ? { ...carStatus(row, now, { audience }), text: statusText } : carStatus(row, now, { audience });
  const plate = String(row?.plate ?? '').trim() || '—';
  const seen = seenLabel(row?.entered_at, now);
  const line = lineText ?? carLine(row, now, { bootRequest, audience });
  const body = (
    <>
      <span className="oc-top">
        <span className="oc-plate">{plate}</span>
        {seen && <span className="oc-seen">{seen}</span>}
      </span>
      <span className="oc-line">{line}</span>
      <span className="pq-sr">{status.text}</span>
    </>
  );
  return (
    <li className={`oc-card is-${kind}${selected ? ' is-selected' : ''}${list ? ' is-list' : ''}`} data-testid="car-card" data-kind={kind}>
      <PhotoFrame
        url={row?.entry_photo_url || null}
        plate={plate}
        className="oc-photo"
        onOpen={onOpenPhoto ? () => onOpenPhoto(row) : null}
        openLabel={`Open the photo of ${plate} full screen`}
      >
        {!list && <span className={`oc-chip oc-chip--on is-${kind}`} aria-hidden="true">{status.text}</span>}
      </PhotoFrame>
      {onSelect ? (
        <button type="button" className="oc-body oc-body--btn" aria-expanded={selected} aria-controls={panelId} onClick={() => onSelect(row)}>
          {body}
          {list && <span className={`oc-chip is-${kind}`} aria-hidden="true">{status.text}</span>}
        </button>
      ) : (
        <div className="oc-body">{body}</div>
      )}
    </li>
  );
}

export default CarCard;
