import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getPlateTimeline } from '../../lib/requestsApi.js';
import { fmtET } from '../../lib/holdTime.js';
import { EMPTY_COPY, timelineKindLabel } from '../../lib/lotStatus.js';
import { cameraOf, isHumanRef, visitHistory } from '../../lib/visitHistory.js';
import { Tag } from '../permits/parts.jsx';
import { PhotoFrame } from './Photo.jsx';

// ── One plate's history at one property (task F7, spec §4) ────
//
// Every pass, check, hold, request and tow for the plate, newest first, from
// `GET /apartment/passes/timeline`. Each line is the server's `detail` and the
// time in ET. No names, units, phones or documents: the payload has none.
//
// At a property with a camera the timeline also carries `entered` / `exited`
// session events (build plan B5), each with an optional `photo_url`; those
// render a thumbnail beside the line. The pass detail mounts this as "Visits"
// (`title`, `blue`).
//
// `onOpenPhoto(photos, url)` (office redesign, 2026-11-30): each photo is a
// button that opens the full-screen viewer over the timeline's photos.
// `onEvents(events)` hears the loaded events (the Vehicles panel builds the
// car's photo strip from them without asking for the timeline twice).

const photoList = (items, plate) => items
  .filter(e => e && e.photo_url)
  .map(e => ({ key: e.photo_url, url: e.photo_url, plate, camera: e.camera_name || cameraOf(e.detail ?? '') || 'Camera photo', at: e.at ?? null }));

export function PlateTimeline({ propertyId, plate, title = 'Timeline', blue = false, onOpenPhoto = null, onEvents = null }) {
  const [events, setEvents] = useState(null); // null = loading
  const [err, setErr] = useState(false);
  const token = useRef(0);
  const onEventsRef = useRef(onEvents);
  onEventsRef.current = onEvents;

  const load = useCallback(async () => {
    if (!propertyId || !plate) return;
    const mine = ++token.current;
    setEvents(null);
    setErr(false);
    try {
      const res = await getPlateTimeline(propertyId, plate);
      if (mine !== token.current) return;
      const list = Array.isArray(res?.events) ? res.events : [];
      setEvents(list);
      onEventsRef.current?.(list);
    } catch {
      if (mine === token.current) setErr(true);
    }
  }, [propertyId, plate]);

  useEffect(() => { load(); return () => { token.current += 1; }; }, [load]);

  const titleId = `ls-timeline-title-${blue ? 'visits' : 'plate'}`;
  // In a car's details ("Visits") the camera's in and out become one line per
  // visit; the Lookup timeline keeps one line per event. Neither ever prints a
  // session id (visitHistory.js).
  const lines = blue && events ? visitHistory(events) : null;
  const count = lines ? lines.length : events ? events.length : 0;
  const photos = onOpenPhoto ? photoList(lines || events || [], plate) : [];
  const open = (url) => (onOpenPhoto && url ? () => onOpenPhoto(photos, url) : null);
  return (
    <section className={`ls-timeline${blue ? ' ls-blue' : ''}`} aria-labelledby={titleId} data-testid="plate-timeline">
      <h3 id={titleId} className="ls-timeline-title">{title}{count > 0 ? ` · ${count}` : ''}</h3>
      {err ? (
        <div className="pq-empty pq-empty--error">
          <p>Couldn't load the timeline.</p>
          <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={load}>Retry</button>
        </div>
      ) : events === null ? (
        <p className="ls-note">Loading…</p>
      ) : events.length === 0 ? (
        <p className="ls-note">{EMPTY_COPY.timeline}</p>
      ) : lines ? (
        <ol className="ls-events">
          {lines.map(line => (
            <li key={line.key} className={`ls-event ls-event--${line.kind}`}>
              {line.photo_url
                ? <PhotoFrame url={line.photo_url} plate={plate} alt={`Camera photo, ${line.title}`} onOpen={open(line.photo_url)} openLabel={`Open the camera photo, ${line.title}, full screen`} />
                : line.kind === 'visit' ? <PhotoFrame url={null} plate={plate} alt="" /> : null}
              <span className="ls-event-body">
                <span className="ls-event-top">
                  <Tag tone={line.tone}>{line.label}</Tag>
                  {line.ref && <Tag>{line.ref}</Tag>}
                </span>
                <span className="ls-event-detail">{line.title}</span>
                {line.sub && <span className="ls-event-when">{line.sub}</span>}
                {line.kind === 'event' && <span className="ls-event-when">{fmtET(line.at)}</span>}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <ol className="ls-events">
          {events.map((e, i) => {
            const kind = timelineKindLabel(e.kind);
            const body = (
              <>
                <span className="ls-event-top">
                  <Tag tone={kind.tone}>{kind.label}</Tag>
                  {isHumanRef(e.ref) && <Tag>{e.ref}</Tag>}
                </span>
                <span className="ls-event-detail">{e.detail}</span>
                <span className="ls-event-when">{fmtET(e.at)}</span>
              </>
            );
            return (
              <li key={`${e.at}:${e.kind}:${i}`} className="ls-event">
                {e.photo_url ? (
                  <>
                    <PhotoFrame url={e.photo_url} plate={plate} alt={`Camera photo, ${kind.label.toLowerCase()}`} onOpen={open(e.photo_url)} openLabel={`Open the camera photo, ${kind.label.toLowerCase()}, full screen`} />
                    <span className="ls-event-body">{body}</span>
                  </>
                ) : body}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export default PlateTimeline;
