import React from 'react';
import { fmtETClock } from '../../../lib/holdTime.js';
import { addDays, clockLabel, etYmd, hourLabel, longDay, periodParts } from '../../../lib/dayParts.js';
import { emptyPeriodLine, fitsFilter, fitsQuery, periodCounts, residentsLine } from '../../../lib/dayTimeline.js';
import { PhotoFrame } from '../../lot/Photo.jsx';
import { CarGlyph, Chevron, PeriodIcon } from './Glyphs.jsx';

// ── The day in periods (spec 2026-12-02 §3.2; mockup R5 "Day in periods") ──
// Yesterday / Overnight / Morning / Afternoon / Evening (Now), each heading
// large with its icon, its hours and its counts, night parts on soft slate.
// Visitors first as photo cards with their status in words; residents fold
// into one quiet line per period that opens to compact rows. The picked car's
// panel opens inline under its period (on a phone it is a sheet instead).

function hoursText(group, sun, now) {
  const p = group.period;
  if (p.key === 'yesterday') {
    // Noon UTC is the same day in the lot, and DST-safe (a day is not always 24 h).
    if (p.name === 'Yesterday') return `${longDay(Date.parse(`${addDays(etYmd(now), -1)}T12:00:00Z`))} · still here`;
    const oldest = Math.min(...group.cars.map(c => c.enteredAt));
    return `Since ${longDay(Date.parse(`${etYmd(oldest)}T12:00:00Z`))} · still here`;
  }
  const range = `${hourLabel(p.from / 60)} to ${p.to >= 1440 ? 'midnight' : hourLabel(p.to / 60)}`;
  if (sun && p.key === 'morning') return `${range} · Sunrise ${clockLabel(sun.sunrise)}`;
  if (sun && p.key === 'evening') return `${range} · Sunset ${clockLabel(sun.sunset)}`;
  return range;
}

export function StatusWords({ status, small = false }) {
  if (!status?.text) return null;
  if (status.tone === 'boot' || status.tone === 'soon') return <span className={`od-pill is-${status.tone}`}>{status.text}</span>;
  return <span className={`od-status${small ? ' is-small' : ''}`}>{status.text}</span>;
}

export function Who({ car, pill = false, size = 16 }) {
  const asPill = pill && car.kind === 'nopass' && car.here;
  return (
    <span className={`od-who is-${car.kind}${asPill ? ' is-pill' : ''}${car.here ? '' : ' is-left'}`}>
      <span className={`od-glyph is-${car.glyph}`}><CarGlyph glyph={car.glyph} size={size} /></span>
      <span>{car.who}</span>
    </span>
  );
}

function VisitorCard({ car, period, picked, dim, status, onPick }) {
  return (
    <button
      type="button"
      className={`od-card${car.kind === 'nopass' && car.here ? ' is-none' : ''}${picked ? ' is-picked' : ''}${dim ? ' is-dim' : ''}`}
      aria-pressed={picked}
      onClick={() => onPick(car)}
      data-testid="day-card"
      data-kind={car.kind}
    >
      <PhotoFrame url={car.row?.entry_photo_url || null} plate={car.plate} className="od-card-photo" />
      <span className="od-card-body">
        <span className="od-card-when">
          <span className="od-card-period">{period}</span>
          <span className="od-card-time">{fmtETClock(car.enteredAt)}</span>
        </span>
        <span className="od-plate">{car.plate}</span>
        <Who car={car} pill size={14} />
        <StatusWords status={status} small />
      </span>
    </button>
  );
}

export function DayPeriods({
  groups, now, sun, filter, q, isOpen, onToggle, pickedKey, onPick, focusKey, statusFor, panelFor, still, capped,
}) {
  return (
    <div className="od-periods">
      {groups.map(g => {
        const p = g.period;
        const visShown = g.visitors.filter(c => fitsQuery(c, q));
        const resShown = g.residents.filter(c => fitsQuery(c, q));
        if (q.trim() && !visShown.length && !resShown.length) return null;
        const open = isOpen(p.key, resShown.length);
        const counts = periodCounts(g, { capped });
        const panel = panelFor(g);
        const showStill = g.current && still && !q.trim();
        return (
          <section key={p.key} id={`od-p-${p.key}`} className={`od-band${p.night ? ' is-night' : ''}${focusKey === p.key ? ' is-focus' : ''}`} aria-labelledby={`od-p-${p.key}-h`}>
            <div className="od-band-head">
              <div className="od-band-id">
                <span className="od-band-icon"><PeriodIcon icon={p.icon} size={24} strokeWidth={1.8} /></span>
                <div>
                  <div className="od-band-name">
                    <h3 id={`od-p-${p.key}-h`} className="od-h3">{p.name}</h3>
                    {g.current && <span className="od-nowpill is-static">Now · {fmtETClock(now)}</span>}
                  </div>
                  <p className="od-band-hours">{hoursText(g, sun, now)}</p>
                </div>
              </div>
              <p className="od-band-counts"><strong>{counts.lead}</strong>{counts.tail ? ` · ${counts.tail}` : ''}</p>
            </div>

            {(visShown.length > 0 || showStill) && (
              <div className="od-cards">
                {visShown.map(c => (
                  <VisitorCard key={c.key} car={c} period={c.enteredMin < 0 ? periodParts(c.enteredAt, now)?.period : p.name} picked={c.key === pickedKey}
                    dim={!fitsFilter(c, filter)} status={statusFor(c)} onPick={onPick} />
                ))}
                {showStill && (
                  <div className="od-still">
                    <span className="od-still-now"><span className="od-now-dot is-red" aria-hidden="true" />Now · {fmtETClock(now)}</span>
                    <span>{still.text}</span>
                  </div>
                )}
              </div>
            )}
            {visShown.length === 0 && <p className="od-band-empty">{emptyPeriodLine(g, { q, capped })}</p>}

            {panel && panel.after === 'visitors' && panel.node}

            {resShown.length > 0 && (
              <div className="od-resline">
                <button type="button" className="od-resline-btn" aria-expanded={open} onClick={() => onToggle(p.key, open)}>
                  <span className="od-resline-words"><CarGlyph glyph="house" size={18} />{residentsLine(g, { capped, q })}</span>
                  <span className="od-resline-act">{open ? 'Hide' : 'Show'}<Chevron dir={open ? 'up' : 'down'} /></span>
                </button>
                {open && (
                  <div className="od-resrows">
                    {resShown.map(c => {
                      const picked = c.key === pickedKey;
                      return (
                        <button key={c.key} type="button" className={`od-resrow${picked ? ' is-picked' : ''}`} aria-pressed={picked} onClick={() => onPick(c)}>
                          <span className="od-resrow-time">{c.enteredMin < 0 ? `${periodParts(c.enteredAt, now)?.period} ${fmtETClock(c.enteredAt)}` : fmtETClock(c.enteredAt)}</span>
                          <span className="od-plate">{c.plate}</span>
                          <Who car={c} />
                          <span className="od-status is-small">{statusFor(c).text}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {panel && panel.after === 'residents' && panel.node}
          </section>
        );
      })}
    </div>
  );
}

export default DayPeriods;
