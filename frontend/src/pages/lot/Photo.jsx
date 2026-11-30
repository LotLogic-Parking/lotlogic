import React, { useEffect, useState } from 'react';
import { API, getSessionToken } from '../../lib/api.js';
import { photoSource } from '../../lib/presence.js';

// ── A photo frame with a plate badge behind it ────────────────
//
// The frame is always the same size, so a list reads as a grid whether or not
// a row has a picture (`wide`: the full-width 4:3 frame, up to 360 px, in an
// expanded Live row; `className` sizes it for a card). A public storage URL (a
// camera frame) loads straight into the <img>; the backend's own photo routes
// (an entry photo, a boot request's photos) need the session's Bearer header,
// which an <img src> cannot carry, so those are fetched into an object URL and
// revoked when the frame goes (`usePhotoSrc`, shared with the full-screen
// viewer, ui/PhotoViewer.jsx). A photo that fails leaves the plate badge,
// never a broken image.
//
// `onOpen` (2026-11-30, office redesign): the frame is a real button that opens
// the full-screen viewer. Only a frame with a photo URL is a button; one with
// no photo has nothing to enlarge and stays a plain frame. Never pass `onOpen`
// to a frame that already sits inside another button (a Live row's head).

export function PlateBadge({ plate }) {
  return <span className="ls-badge" aria-hidden="true">{plate || '—'}</span>;
}

/**
 * `{src, failed, setFailed}` for a photo URL: the URL itself for a public one,
 * an object URL for a Bearer-fetched backend route (revoked once nothing shows
 * it: after the render that replaced it, or on unmount), null while loading or
 * with no URL.
 */
export function usePhotoSrc(url) {
  const source = photoSource(url, API);
  const [src, setSrc] = useState(source === 'direct' ? url : null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (source === 'direct') { setSrc(url); return undefined; }
    if (source !== 'api') { setSrc(null); return undefined; }
    let alive = true;
    let objectUrl = null;
    const token = getSessionToken();
    const href = url.startsWith('/') ? `${API}${url}` : url;
    setSrc(null);
    fetch(href, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(r => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then(blob => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => {
      alive = false;
      setSrc(null);
    };
  }, [url, source]);

  // Revoke an object URL only once the <img> no longer points at it: after the
  // render that replaced `src`, or after unmount. Revoking it in the fetch
  // effect's cleanup left the old <img> (loading="lazy") holding a dead
  // blob: URL until the next render, and a load started in that gap failed
  // with ERR_FILE_NOT_FOUND (office-today "Approve boot", now and then).
  useEffect(() => {
    if (!src || !src.startsWith('blob:')) return undefined;
    return () => URL.revokeObjectURL(src);
  }, [src]);

  return { src, failed, setFailed };
}

export function PhotoFrame({ url, plate, alt = '', large = false, wide = false, className = '', onOpen = null, openLabel = '', children = null }) {
  const { src, failed, setFailed } = usePhotoSrc(url);
  const showImg = src && !failed;
  const cls = `ls-thumb${large ? ' ls-thumb--lg' : ''}${wide ? ' ls-thumb--wide' : ''}${showImg ? '' : ' ls-thumb--empty'}${className ? ` ${className}` : ''}`;
  const inner = (
    <>
      {showImg
        ? <img className="ls-thumb-img" src={src} alt={onOpen ? '' : alt} loading="lazy" onError={() => setFailed(true)} />
        : <PlateBadge plate={plate} />}
      {children}
    </>
  );
  if (onOpen && url) {
    return (
      <button
        type="button"
        className={`${cls} ls-thumb--btn`}
        onClick={onOpen}
        aria-label={openLabel || (plate ? `Open the photo of ${plate} full screen` : 'Open the photo full screen')}
      >{inner}</button>
    );
  }
  return <span className={cls}>{inner}</span>;
}

export default PhotoFrame;
