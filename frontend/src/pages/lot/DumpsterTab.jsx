import React, { useCallback, useEffect, useRef, useState } from 'react';
import { dumpsterClipUrl, listDumpsterClips } from '../../lib/dumpsterApi.js';
import { CLIP_FAILED, DUMPSTER_EMPTY, clipDuration, clipTime, groupClipsByEtDay } from '../../lib/dumpsterGroups.js';
import { SkeletonCards } from '../../ui/Skeletons.jsx';

// ── Dumpster: person-triggered clips from the property's dumpster camera ──
// (spec 2026-11-25-dumpster-clips). The office admin and platform admins only;
// the chip exists only where `/auth/me` says `features.dumpster_clips`.
//
// Clips are grouped by their day in Charlotte, newest first. Play asks the
// backend for a 15-minute link and plays it inline; one clip is open at a time.
// A link that expired while the page sat open makes the video error: the tab
// asks for a fresh link once, and only if that fails too says so.

export function DumpsterTab({ propertyId }) {
  const [clips, setClips] = useState([]);
  const [nextBefore, setNextBefore] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderErr, setOlderErr] = useState(null);
  // The open clip: `{id, url, attempt, status: 'loading'|'ready'|'failed'}`.
  // `attempt` 1 is the one refetch after a video error.
  const [playing, setPlaying] = useState(null);
  const listToken = useRef(0);
  const playToken = useRef(0);

  const load = useCallback(async () => {
    if (!propertyId) return;
    const mine = ++listToken.current;
    setLoadErr(null);
    try {
      const res = await listDumpsterClips(propertyId);
      if (mine !== listToken.current) return;
      setClips(Array.isArray(res?.clips) ? res.clips : []);
      setNextBefore(res?.next_before || null);
      setLoaded(true);
    } catch (e) {
      if (mine !== listToken.current) return;
      if (e?.status === 401) return;
      setLoadErr(e?.message || 'Could not load');
    }
  }, [propertyId]);

  useEffect(() => {
    setClips([]); setNextBefore(null); setLoaded(false); setPlaying(null);
    load();
    return () => { listToken.current += 1; playToken.current += 1; };
  }, [load]);

  const loadOlder = useCallback(async () => {
    if (!nextBefore || olderLoading) return;
    const mine = listToken.current;
    setOlderLoading(true);
    setOlderErr(null);
    try {
      const res = await listDumpsterClips(propertyId, { before: nextBefore });
      if (mine !== listToken.current) return;
      const more = Array.isArray(res?.clips) ? res.clips : [];
      setClips(prev => {
        const seen = new Set(prev.map(c => c.id));
        return [...prev, ...more.filter(c => !seen.has(c.id))];
      });
      setNextBefore(res?.next_before || null);
    } catch (e) {
      if (mine !== listToken.current) return;
      if (e?.status !== 401) setOlderErr(e?.message || 'Could not load');
    } finally {
      if (mine === listToken.current) setOlderLoading(false);
    }
  }, [propertyId, nextBefore, olderLoading]);

  const fetchLink = useCallback(async (clipId, attempt) => {
    const mine = ++playToken.current;
    setPlaying({ id: clipId, url: null, attempt, status: 'loading' });
    try {
      const res = await dumpsterClipUrl(propertyId, clipId);
      if (mine !== playToken.current) return;
      if (!res?.url) throw new Error('No link');
      setPlaying({ id: clipId, url: res.url, attempt, status: 'ready' });
    } catch (e) {
      if (mine !== playToken.current) return;
      if (e?.status === 401) return;
      setPlaying({ id: clipId, url: null, attempt, status: 'failed' });
    }
  }, [propertyId]);

  const togglePlay = (clipId) => {
    if (playing?.id === clipId && playing.status !== 'failed') {
      playToken.current += 1;
      setPlaying(null);
      return;
    }
    fetchLink(clipId, 0);
  };

  // The video could not load its link (expired, or the network dropped):
  // one fresh link, then the failure line.
  const onVideoError = (clipId) => {
    if (playing?.id !== clipId) return;
    if (playing.attempt === 0) fetchLink(clipId, 1);
    else { playToken.current += 1; setPlaying({ ...playing, url: null, status: 'failed' }); }
  };

  let body;
  if (!loaded && loadErr) {
    body = (
      <div className="pq-empty pq-empty--error">
        <p>Couldn't load the dumpster clips.</p>
        <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={load}>Retry</button>
      </div>
    );
  } else if (!loaded) {
    body = <SkeletonCards count={2} />;
  } else if (clips.length === 0) {
    body = (
      <div className="pq-empty">
        <p className="pq-empty-body" data-testid="dumpster-empty">{DUMPSTER_EMPTY}</p>
      </div>
    );
  } else {
    const groups = groupClipsByEtDay(clips, new Date());
    body = (
      <>
        {groups.map(g => (
          <section key={g.label} className="dc-day" data-testid="dumpster-day" aria-label={g.label}>
            <h3 className="ls-list-title">{g.label}</h3>
            <ul className="ls-rows">
              {g.clips.map(c => {
                const open = playing?.id === c.id ? playing : null;
                const time = clipTime(c.started_at);
                const duration = clipDuration(c.duration_s);
                return (
                  <li key={c.id} className={`dc-clip${open ? ' is-open' : ''}`} data-testid="dumpster-clip" data-started-at={c.started_at}>
                    <div className="dc-clip-line">
                      <span className="dc-clip-main">
                        <span className="dc-clip-time">{time}</span>
                        <span className="ls-sub">
                          {[duration, c.camera_name].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="pq-btn pq-btn--small"
                        aria-expanded={!!open && open.status !== 'failed'}
                        onClick={() => togglePlay(c.id)}
                      >{open && open.status !== 'failed' ? 'Close' : 'Play'}</button>
                    </div>
                    {open?.status === 'loading' && <p className="ls-note" role="status">Loading the clip…</p>}
                    {open?.status === 'ready' && (
                      <video
                        key={open.url}
                        className="dc-video"
                        controls
                        playsInline
                        preload="metadata"
                        src={open.url}
                        onError={() => onVideoError(c.id)}
                        aria-label={time ? `Dumpster clip at ${time}` : 'Dumpster clip'}
                      />
                    )}
                    {open?.status === 'failed' && <p className="dc-failed" role="alert">{CLIP_FAILED}</p>}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {nextBefore && (
          <div className="dc-older">
            <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={loadOlder} disabled={olderLoading}>
              {olderLoading ? 'Loading…' : 'Load older'}
            </button>
            {olderErr && <p className="ls-note" role="alert">Couldn't load older clips. Try again.</p>}
          </div>
        )}
      </>
    );
  }

  return (
    <section className="ls" aria-label="Dumpster" data-testid="dumpster-tab">
      <div className="ls-head">
        <h2 className="pq-title">Dumpster</h2>
      </div>
      {body}
    </section>
  );
}

export default DumpsterTab;
