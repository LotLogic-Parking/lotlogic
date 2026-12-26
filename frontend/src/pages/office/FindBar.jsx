import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPermits } from '../../lib/requestsApi.js';
import { SEGMENTS, holderName, isLongTerm, matchesSearch, queueRows, segmentOf, unitText, vehicleLine } from '../../lib/permitsQueue.js';
import { findPlate, plateVerdict } from '../../lib/officeToday.js';
import { normalizePlate } from '../../lib/holdTime.js';
import { KIND_WORD } from '../../lib/officePasses.js';
import { Tag } from '../permits/parts.jsx';
import { CloseIcon, SearchIcon } from './day/Glyphs.jsx';

// ── Today's one search (owner, 2026-12-08) ────────────────────
//
// "Find a plate, unit or name" at the top of Today, inside "Registrations
// and tools". One box does three jobs that used to be three places:
//   * the day below shows only the cars that match (OfficeTodayDay's search,
//     which no longer has its own box on Today);
//   * every parking pass that matches, on the lot or not, in any state, each
//     one opening in Registrations, where Edit, Add another vehicle, Remove
//     and Restore live;
//   * the plate's answer ("Registered", "Parking pass", "Not registered"…),
//     which was "Check a plate", with Request a tow and Give a parking pass.
// The passes are read when the office starts typing, and again when a search
// starts more than a minute after the last read.

const STALE_MS = 60000;
const SHOW = 6;
const SEGMENT_WORD = Object.fromEntries(SEGMENTS.map(s => [s.id, s.label]));

/** "Resident · Unit 214 · Pat Example · white Honda Civic". */
function passLine(row) {
  const unit = unitText(row);
  return [KIND_WORD[isLongTerm(row) ? 'resident' : 'guest'], unit && `Unit ${unit}`, holderName(row), vehicleLine(row)].filter(Boolean).join(' · ');
}

function rank(row, now) {
  const seg = segmentOf(row, now);
  return seg === 'approved' ? 0 : seg === 'pending' ? 1 : seg === 'denied' ? 2 : 3;
}

export function FindBar({
  property, query, onQuery, presence, holds, canRequest, canManage,
  onTow, onOpenPass, onGive, reloadKey = 0, now = Date.now(), dayBelow = true,
}) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const readAt = useRef(0);
  const req = useRef(0);
  const q = String(query || '');
  const typed = q.trim();

  const load = useCallback(async () => {
    if (!property?.id) return;
    const n = ++req.current;
    try {
      const out = queueRows(await getPermits(property.id));
      if (n === req.current) { setRows(out); setFailed(false); readAt.current = Date.now(); }
    } catch {
      if (n === req.current) setFailed(true);
    }
  }, [property?.id]);

  // A new search (empty → typed) reads the passes when the last read is old.
  const searching = typed.length > 0;
  useEffect(() => {
    if (searching && Date.now() - readAt.current > STALE_MS) load();
  }, [searching, load]);
  // A pass given or changed from here: read again.
  useEffect(() => { if (reloadKey) load(); }, [reloadKey, load]);
  useEffect(() => { setRows(null); readAt.current = 0; }, [property?.id]);

  const matches = useMemo(() => {
    if (!typed || !rows) return [];
    return rows.filter(r => matchesSearch(r, typed)).sort((a, b) => rank(a, now) - rank(b, now));
  }, [rows, typed, now]);

  const plateLike = normalizePlate(typed).length >= 2;
  const found = plateLike && rows ? findPlate(typed, { permitsRows: rows, onProperty: presence?.on_property || [], holds, now }) : null;
  const verdict = found ? plateVerdict(found, property?.name) : null;
  // The answer line shows for a plate: one with a live, waiting or held pass,
  // one typed in full whose passes all ended ("Not registered", the old pass
  // listed under it to restore), or one nothing matches. A unit or a part of a
  // name gets the list only.
  const typedPlate = normalizePlate(typed);
  const exact = found && (found.row || found.hold || matches.length === 0
    || matches.some(r => normalizePlate(r.plate_text) === typedPlate));
  const noPass = found && (found.verdict === 'not_registered' || found.verdict === 'hold');

  return (
    <div className="od ot-findwrap">
      <div className="od-find ot-find" role="search">
        <SearchIcon />
        <label htmlFor="ot-find" className="pq-sr">Find a plate, unit or name</label>
        <input
          id="ot-find" type="search" value={q} maxLength={40}
          placeholder="Find a plate, unit or name"
          onChange={e => onQuery(e.target.value)}
          autoComplete="off" spellCheck={false} enterKeyHint="search"
          aria-describedby="ot-find-out"
        />
        {q && <button type="button" className="od-find-clear" aria-label="Clear search" onClick={() => onQuery('')}><CloseIcon /></button>}
      </div>

      <div id="ot-find-out" role="status" aria-live="polite">
        {searching && (
          <div className="ot-card ot-found" data-testid="find-results">
            {!rows && !failed && <p className="ot-empty">Looking…</p>}
            {failed && !rows && (
              <p className="ot-check-hint is-error">Couldn't read the parking passes. <button type="button" className="ot-link" onClick={load}>Try again</button></p>
            )}

            {exact && verdict && (
              <div className="ot-check-result" data-testid="plate-result">
                <Tag tone={verdict.tone}>{verdict.word}</Tag>
                <span className="pq-plate">{found.row?.plate_text || found.hold?.plate || typed.toUpperCase()}</span>
                <span className="ot-check-detail">{verdict.detail}</span>
                {noPass && canRequest && found.verdict === 'not_registered' && (
                  <button type="button" className="ot-link ot-check-act" onClick={() => onTow(normalizePlate(typed))}>Request a tow</button>
                )}
                {noPass && canManage && onGive && (
                  <button type="button" className="ot-link ot-check-act" onClick={() => onGive(normalizePlate(typed))}>Give a parking pass</button>
                )}
              </div>
            )}

            {rows && matches.length > 0 && (
              <>
                <h3 className="ot-found-title">Parking passes <span className="ot-found-n">{matches.length}</span></h3>
                <ul className="ot-found-list" aria-label="Parking passes that match">
                  {matches.slice(0, SHOW).map(r => {
                    const seg = segmentOf(r, now);
                    const line = passLine(r);
                    return (
                      <li key={r.key}>
                        <button type="button" className="ot-found-row" onClick={() => onOpenPass(r.plate_text)}>
                          <span className="pq-plate">{r.plate_text}</span>
                          <span className="ot-found-line">{line}</span>
                          <Tag tone={seg === 'approved' ? 'green' : seg === 'pending' ? 'info' : 'neutral'}>{SEGMENT_WORD[seg] || seg}</Tag>
                          <span className="ot-found-go">Manage <span aria-hidden="true">›</span></span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {matches.length > SHOW && (
                  <button type="button" className="ot-link" onClick={() => onOpenPass(typed)}>See all {matches.length} in Registrations ›</button>
                )}
              </>
            )}
            {rows && matches.length === 0 && !exact && (
              <p className="ot-empty">No parking pass matches “{typed}”.</p>
            )}
            {dayBelow && <p className="ot-found-note">The day below shows only the cars that match.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

export default FindBar;
