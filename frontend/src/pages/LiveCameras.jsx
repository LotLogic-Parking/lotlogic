import React from 'react';
import {
  atProperty, centerOn, clampPan, clampZoom, dragPan, getPass, listCameras, loadCameras, MAX_ZOOM, moveCamera, passStale,
  stepZoom, STEPS, stopCamera, streamUrl, WATCH_MS, zoomLabel, zoomTransform,
} from '../lib/cameras.js';
import { lockScroll, unlockScroll } from '../ui/scrollLock.js';

// ── Live cameras at one property ─────────────────────────────
// Live view and pan/tilt of a property's PTZ cameras, for LotLogic's admins (the
// property page's More → Live cameras) and agents (their properties in the Enforcement
// tab). lib/cameras.js says how it reaches them. One camera plays at a time, and only
// while this is open and in front: every second of video is cellular data.
//
// Full screen and zoom (owner, 2026-12-15: "I want a full screen mode on these cams and the
// zoom function"). Full screen covers the window; where the browser allows it (not the
// iPhone, which only puts <video> in true full screen) it also hides the browser bars.
// Zoom is on the screen (lib/cameras.js: the cameras have no zoom lens): the + / -
// buttons, a pinch, a double tap on a spot, and a drag to look around while zoomed.

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const ARROWS = [
  { dir: 'up', label: 'Tilt up', glyph: '▲' },
  { dir: 'left', label: 'Pan left', glyph: '◀' },
  { dir: 'right', label: 'Pan right', glyph: '▶' },
  { dir: 'down', label: 'Tilt down', glyph: '▼' },
];

