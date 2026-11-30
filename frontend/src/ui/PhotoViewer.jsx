import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap, useUid } from './focusTrap.js';
import { PhotoFrame, usePhotoSrc } from '../pages/lot/Photo.jsx';
import {
  captionLine, cleanPhotos, counterText, downloadName, keyAction, nextZoom, swipeStep, wrapIndex,
} from '../lib/photoViewer.js';

// ── The full-screen photo viewer (office redesign, 2026-11-30) ──
//
// Every office photo opens here (Gabe approved the mockup 2026-11-29): the
// cars on Today and Vehicles, a boot request's photos, the details panel's
// entry and visit photos. One photo at a time on a dark screen; the plate,
// its status, the camera and the time across the top; ‹ › beside it, swipe on
// a phone, Left / Right on a keyboard; Esc or ✕ closes and focus goes back to
// the photo that opened it (useFocusTrap). The counter and a strip of
// thumbnails along the bottom when there is more than one. Photos load
// through Photo.jsx's `usePhotoSrc`, so a backend photo route gets the
// session's Bearer header like everywhere else. Pure half: lib/photoViewer.js.
// Styles: .pv* in dashboard.html (always dark, in both themes).

function Stage({ photo, src, failed, onFail, zoom, onStep }) {
  const start = useRef(null);
  const onPointerDown = (e) => {
    if (zoom > 1) return;
    start.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e) => {
    const s = start.current;
    start.current = null;
    if (!s || zoom > 1) return;
    const step = swipeStep(s.x, s.y, e.clientX, e.clientY);
    if (step) onStep(step);
  };
  return (
    <div
      className={`pv-stage${zoom > 1 ? ' is-zoomed' : ''}`}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={() => { start.current = null; }}
      data-testid="photo-viewer-stage"
    >
      {src && !failed ? (
        <img
          className="pv-img"
          src={src}
          alt={photo?.plate ? `Photo of ${photo.plate}` : 'Photo'}
          draggable={false}
          style={zoom > 1 ? { width: `${zoom * 100}%`, maxWidth: 'none', maxHeight: 'none' } : undefined}
          onError={onFail}
        />
      ) : (
        <p className="pv-empty">{failed ? "Couldn't load this photo." : 'Loading…'}</p>
      )}
    </div>
  );
}

export function PhotoViewer({ photos, index, onIndex, onClose }) {
  const ref = useRef(null);
  const titleId = useUid('pv-title');
  const n = photos.length;
  const i = wrapIndex(index, n);
  const photo = photos[i];
  const [zoom, setZoom] = useState(1);
  const { src, failed, setFailed } = usePhotoSrc(photo?.url);
  useFocusTrap(ref, true, onClose);

  const step = useCallback((d) => { if (n > 1) { setZoom(1); onIndex(wrapIndex(i + d, n)); } }, [i, n, onIndex]);

  // Left / Right move; Esc is the focus trap's (it restores focus on close).
  useEffect(() => {
    const onKey = (e) => {
      const act = keyAction(e.key);
      if (act === 'next' || act === 'prev') {
        e.preventDefault();
        step(act === 'next' ? 1 : -1);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [step]);

  // The page behind does not scroll while the viewer is up.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  const counter = counterText(i, n);
  const caption = captionLine(photo);
  return createPortal(
    <div ref={ref} className="pv" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid="photo-viewer">
      <div className="pv-top">
        <h2 id={titleId} className="pv-plate">{photo?.plate || 'Photo'}</h2>
        {photo?.status?.text && <span className={`pv-chip oc-chip is-${photo.status.key || photo.status.tone}`}>{photo.status.text}</span>}
        <span className="pv-cap">{caption}</span>
        {src && !failed && <a className="pv-dl" href={src} download={downloadName(photo, i)}>Download</a>}
        <button type="button" className="pv-close" onClick={onClose} aria-label="Close">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      <div className="pv-main">
        {n > 1 && (
          <button type="button" className="pv-arrow" onClick={() => step(-1)} aria-label="Previous photo">
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
        )}
        <div className="pv-frame">
          <Stage key={photo?.key} photo={photo} src={src} failed={failed} onFail={() => setFailed(true)} zoom={zoom} onStep={step} />
          <div className="pv-zoom">
            <button type="button" onClick={() => setZoom(z => nextZoom(z, -1))} disabled={zoom <= 1} aria-label="Zoom out">−</button>
            <button type="button" onClick={() => setZoom(z => nextZoom(z, 1))} disabled={zoom >= 3} aria-label="Zoom in">+</button>
          </div>
        </div>
        {n > 1 && (
          <button type="button" className="pv-arrow" onClick={() => step(1)} aria-label="Next photo">
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M9 5l7 7-7 7" /></svg>
          </button>
        )}
      </div>
      <div className="pv-foot">
        <span className="pv-count" aria-live="polite" data-testid="photo-viewer-count">
          {counter}
          <span className="pv-hint">{counter ? ' · ' : ''}arrow keys to move, Esc to close</span>
        </span>
        {n > 1 && (
          <div className="pv-strip" role="group" aria-label="All photos">
            {photos.map((p, k) => (
              <button
                key={p.key}
                type="button"
                className={`pv-thumb${k === i ? ' is-current' : ''}`}
                aria-current={k === i ? 'true' : undefined}
                aria-label={`Photo ${k + 1}${captionLine(p) ? `, ${captionLine(p)}` : ''}`}
                onClick={() => { setZoom(1); onIndex(k); }}
              >
                <PhotoFrame url={p.url} plate={p.plate} alt="" className="pv-thumb-frame" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * `[open, node]`: `open(photos, start)` shows the viewer over `photos` from
 * `start` (an index, or a photo's `key` or `url`); render `node` anywhere.
 * A list with no photo opens nothing.
 */
export function usePhotoViewer() {
  const [state, setState] = useState(null);
  const open = useCallback((photos, start = 0) => {
    const list = cleanPhotos(photos);
    if (!list.length) return;
    let index = 0;
    if (typeof start === 'number') index = wrapIndex(start, list.length);
    else if (start) index = Math.max(0, list.findIndex(p => p.key === start || p.url === start));
    setState({ photos: list, index });
  }, []);
  const close = useCallback(() => setState(null), []);
  const setIndex = useCallback((index) => setState(s => (s ? { ...s, index } : s)), []);
  const node = state ? <PhotoViewer photos={state.photos} index={state.index} onIndex={setIndex} onClose={close} /> : null;
  return [open, node];
}

export default PhotoViewer;
