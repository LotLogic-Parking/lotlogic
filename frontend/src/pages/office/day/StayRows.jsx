import React from 'react';
import { fmtETClock } from '../../../lib/holdTime.js';
import { periodParts } from '../../../lib/dayParts.js';
import { barOf, stayText } from '../../../lib/onProperty.js';
import { PeriodIcon } from './Glyphs.jsx';
import { StatusWords, Who } from './DayPeriods.jsx';

// ── On Property's shared clock and rows (spec 2026-12-02 §5.1; mockup R5) ──
// AxisHeader: "Came in · Plate · Who, and what is happening · the axis ·
// Here for", the axis from yesterday 6 PM to Now with its daylight band.
// StayList: the rows over one shading layer (night soft slate) with the red
// Now line through them; each row's bar starts when the car came in and ends
// at Now. A car here since before the axis starts at the edge with a notch.

export function AxisHeader({ ax, shade }) {
  return (
    <div className="od-axis-head" aria-hidden="true">
      <span className="od-col-l">Came in</span>
      <span className="od-col-l">Plate</span>
      <span className="od-col-l">Who, and what is happening</span>
      <span className="od-axis">
        {ax.ticks.map(t => (
          <span key={t.label + t.pct} className={`od-axis-tick${t.pct === 0 ? ' is-first' : ''}${t.wide ? ' is-wide' : ''}`} style={{ left: `${t.pct}%` }}>{t.label}</span>
        ))}
        <span className="od-axis-now">Now</span>
        <span className="od-axis-band" style={shade ? { backgroundImage: shade } : undefined} />
        {ax.ticks.filter(t => t.pct > 0).map(t => <span key={`m${t.pct}`} className={`od-axis-mark${t.wide ? ' is-wide' : ''}`} style={{ left: `${t.pct}%` }} />)}
        <span className="od-axis-nowline" />
      </span>
      <span className="od-col-l od-col-r">Here for</span>
    </div>
  );
}

function StayRow({ car, ax, now, status, picked, onPick, quiet }) {
  const p = periodParts(car.enteredAt, now);
  const bar = barOf(car, ax);
  const tone = car.resident ? 'res' : car.kind === 'nopass' ? 'none' : 'pass';
  return (
    <button
      type="button"
      className={`od-row${quiet ? ' is-quiet' : ''}${picked ? ' is-picked' : ''}`}
      aria-pressed={picked}
      onClick={() => onPick(car)}
      data-testid="stay-row"
      data-kind={car.kind}
    >
      <span className="od-row-when">
        {quiet ? (
          <span className="od-row-period">{p?.period} · <strong>{p?.time}</strong></span>
        ) : (
          <>
            <span className="od-row-period"><PeriodIcon icon={p?.icon} />{p?.period}</span>
            <span className="od-row-sep" aria-hidden="true"> · </span>
            <span className="od-row-time">{fmtETClock(car.enteredAt)}</span>
          </>
        )}
      </span>
      <span className="od-plate">{car.plate}</span>
      <span className="od-row-who">
        <Who car={car} size={16} />
        <StatusWords status={status} />
      </span>
      <span className="od-row-bar" aria-hidden="true">
        {bar.early && (
          <span className={`od-row-notch is-${tone}`} title="earlier">
            <svg viewBox="0 0 10 16" aria-hidden="true" focusable="false"><path d="M10 0 L0 8 L10 16 Z" fill="currentColor" /></svg>
          </span>
        )}
        {/* At least 8px wide, but never past the Now line (a car that just came in). */}
        <span className={`od-row-fill is-${tone}${bar.early ? ' is-early' : ''}`} style={{ left: `min(${bar.left}%, calc(100% - 8px))` }} />
      </span>
      <span className={`od-dur is-${tone}`}>{stayText(car)}</span>
    </button>
  );
}

export function StayList({ cars, ax, now, shade, statusFor, pickedKey, onPick, quiet = false, empty = '' }) {
  return (
    <div className={`od-stays${quiet ? ' is-quiet' : ''}`}>
      <div className="od-stays-shade" aria-hidden="true" style={shade ? { backgroundImage: shade } : undefined}>
        {ax.ticks.filter(t => t.pct > 0).map(t => <span key={t.pct} className={`od-stays-mark${t.wide ? ' is-wide' : ''}`} style={{ left: `${t.pct}%` }} />)}
      </div>
      <div className="od-stays-now" aria-hidden="true" />
      {cars.map(c => (
        <StayRow key={c.key} car={c} ax={ax} now={now} status={statusFor(c)} picked={c.key === pickedKey} onPick={onPick} quiet={quiet} />
      ))}
      {cars.length === 0 && empty && <p className="od-stays-empty">{empty}</p>}
    </div>
  );
}