// `passFor` (a property office: lib/cameras.js getOfficePass) gets the pass from office-cameras
// instead of boot-portal, and the camera list with it; without it, LotLogic's team's shared list.
export default function LiveCameras({ propertyId, passFor = null }) {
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
  const [full, setFull] = React.useState(false);
  const [view, setView] = React.useState({ zoom: 1, pan: { x: 0, y: 0 } });
  const viewRef = React.useRef(view);
  const boxRef = React.useRef(null);
  const zoomRef = React.useRef(null);
  const gest = React.useRef({ pts: new Map(), pinch: null, drag: null, pinched: false, lastTap: 0 });

  // The pass: fetched on open, refreshed before it runs out. The stream keeps the
  // pass it opened with (the runner checks it only when the stream starts).
  const freshPass = React.useCallback(async () => {
    if (passRef.current && !passStale(passRef.current)) return passRef.current;
    const p = passFor ? await passFor(propertyId) : await getPass();
    passRef.current = p;
    setPass(p);
    return p;
  }, [passFor, propertyId]);

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { pass: p, cameras: all } = passFor
          ? await (async () => { const op = await passFor(propertyId); return { pass: op, cameras: await listCameras(op) }; })()
          : await loadCameras();
        if (!passStale(p)) { passRef.current = p; setPass(p); } else await freshPass();
        const cams = atProperty(all, propertyId);
        if (!alive) return;
        setCameras(cams);
        setSel(s => s || cams[0]?.id || null);
      } catch (x) {
        if (alive) { setErr(x.message || "Couldn't load the cameras."); setCameras([]); }
      }
    })();
    return () => { alive = false; };
  }, [freshPass, passFor, propertyId]);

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

  // ── Zoom ──
  const applyView = React.useCallback((zoom, pan) => {
    const z = clampZoom(zoom);
    const next = { zoom: z, pan: clampPan(pan, z) };
    viewRef.current = next;
    setView(next);
  }, []);
  const zoomBy = (dir) => { applyView(stepZoom(viewRef.current.zoom, dir), viewRef.current.pan); poke(); };

  // The picture's on-screen box (the zoomed layer at 1x), for drags and taps.
  const rect = () => zoomRef.current?.parentElement?.getBoundingClientRect() || null;
  const onPointerDown = (e) => {
    const g = gest.current;
    if (e.target.closest('button')) return;
    g.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.pts.size === 2) {
      const [a, b] = [...g.pts.values()];
      g.pinch = { d: dist(a, b) || 1, zoom: viewRef.current.zoom };
      g.pinched = true;
      g.drag = null;
    } else if (g.pts.size === 1) {
      g.drag = { x: e.clientX, y: e.clientY, pan: viewRef.current.pan, moved: false };
    }
    if (viewRef.current.zoom > 1 || g.pts.size === 2) e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e) => {
    const g = gest.current;
    if (!g.pts.has(e.pointerId)) return;
    g.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.pinch && g.pts.size >= 2) {
      const [a, b] = [...g.pts.values()];
      applyView(g.pinch.zoom * (dist(a, b) / g.pinch.d), viewRef.current.pan);
      return;
    }
    if (!g.drag) return;
    const dx = e.clientX - g.drag.x;
    const dy = e.clientY - g.drag.y;
    if (Math.hypot(dx, dy) > 6) g.drag.moved = true;
    const r = rect();
    if (viewRef.current.zoom > 1 && r) applyView(viewRef.current.zoom, dragPan(g.drag.pan, dx, dy, r.width, r.height, viewRef.current.zoom));
  };
  const onPointerEnd = (e) => {
    const g = gest.current;
    if (!g.pts.has(e.pointerId)) return;
    const drag = g.drag;
    g.pts.delete(e.pointerId);
    if (g.pts.size === 1 && g.pinch) {
      // One finger left after a pinch: it carries on as a drag from here.
      const [p] = [...g.pts.values()];
      g.pinch = null;
      g.drag = { x: p.x, y: p.y, pan: viewRef.current.pan, moved: true };
      return;
    }
    if (g.pts.size > 0) return;
    const tapped = e.type === 'pointerup' && drag && !drag.moved && !g.pinched;
    g.pinch = null; g.drag = null; g.pinched = false;
    poke();
    if (!tapped) return;
    const now = Date.now();
    if (now - g.lastTap > 320) { g.lastTap = now; return; }
    g.lastTap = 0;
    // Double tap: zoom in on that spot, or back out to the whole picture.
    if (viewRef.current.zoom > 1) { applyView(1, { x: 0, y: 0 }); return; }
    const r = rect();
    const fx = r ? (e.clientX - r.left) / r.width - 0.5 : 0;
    const fy = r ? (e.clientY - r.top) / r.height - 0.5 : 0;
    applyView(2, centerOn(fx, fy, 2));
  };
  // A mouse wheel or trackpad zooms only in full screen, where the page can't scroll anyway.
  const onWheel = (e) => {
    if (!full || !e.deltaY) return;
    applyView(viewRef.current.zoom * Math.exp(-e.deltaY * 0.002), viewRef.current.pan);
    poke();
  };

  // ── Full screen ──
  React.useEffect(() => {
    if (!full) return undefined;
    lockScroll();
    const el = boxRef.current;
    // Desktop and Android: the real thing. The iPhone has no full screen for a <div>; the
    // view still covers the whole window there.
    if (el?.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => {});
    const onKey = (e) => { if (e.key === 'Escape') setFull(false); };
    const onFs = () => { if (!document.fullscreenElement) setFull(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFs);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      unlockScroll();
    };
  }, [full]);

  const resume = async () => {
    try { await freshPass(); } catch (x) { setErr(x.message || "Couldn't reach the cameras."); return; }
    setState('connecting'); setStreamKey(k => k + 1); setWatching(true); poke();
  };

  const pick = (id) => {
    if (id === sel) return;
    setSel(id); setState('connecting'); setPtzMsg(''); setStreamKey(k => k + 1); setWatching(true); poke();
    applyView(1, { x: 0, y: 0 });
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
    <div className="cam" aria-label="Live cameras" data-testid="live-cameras">
      {err && <div className="pq-banner" role="status">{err}</div>}
      {cameras === null && !err && <p className="ls-note">Loading the cameras…</p>}
      {cameras && cameras.length === 0 && !err && <p className="ls-note">No cameras at this property yet.</p>}

      {cameras && cameras.length > 0 && (
        <>
          {cameras.length > 1 && (
            <div className="cam-pick enf-actions" role="tablist" aria-label="Camera">
              {cameras.map(c => (
                <button key={c.id} type="button" role="tab" aria-selected={c.id === sel}
                  className={`pq-btn${c.id === sel ? ' pq-btn--primary' : ''}`} onClick={() => pick(c.id)}
                  data-testid="camera-pick">{c.name}</button>
              ))}
            </div>
          )}

          {cam && (
            <div ref={boxRef} className={`ls-card cam-view${full ? ' is-full' : ''}`} data-testid="camera-view"
              role={full ? 'dialog' : undefined} aria-modal={full ? 'true' : undefined} aria-label={full ? `${cam.name} camera, full screen` : undefined}>
              <div className="cam-frame" onPointerDown={onPointerDown} onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onWheel={onWheel}
                style={{ touchAction: view.zoom > 1 || full ? 'none' : 'pan-y' }}>
                <div className="cam-pic">
                  <div ref={zoomRef} className="cam-zoom" style={{ transform: zoomTransform(view.zoom, view.pan) }} data-testid="camera-zoom-layer">
                    {src ? (
                      <img key={`${cam.id}-${streamKey}`} src={src} alt={`${cam.name} camera: live`} draggable={false}
                        onLoad={() => setState('live')} onError={() => setState('offline')} data-testid="camera-stream" />
                    ) : null}
                  </div>
                </div>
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
                <button type="button" className="cam-tool cam-full" onClick={() => { setFull(f => !f); poke(); }}
                  aria-label={full ? 'Exit full screen' : 'Full screen'} aria-pressed={full} data-testid="camera-full">
                  {full ? '✕' : '⛶'}<span>{full ? 'Exit' : 'Full screen'}</span>
                </button>
                <div className="cam-zoombar" role="group" aria-label="Zoom">
                  <button type="button" className="cam-tool" onClick={() => zoomBy(-1)} disabled={view.zoom <= 1}
                    aria-label="Zoom out" data-testid="camera-zoom-out">−</button>
                  <button type="button" className="cam-tool cam-zoomlevel" onClick={() => applyView(1, { x: 0, y: 0 })}
                    disabled={view.zoom <= 1} aria-label={`Zoom ${zoomLabel(view.zoom)}: show the whole picture`}
                    data-testid="camera-zoom-level">{zoomLabel(view.zoom)}</button>
                  <button type="button" className="cam-tool" onClick={() => zoomBy(1)} disabled={view.zoom >= MAX_ZOOM}
                    aria-label="Zoom in" data-testid="camera-zoom-in">+</button>
                </div>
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
                  <p className="enf-muted cam-hint">Each tap moves the camera one step. Wait for the picture to settle before the next tap. Pinch or double-tap the picture to zoom.</p>
                  {ptzMsg && <div className="pq-banner" role="status">{ptzMsg}</div>}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
