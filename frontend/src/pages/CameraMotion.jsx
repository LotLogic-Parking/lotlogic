import React, { useEffect, useState } from 'react';
import { listMotion, motionByDay } from '../lib/cameras.js';

// ── A property's motion recordings ────────────────────────────
// Every dumpster camera records the minute after each motion alert (lotlogic-camera-runner
// motion.py; owner, 2026-12-18: "even if there is no management tab we need that info"),
// filed under its property by office-cameras. Shown in the office's camera sheet, on
// LotLogic's own property page under Live cameras, and on a strip mall's own page
// (office/StripMallPage.jsx), which passes its `title`, `note` and the property's `cameras`
// so a recording can say which camera it came from. Each event is a still to pick from and
// the clip to play; an event whose clip is still uploading opens its still. The list comes
// a page at a time (60 events): "Show earlier recordings" asks for the next.

const TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const NOTE = "A one-minute recording each time the camera sees movement, kept 30 days. Older footage is on the camera's SD card, in the O-KAM app.";

export function CameraMotion({ propertyId, title = 'Motion', note = NOTE, cameras = null }) {
  const [events, setEvents] = useState(null);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState('');
  const [n, setN] = useState(0);
  const [playing, setPlaying] = useState(null);

  useEffect(() => {
    let live = true;
    setErr('');
    listMotion(propertyId).then(
      (r) => { if (live) { setEvents(r.events); setMore(r.more); } },
      (x) => { if (live) { setEvents([]); setMore(false); setErr(x.message || "Couldn't load the motion recordings."); } },
    );
    return () => { live = false; };
  }, [propertyId, n]);

  const earlier = async () => {
    setLoadingMore(true);
    try {
      const r = await listMotion(propertyId, events.length);
      const seen = new Set(events.map(e => `${e.at}${e.camera_id}`));
      setEvents([...events, ...r.events.filter(e => !seen.has(`${e.at}${e.camera_id}`))]);
      setMore(r.more && r.events.length > 0);
    } catch (x) {
      setErr(x.message || "Couldn't load the earlier recordings.");
    } finally {
      setLoadingMore(false);
    }
  };

  const days = motionByDay(events);
  // Which camera a recording came from is worth saying only when more than one records here.
  const names = new Map((cameras || []).map(c => [c.id, c.name]));
  const several = new Set((events || []).map(e => e.camera_id)).size > 1;
  const from = (e) => (several && names.get(e.camera_id) ? ` · ${names.get(e.camera_id)}` : '');
  return (
    <section className="ocs-motion" aria-labelledby="ocs-motion-title" data-testid="camera-motion">
      <div className="ocs-motion-head">
        <h3 id="ocs-motion-title" className="ocs-title">{title}</h3>
        <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={() => setN(k => k + 1)}>Refresh</button>
      </div>
      <p className="ocs-note">{note}</p>
      {playing && (
        <div className="ocs-player">
          <video key={playing.clip_url} src={playing.clip_url} poster={playing.url} controls autoPlay muted playsInline data-testid="ocs-video" />
          <div className="ocs-player-bar">
            <span>Motion at {TIME.format(new Date(playing.at))}{from(playing)}</span>
            <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={() => setPlaying(null)}>Close</button>
          </div>
        </div>
      )}
      {err && <div className="pq-banner" role="status">{err}</div>}
      {events === null && <p className="ocs-note">Loading…</p>}
      {events && !err && events.length === 0 && <p className="ocs-note">No motion yet.</p>}
      {days.map(d => (
        <div key={d.day} className="ocs-day">
          <div className="ocs-day-label">{d.day} · {d.events.length}</div>
          <ul className="ocs-grid">
            {d.events.map(e => (
              <li key={`${e.at}${e.camera_id}`}>
                {e.clip_url ? (
                  <button type="button" className="ocs-shot" aria-pressed={playing?.clip_url === e.clip_url} onClick={() => setPlaying(e)}>
                    <img src={e.url} alt="" loading="lazy" />
                    <span><span aria-hidden="true">▶ </span>{TIME.format(new Date(e.at))}{from(e)}<span className="pq-sr"> · play the recording</span></span>
                  </button>
                ) : (
                  <a href={e.url} target="_blank" rel="noopener noreferrer" className="ocs-shot">
                    <img src={e.url} alt={`Motion at ${TIME.format(new Date(e.at))}${from(e)}`} loading="lazy" />
                    <span>{TIME.format(new Date(e.at))}{from(e)}</span>
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {more && events?.length > 0 && (
        <button type="button" className="pq-btn pq-btn--small ocs-more" onClick={earlier} disabled={loadingMore} data-testid="ocs-more">
          {loadingMore ? 'Loading…' : 'Show earlier recordings'}
        </button>
      )}
    </section>
  );
}
