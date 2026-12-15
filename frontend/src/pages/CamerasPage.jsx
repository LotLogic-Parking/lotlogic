import React from 'react';
import {
  bySite, getPass, listCameras, moveCamera, passStale, STEPS, stopCamera, streamUrl, WATCH_MS,
} from '../lib/cameras.js';

// ── Cameras ──────────────────────────────────────────────────
// Live view and pan/tilt of the PTZ cameras, for LotLogic's admins and agents
// (lib/cameras.js says how it reaches them). One camera plays at a time, and only
// while the tab is open and in front: every second of video is cellular data.

const ARROWS = [
  { dir: 'up', label: 'Tilt up', glyph: '▲' },
  { dir: 'left', label: 'Pan left', glyph: '◀' },
  { dir: 'right', label: 'Pan right', glyph: '▶' },
  { dir: 'down', label: 'Tilt down', glyph: '▼' },
];

export default function CamerasPage() {
  const [pass, setPass] = React.useState(null);
  const [cameras, setCameras] = React.useState(null);
  const [err, setErr] = React.useState('');
  const [sel, setSel] = React.useState(null);
  const [watching, setWatching] = React.useState(true);
  const [state, setState] = React.useState('connecting'); // connecting | live | offline
  const [streamKey, setStreamKey] = React.useState(0);
  const [step, setStep] = React.useState('small');
  const [busy, setBusy] = React.useState(false);
  const [ptzMsg, setPtzMsg] = React.useState('');
  const passRef = React.useRef(null);
  const idleTimer = React.useRef(null);

  // The pass: fetched on open, refreshed before it runs out. The stream keeps the
  // pass it opened with (the runner checks it only when the stream starts).
  const freshPass = React.useCallback(async () => {
    if (passRef.current && !passStale(passRef.current)) return passRef.current;
    const p = await getPass();
    passRef.current = p;
    setPass(p);
    return p;
  }, []);

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const p = await freshPass();
        const cams = await listCameras(p);
        if (!alive) return;
        setCameras(cams);
        setSel(s => s || cams[0]?.id || null);
      } catch (x) {
        if (alive) { setErr(x.message || "Couldn't load the cameras."); setCameras([]); }
      }
    })();
    return () => { alive = false; };
  }, [freshPass]);

  // Stop after WATCH_MS without a tap, and whenever the tab goes to the background.
  const poke = React.useCallback(() => {
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setWatching(false), WATCH_MS);
  }, []);
  React.useEffect(() => {
    poke();
    const onVis = () => { if (document.hidden) setWatching(false); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearTimeout(idleTimer.current); document.removeEventListener('visibilitychange', onVis); };
  }, [poke]);

  const resume = async () => {
    try { await freshPass(); } catch (x) { setErr(x.message || "Couldn't reach the cameras."); return; }
    setState('connecting'); setStreamKey(k => k + 1); setWatching(true); poke();
  };

  const pick = (id) => {
    if (id === sel) return;
    setSel(id); setState('connecting'); setPtzMsg(''); setStreamKey(k => k + 1); setWatching(true); poke();
  };

  const go = async (dir) => {
    if (busy || !sel) return;
    setBusy(true); setPtzMsg(''); poke();
    try {
      await moveCamera(await freshPass(), sel, dir, step);
    } catch (x) {
      setPtzMsg(x.message || "The camera didn't move.");
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!sel) return;
    poke();
    try { await stopCamera(await freshPass(), sel); setPtzMsg(''); } catch (x) { setPtzMsg(x.message || "The camera didn't answer."); }
  };

  const cam = (cameras || []).find(c => c.id === sel) || null;
  const src = pass && cam && watching ? streamUrl(pass, cam.id, streamKey) : '';

  return (
    <section className="ls ls--blue enf cam" aria-label="Cameras" data-testid="cameras-page">
      <div className="ls-head">
        <h2 className="pq-title">Cameras</h2>
      </div>
      <p className="ls-source">Live view · pan and tilt</p>

      {err && <div className="pq-banner" role="status">{err}</div>}
      {cameras === null && !err && <p className="ls-note">Loading the cameras…</p>}
      {cameras && cameras.length === 0 && !err && <p className="ls-note">No cameras yet.</p>}

      {cameras && cameras.length > 0 && (
        <>
          <div className="cam-pick" role="tablist" aria-label="Camera">
            {bySite(cameras).map(g => (
              <div key={g.site} className="cam-site">
                <span className="cam-site-name">{g.site}</span>
                <div className="enf-actions">
                  {g.cameras.map(c => (
                    <button key={c.id} type="button" role="tab" aria-selected={c.id === sel}
                      className={`pq-btn${c.id === sel ? ' pq-btn--primary' : ''}`} onClick={() => pick(c.id)}
                      data-testid="camera-pick">{c.name}</button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {cam && (
            <div className="ls-card cam-view">
              <div className="cam-frame">
                {src ? (
                  <img key={`${cam.id}-${streamKey}`} src={src} alt={`${cam.site}, ${cam.name}: live`}
                    onLoad={() => setState('live')} onError={() => setState('offline')} data-testid="camera-stream" />
                ) : null}
                {watching && state === 'connecting' && <div className="cam-over">Connecting to the camera…</div>}
                {watching && state === 'offline' && (
                  <div className="cam-over">
                    <b>The camera isn't answering.</b>
                    <button type="button" className="pq-btn" onClick={resume}>Try again</button>
                  </div>
                )}
                {!watching && (
                  <div className="cam-over">
                    <b>Paused to save data.</b>
                    <button type="button" className="pq-btn pq-btn--primary" onClick={resume} data-testid="camera-resume">Keep watching</button>
                  </div>
                )}
                {watching && state === 'live' && <span className="cam-live" aria-label="Live">LIVE</span>}
              </div>

              {cam.ptz && (
                <div className="cam-ptz">
                  <div className="cam-pad" aria-label="Pan and tilt">
                    {ARROWS.map(a => (
                      <button key={a.dir} type="button" className={`cam-arrow cam-arrow--${a.dir}`} aria-label={a.label}
                        disabled={busy || !watching} onClick={() => go(a.dir)} data-testid={`ptz-${a.dir}`}>{a.glyph}</button>
                    ))}
                    <button type="button" className="cam-arrow cam-arrow--stop" aria-label="Stop" onClick={stop}>■</button>
                  </div>
                  <div className="cam-steps" role="radiogroup" aria-label="Step size">
                    {Object.entries(STEPS).map(([k, s]) => (
                      <label key={k} className={`cam-step${step === k ? ' is-on' : ''}`}>
                        <input type="radio" name="cam-step" value={k} checked={step === k} onChange={() => setStep(k)} />
                        {s.label}
                      </label>
                    ))}
                  </div>
                  <p className="enf-muted cam-hint">Each tap moves the camera one step. Wait for the picture to settle before the next tap.</p>
                  {ptzMsg && <div className="pq-banner" role="status">{ptzMsg}</div>}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
