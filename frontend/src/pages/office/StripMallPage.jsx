import React, { useEffect, useState } from 'react';
import { lazyPage } from '../../lib/lazyPage.js';
import { getOfficePass, officeCameras } from '../../lib/cameras.js';
import { bootHeadline, bootPlate, bootsByDay, bootStatus, listBoots, onCars, recordingCameras, timeLabel } from '../../lib/stripMall.js';
import { CameraMotion } from '../CameraMotion.jsx';

// ── A strip mall's own page: Cameras | Boots ──────────────────
// What a strip mall's office sees in place of Today | On Property (lib/stripMall.js says
// why). Cameras: the live view of each of its cameras (LotLogic's own LiveCameras, on a
// pass that opens only this property's) and the recordings of the ones that record.
// Boots: every boot LotLogic placed on the lot, newest first, with the agent's two photos.
// No fee, no amount, no way a boot was released: office screens show no money.

const LiveCameras = lazyPage(() => import('../LiveCameras.jsx'));

const RECORDINGS_NOTE = 'A one-minute recording each time a recording camera sees movement, kept 30 days.';

function Boots({ boots, err, onRefresh }) {
  return (
    <section aria-labelledby="smp-boots-title" data-testid="smp-boots">
      <div className="ocs-motion-head">
        <h3 id="smp-boots-title" className="ocs-title">Boots on this property</h3>
        <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={onRefresh}>Refresh</button>
      </div>
      {err && <div className="pq-banner" role="status">{err}</div>}
      {boots === null && <p className="ocs-note">Loading…</p>}
      {boots && !err && (
        <p className="smp-headline" data-testid="smp-boots-headline">
          {boots.length ? bootHeadline(boots) : 'No boot has been placed on this property yet.'}
        </p>
      )}
      {bootsByDay(boots).map(d => (
        <div key={d.day} className="ocs-day">
          <div className="ocs-day-label">{d.day} · {d.boots.length}</div>
          <ul className="smp-boots">
            {d.boots.map(b => {
              const status = bootStatus(b);
              const plate = bootPlate(b);
              return (
                <li key={b.id} className="smp-boot" data-testid="smp-boot">
                  <div className="smp-boot-photos">
                    {b.photo_url && <a href={b.photo_url} target="_blank" rel="noopener noreferrer"><img src={b.photo_url} alt={`The boot on ${plate}`} loading="lazy" /></a>}
                    {b.plate_photo_url && <a href={b.plate_photo_url} target="_blank" rel="noopener noreferrer"><img src={b.plate_photo_url} alt={`The plate of ${plate}`} loading="lazy" /></a>}
                  </div>
                  <div className="smp-boot-body">
                    <div className="smp-boot-plate">{plate}</div>
                    {b.vehicle && <div className="smp-boot-line">{b.vehicle}</div>}
                    <div className="smp-boot-line">Booted {timeLabel(b.placed_at)}{b.boot_number ? ` · Boot No. ${b.boot_number}` : ''}</div>
                    <span className={`smp-chip smp-chip--${status.tone}`}>{status.label}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Cameras({ property }) {
  // null until asked; the recordings say which camera each came from once this is known.
  const [cams, setCams] = useState(null);
  useEffect(() => {
    let live = true;
    officeCameras(property.id).then(c => { if (live) setCams(c); });
    return () => { live = false; };
  }, [property.id]);

  return (
    <section aria-labelledby="smp-cams-title" data-testid="smp-cameras">
      <h3 id="smp-cams-title" className="ocs-title">Live view</h3>
      <React.Suspense fallback={<p className="ocs-note">Loading the cameras…</p>}>
        <LiveCameras propertyId={property.id} passFor={getOfficePass} />
      </React.Suspense>
      <CameraMotion propertyId={property.id} title="Recordings" note={RECORDINGS_NOTE} cameras={cams} />
    </section>
  );
}

export default function StripMallPage({ property, onBack = null }) {
  const [view, setView] = useState('cameras');
  // Read once here: the Boots switch counts the boots on cars before the tab is opened.
  const [boots, setBoots] = useState(null);
  const [err, setErr] = useState('');
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    setErr('');
    listBoots(property.id).then(
      (b) => { if (live) setBoots(b); },
      (x) => { if (live) { setBoots([]); setErr(x.message || "Couldn't load the boots."); } },
    );
    return () => { live = false; };
  }, [property.id, n]);
  const onNow = onCars(boots).length;

  return (
    <div className="smp" data-testid="strip-mall-page">
      {onBack && <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={onBack}>‹ Properties</button>}
      <header className="smp-head">
        <h2 className="smp-name">{property.name}</h2>
        {property.address && <p className="smp-address">{property.address}</p>}
      </header>
      <div className="pq-segments" role="group" aria-label="Sections">
        <button type="button" className="pq-segment" aria-pressed={view === 'cameras'} onClick={() => setView('cameras')}>Cameras</button>
        <button type="button" className="pq-segment" aria-pressed={view === 'boots'} onClick={() => setView('boots')}>
          Boots{onNow ? <span className="pq-segment-count"> · {onNow} on cars</span> : null}
        </button>
      </div>
      <div className="smp-body">
        {view === 'cameras' ? <Cameras property={property} /> : <Boots boots={boots} err={err} onRefresh={() => setN(k => k + 1)} />}
      </div>
    </div>
  );
}
