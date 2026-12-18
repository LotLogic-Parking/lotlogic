import React, { useEffect, useState } from 'react';
import { Sheet } from '../../ui/Sheet.jsx';
import { lazyPage } from '../../lib/lazyPage.js';
import { getOfficePass, listMotion, motionByDay } from '../../lib/cameras.js';

// ── A property office's PTZ camera: live view, pan/tilt, and its motion pictures ──
// Today's camera button (e.g. "Dumpster" at Norman Lofts) opens this. The live view is
// LotLogic's own (LiveCameras), on a pass that opens only this property's cameras.
// Below it, the stills the camera runner kept when the camera flagged motion (lib/cameras.js).

const LiveCameras = lazyPage(() => import('../LiveCameras.jsx'));
const TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });

export function OfficeCameraSheet({ property, title, onClose }) {
  const propertyId = property?.id;
  const [events, setEvents] = useState(null);
  const [err, setErr] = useState('');
  const [n, setN] = useState(0);

  useEffect(() => {
    let live = true;
    setErr('');
    listMotion(propertyId).then(
      (e) => { if (live) setEvents(e); },
      (x) => { if (live) { setEvents([]); setErr(x.message || "Couldn't load the motion pictures."); } },
    );
    return () => { live = false; };
  }, [propertyId, n]);

  const days = motionByDay(events);
  return (
    <Sheet title={title} onClose={onClose} testId="office-camera-sheet">
      <React.Suspense fallback={<p className="ocs-note">Loading the camera…</p>}>
        <LiveCameras propertyId={propertyId} passFor={getOfficePass} />
      </React.Suspense>

      <section className="ocs-motion" aria-labelledby="ocs-motion-title">
        <div className="ocs-motion-head">
          <h3 id="ocs-motion-title" className="ocs-title">Motion</h3>
          <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={() => setN(k => k + 1)}>Refresh</button>
        </div>
        <p className="ocs-note">A picture each time the camera sees movement, kept 30 days. Older footage is on the camera's SD card, in the O-KAM app.</p>
        {err && <div className="pq-banner" role="status">{err}</div>}
        {events === null && <p className="ocs-note">Loading…</p>}
        {events && !err && events.length === 0 && <p className="ocs-note">No motion yet.</p>}
        {days.map(d => (
          <div key={d.day} className="ocs-day">
            <div className="ocs-day-label">{d.day} · {d.events.length}</div>
            <ul className="ocs-grid">
              {d.events.map(e => (
                <li key={`${e.at}${e.camera_id}`}>
                  <a href={e.url} target="_blank" rel="noopener noreferrer" className="ocs-shot">
                    <img src={e.url} alt={`Motion at ${TIME.format(new Date(e.at))}`} loading="lazy" />
                    <span>{TIME.format(new Date(e.at))}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </Sheet>
  );
}
