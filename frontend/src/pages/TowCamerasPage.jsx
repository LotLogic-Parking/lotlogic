import React from 'react';
import { portal } from '../lib/enforcement.js';
import { loadCameras } from '../lib/cameras.js';
import { lazyPage } from '../lib/lazyPage.js';

const LiveCameras = lazyPage(() => import('./LiveCameras.jsx'));

// A tow-only account's camera feeds (owner, 2026-12-24: Marcus "should only be able to see the tow requests and the
// camera feeds for the properties"). boot-portal GET /strip-malls gives a tow company the properties it tows for;
// the camera pass carries those properties (`props`) and is off until the camera runner enforces them.
// A LotLogic driver (`agent`): the same tab over his assigned lots, listing only those with cameras.
export default function TowCamerasPage({ agent = false }) {
  const [props, setProps] = React.useState(null);
  const [withCams, setWithCams] = React.useState(null); // Set of property ids with a camera, or null while unknown
  const [camErr, setCamErr] = React.useState('');
  const [err, setErr] = React.useState('');
  const [open, setOpen] = React.useState(null);
  React.useEffect(() => {
    let alive = true;
    portal('strip-malls')
      .then(async (r) => {
        if (!alive) return;
        setProps(r.properties || []);
        try {
          const { cameras } = await loadCameras();
          if (alive) setWithCams(new Set(cameras.map((c) => c.property_id).filter(Boolean)));
        } catch (e) { if (alive) setCamErr(e.message || "The cameras can't be reached right now."); }
      })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, []);
  return (
    <div className="ls-page" data-testid="tow-cameras-page" style={{ maxWidth: 720, margin: '0 auto', padding: 16 }}>
      <h2 className="ls-card-title" style={{ fontSize: 22 }}>Cameras</h2>
      <p className="ls-note">{agent ? 'Live camera feeds at your properties.' : 'Live camera feeds at the properties you tow for.'}</p>
      {err && <p className="enf-err" role="alert">{err}</p>}
      {props === null && !err && <p className="ls-note">Loading…</p>}
      {props && !props.length && <p className="ls-note">{agent ? 'No properties are assigned to you yet.' : 'No properties are assigned to your company yet.'}</p>}
      {camErr && <p className="ls-note" data-testid="tow-cameras-off">{camErr}</p>}
      <ul className="enf-prop-list" style={{ padding: 0 }}>
        {(props || []).filter((p) => !agent || !withCams || withCams.has(p.id)).map((p) => {
          const has = withCams?.has(p.id);
          return (
            <li key={p.id} className="enf-prop ls-card" data-testid="tow-cam-property" style={{ listStyle: 'none', padding: 16, marginBottom: 12 }}>
              <span className="enf-boot-name">{p.name}</span>
              {p.address && <span className="enf-muted">{p.address}</span>}
              {has ? (
                <button type="button" className="pq-btn" aria-expanded={open === p.id} onClick={() => setOpen((o) => (o === p.id ? null : p.id))}>
                  {open === p.id ? 'Close cameras' : 'Live cameras'}
                </button>
              ) : withCams ? <span className="enf-muted">No cameras connected yet.</span> : null}
              {open === p.id && (
                <div className="enf-cams">
                  <React.Suspense fallback={<p className="ls-note">Loading the cameras…</p>}>
                    <LiveCameras propertyId={p.id} />
                  </React.Suspense>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
