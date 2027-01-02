import React from 'react';
import { portal } from '../../lib/enforcement.js';
import { boxStyle, cameraErrorText, canScanLive, FRAME_GAP_MS, FRAME_QUALITY, frameSize, newScan, scanStatus, scanStep } from '../../lib/plateScan.js';

// ── The live scanner: the phone's camera in the page, reading plates ──
//
// The camera's picture fills the viewfinder. A frame at a time is sent to
// boot-portal `scan-plate` until a plate is read (lib/plateScan.js: a sure
// read locks at once, a weak one needs the next frame to agree). On lock the
// picture freezes with the plate boxed and `onRead({read, blob})` is called
// with the frame that read it; the parent checks the plate and keeps the frame
// as the plate photo. `live` false stops the camera's frames without
// releasing it; unmounting releases it. When the camera cannot start,
// `onUnavailable(text)` says why and the parent falls back to a photo.

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

export default function LiveScanner({ live, lockedPlate = '', onRead, onUnavailable }) {
  const videoRef = React.useRef(null);
  const canvasRef = React.useRef(null);
  const streamRef = React.useRef(null);
  const scanRef = React.useRef(newScan());
  const cb = React.useRef({ onRead, onUnavailable });
  cb.current = { onRead, onUnavailable };
  const [state, setState] = React.useState('starting'); // starting | scanning | paused | locked
  const [weak, setWeak] = React.useState('');
  const [box, setBox] = React.useState(null);
  const [aspect, setAspect] = React.useState(4 / 3);
  const [camera, setCamera] = React.useState(0); // bumped to open the camera again

  // The camera: on for as long as the scanner is on the page.
  React.useEffect(() => {
    let gone = false;
    if (!canScanLive()) { cb.current.onUnavailable(cameraErrorText(null)); return undefined; }
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } })
      .then(async (stream) => {
        if (gone) { stream.getTracks().forEach(t => t.stop()); return; }
        streamRef.current = stream;
        // A phone takes the camera away from a home-screen app that was put in the background: open it again.
        const reopen = () => { if (!gone && !document.hidden) setCamera(n => n + 1); };
        stream.getVideoTracks().forEach(t => t.addEventListener('ended', reopen));
        const v = videoRef.current;
        v.srcObject = stream;
        try { await v.play(); } catch { /* autoplay refused: the frame loop waits for the picture */ }
        if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
        setState(s => (s === 'starting' ? 'scanning' : s));
      })
      .catch((x) => { if (!gone) cb.current.onUnavailable(cameraErrorText(x)); });
    const back = () => {
      if (!document.hidden && streamRef.current?.getVideoTracks().some(t => t.readyState === 'ended')) setCamera(n => n + 1);
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      gone = true; document.removeEventListener('visibilitychange', back);
      streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = null;
    };
  }, [camera]);

  // Back to scanning when the parent asks for the next car.
  React.useEffect(() => {
    if (!live || state !== 'locked') return;
    scanRef.current = newScan(); setBox(null); setWeak('');
    videoRef.current?.play().catch(() => {});
    setState('scanning');
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps

  // The frame loop: one frame in flight at a time, while scanning and in view.
  React.useEffect(() => {
    if (!live || state !== 'scanning') return undefined;
    let stop = false;
    let timer = null;
    const tick = async () => {
      const v = videoRef.current;
      const size = v && !document.hidden ? frameSize(v.videoWidth, v.videoHeight) : null;
      if (!size) { timer = setTimeout(tick, 300); return; }
      const started = Date.now();
      const c = canvasRef.current;
      c.width = size.width; c.height = size.height;
      c.getContext('2d').drawImage(v, 0, 0, size.width, size.height);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', FRAME_QUALITY));
      let answer = null;
      try { answer = blob ? await portal('scan-plate', { method: 'POST', body: { image: await blobToBase64(blob) } }) : null; } catch { /* a dropped frame */ }
      if (stop) return;
      const next = scanStep(scanRef.current, answer);
      scanRef.current = next;
      if (next.locked) {
        v.pause();
        setAspect(size.width / size.height);
        setBox(boxStyle(next.locked.box, size));
        setState('locked');
        try { navigator.vibrate?.(60); } catch { /* no vibration */ }
        cb.current.onRead({ read: next.locked.read, blob });
        return;
      }
      setWeak(next.weak);
      if (next.paused) { setState('paused'); return; }
      timer = setTimeout(tick, Math.max(0, FRAME_GAP_MS - (Date.now() - started)));
    };
    timer = setTimeout(tick, 250);
    return () => { stop = true; clearTimeout(timer); };
  }, [live, state]);

  const resume = () => { scanRef.current = newScan(); setState('scanning'); };

  return (
    <div data-testid="live-scanner" data-state={state}>
      <div style={{ position: 'relative', width: '100%', aspectRatio: String(aspect), maxHeight: '60vh', margin: '0 auto', background: '#0E0F11', borderRadius: 12, overflow: 'hidden' }}>
        <video ref={videoRef} muted playsInline autoPlay aria-label="Camera" style={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }} />
        {state === 'scanning' && (
          <div aria-hidden="true" style={{ position: 'absolute', left: '14%', right: '14%', top: '34%', bottom: '34%', border: '2px dashed rgba(255,255,255,.75)', borderRadius: 10 }} />
        )}
        {state === 'locked' && box && (
          <div aria-hidden="true" data-testid="scan-box" style={{ position: 'absolute', ...box, border: '3px solid #4ADE80', borderRadius: 6, boxShadow: '0 0 0 2000px rgba(0,0,0,.25)' }} />
        )}
        {state === 'locked' && lockedPlate && (
          <div className="enf-mono" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: '10px 12px', background: 'rgba(14,15,17,.78)', color: '#F5F5F0', fontSize: 22, fontWeight: 700, letterSpacing: '.08em', textAlign: 'center' }}>
            {lockedPlate}
          </div>
        )}
        {state === 'paused' && (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(14,15,17,.6)' }}>
            <button type="button" className="pq-btn pq-btn--primary" data-testid="scan-resume" onClick={resume}>Keep scanning</button>
          </div>
        )}
      </div>
      <canvas ref={canvasRef} hidden />
      <p className="enf-muted" role="status" data-testid="scan-status" style={{ textAlign: 'center', marginTop: 6 }}>{scanStatus({ state, weak })}</p>
    </div>
  );
}
