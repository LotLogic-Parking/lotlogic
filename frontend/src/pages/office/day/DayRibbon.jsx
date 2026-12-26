import React, { useEffect, useRef } from 'react';
import { fmtETClock } from '../../../lib/holdTime.js';
import { PERIODS, clockLabel, periodParts } from '../../../lib/dayParts.js';
import { earlierName, fitsFilter, fitsQuery } from '../../../lib/dayTimeline.js';
import { words } from '../../../lib/carIdentity.js';
import { CarGlyph, PeriodIcon } from './Glyphs.jsx';

// ── The day ribbon (spec 2026-12-02 §3.2; mockup R5 "The day") ──
//
// 24 hour blocks from 12 AM to 12 AM over the real daylight (slate at night,
// a short twilight fade, white in the day; left out when the property has no
// coordinates), the period names above their hours, a red "Now" pill and
// line with the later hours hatched, visitors as pins (red triangle: no
// parking pass, blue ticket: a pass, grey: a visitor who left) and residents
// as tiny grey dots. "Last night" holds the cars still here from yesterday.
// Hover or focus an hour (or press and drag on a phone) for the readout under
// it; pick an hour or a period to jump to that part of the day.

const PERIOD_COLS = { overnight: '2 / span 6', morning: '8 / span 6', afternoon: '14 / span 5', evening: '19 / span 7' };

/** A CSS gradient for lib/sunTimes daylightStops; '' (no shading) without stops. */
export function shadeGradient(stops, night = 'var(--od-night)', day = 'var(--od-day)') {
  if (!stops || !stops.length) return '';
  return `linear-gradient(90deg, ${stops.map(s => `${s.night ? night : day} ${s.pct}%`).join(', ')})`;
}

function Pin({ car, dim, picked }) {
  const tone = !car.here ? 'left' : car.kind === 'nopass' ? 'none' : 'pass';
  return (
    <span className={`od-pin is-${tone}${dim ? ' is-dim' : ''}${picked ? ' is-picked' : ''}`} aria-hidden="true">
      <CarGlyph glyph={car.glyph === 'house' ? 'ticket' : car.glyph} size={12} strokeWidth={2.6} />
    </span>
  );
}

export function DayRibbon({
  cars, hours, groups, nowMin, now, sun, shade, filter, q, picked, focus, onHover, onPickHour, onPickPeriod, onNow, readoutBox, capped = false,
}) {
  const W = words();
  const scrollRef = useRef(null);
  const hoursRef = useRef(null);
  const scrub = useRef({ timer: 0, on: false });
  const nowPct = (nowMin / 1440) * 100;
  const atNow = focus.hour === null && !focus.period;
  const dim = (c) => !fitsFilter(c, filter) || !fitsQuery(c, q);
  const yesterday = cars.filter(c => c.enteredMin < 0);
  const yVis = yesterday.filter(c => !c.resident);
  const groupOf = (key) => groups.find(g => g.period.key === key);
  const earlier = earlierName(cars, now);
  // Capped (cars that left may be missing): count only the cars still here.
  const shownOf = (arr) => (capped ? arr.filter(c => c.here) : arr);

  // On a phone the ribbon scrolls sideways: start with now in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || el.scrollWidth - el.clientWidth < 40) return; // only where it really scrolls (a phone)
    try { el.scrollLeft = Math.max(0, (el.scrollWidth * nowPct) / 100 - el.clientWidth / 2); } catch { /* ignore */ }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const hourAt = (clientX) => {
    const r = hoursRef.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return null;
    return Math.max(0, Math.min(23, Math.floor(((clientX - r.left) / r.width) * 24)));
  };
  const onPointerDown = (e) => {
    if (e.pointerType !== 'touch') return;
    const x = e.clientX;
    clearTimeout(scrub.current.timer);
    scrub.current.timer = setTimeout(() => { scrub.current.on = true; onHover(hourAt(x)); }, 250);
  };
  const onPointerMove = (e) => {
    if (e.pointerType !== 'touch') return;
    if (scrub.current.on) { e.preventDefault(); onHover(hourAt(e.clientX)); } else clearTimeout(scrub.current.timer);
  };
  const endScrub = () => { clearTimeout(scrub.current.timer); if (scrub.current.on) { scrub.current.on = false; onHover(null); } };

  const pickedToday = picked && cars.some(c => c.key === picked.key) ? picked : null;
  const bar = pickedToday ? (() => {
    const start = Math.max(pickedToday.enteredMin, 0);
    const end = pickedToday.leftMin ?? nowMin;
    const tone = pickedToday.resident ? 'res' : pickedToday.kind === 'nopass' && pickedToday.here ? 'none' : 'pass';
    return { left: (start / 1440) * 100, width: (Math.max(end - start, 6) / 1440) * 100, tone };
  })() : null;

  return (
    <section className="od-day" aria-label="The day, hour by hour">
      <div className="od-day-head">
        <div className="od-day-title">
          <h2 className="od-h2">The day</h2>
          <span className="od-legend" aria-hidden="true">
            <span><span className="od-pin is-none"><CarGlyph glyph="triangle" size={12} strokeWidth={2.6} /></span>{W.one} · No parking pass</span>
            <span><span className="od-pin is-pass"><CarGlyph glyph="ticket" size={12} strokeWidth={2.6} /></span>{W.one} · Parking pass</span>
            <span><span className="od-dot" />Resident</span>
          </span>
        </div>
        <button type="button" className={`od-nowbtn${atNow ? ' is-now' : ''}`} aria-pressed={atNow} onClick={onNow}>
          <span className="od-nowbtn-dot" aria-hidden="true" />{atNow ? `Now · ${fmtETClock(now)}` : 'Back to now'}
        </button>
      </div>

      <div className="od-rib-scroll" ref={scrollRef}>
        <div className="od-rib">
          <div className="od-rib-grid">
            {yesterday.length > 0 && (
              <button type="button" className="od-rib-period" style={{ gridColumn: '1' }} aria-pressed={focus.period === 'yesterday'} onClick={() => onPickPeriod('yesterday')}>
                <span className="od-rib-pname">{earlier}</span>
                <span className="od-rib-pcount">{yVis.length ? `${yVis.length} ${yVis.length === 1 ? W.low : W.lows}` : `No ${W.lows}`}</span>
              </button>
            )}
            {PERIODS.map(p => {
              const g = groupOf(p.key);
              const nv = g ? shownOf(g.visitors).length : 0;
              const nr = g && !capped ? g.residents.length : 0;
              const inner = (
                <>
                  <span className="od-rib-pname"><PeriodIcon icon={p.icon} />{p.name}</span>
                  <span className="od-rib-pcount">{g ? `${nv ? `${nv} ${nv === 1 ? W.low : W.lows}` : `No ${W.lows}`}${nr ? ` · ${nr} ${nr === 1 ? 'resident' : 'residents'}` : ''}` : 'Later'}</span>
                </>
              );
              return g ? (
                <button key={p.key} type="button" className="od-rib-period" style={{ gridColumn: PERIOD_COLS[p.key] }} aria-pressed={focus.period === p.key} onClick={() => onPickPeriod(p.key)}>{inner}</button>
              ) : (
                <span key={p.key} className="od-rib-period is-later" style={{ gridColumn: PERIOD_COLS[p.key] }}>{inner}</span>
              );
            })}
          </div>
          <div className="od-rib-grid">
            <div className="od-rib-nowrow">
              <span className="od-nowpill" style={{ left: `${nowPct}%` }}>Now · {fmtETClock(now)}</span>
            </div>
          </div>
          <div className="od-rib-grid od-rib-main" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endScrub} onPointerCancel={endScrub}>
            <button
              type="button"
              className="od-stub"
              aria-pressed={focus.period === 'yesterday'}
              disabled={yesterday.length === 0}
              onClick={() => onPickPeriod('yesterday')}
              onMouseEnter={() => onHover(-1)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(-1)} onBlur={() => onHover(null)}
              aria-label={yVis.length ? `${earlier === 'Yesterday' ? 'Last night' : 'Earlier'}. ${yVis.length} ${yVis.length === 1 ? W.low : W.lows} from before today still here.` : `${earlier === 'Yesterday' ? 'Last night' : 'Earlier'}. No ${W.lows} from before today are still here.`}
            >
              <span className="od-hour-l">{earlier === 'Yesterday' ? 'Last night' : 'Earlier'}</span>
              <span className="od-hour-pins">{yVis.map(c => <Pin key={c.key} car={c} dim={dim(c)} picked={picked?.key === c.key} />)}</span>
              <span className={`od-stub-bar${pickedToday && pickedToday.enteredMin < 0 ? ` is-${pickedToday.resident ? 'res' : pickedToday.kind === 'nopass' ? 'none' : 'pass'}` : ''}`} aria-hidden="true" />
            </button>
            <div className="od-rib-bg" aria-hidden="true" ref={hoursRef} style={shade ? { backgroundImage: shade } : undefined}>
              <div className="od-rib-later" style={{ left: `${nowPct}%` }} />
              {sun && <div className="od-rib-sunline" style={{ left: `${(sun.sunrise / 1440) * 100}%` }} />}
              {sun && <div className="od-rib-sunline" style={{ left: `${(sun.sunset / 1440) * 100}%` }} />}
              {bar && <div className={`od-rib-stay is-${bar.tone}`} style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />}
              <div className="od-rib-nowline" style={{ left: `${nowPct}%` }} />
            </div>
            {hours.map(h => {
              // Short on purpose: the readout under the ribbon carries the plates.
              const hv = shownOf(h.visitors).length;
              const came = capped ? 'still here came in' : 'came in';
              const label = h.later
                ? `${h.label}, ${h.period.name}. Later today.`
                : `${h.label}, ${h.period.name}. ${hv ? `${hv} ${hv === 1 ? W.low : W.lows} ${came}.` : `No ${W.lows} ${came}.`}`;
              return (
                <button
                  key={h.h}
                  type="button"
                  className={`od-hour${h.isNow ? ' is-now' : ''}${h.later ? ' is-later' : ''}`}
                  style={{ gridColumn: String(h.h + 2) }}
                  aria-pressed={focus.hour === h.h}
                  aria-label={label}
                  onClick={() => onPickHour(h.h)}
                  onMouseEnter={() => onHover(h.h)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(h.h)} onBlur={() => onHover(null)}
                >
                  <span className="od-hour-l">{h.label}</span>
                  <span className="od-hour-pins">{h.visitors.map(c => <Pin key={c.key} car={c} dim={dim(c)} picked={picked?.key === c.key} />)}</span>
                  <span className="od-hour-dots">{h.residents.map(c => <span key={c.key} className={`od-dot${filter === 'all' ? ' is-strong' : ''}`} />)}</span>
                </button>
              );
            })}
          </div>
          {sun && (
            <div className="od-rib-grid">
              <div className="od-rib-sunrow">
                <span style={{ left: `${(sun.sunrise / 1440) * 100}%` }}>Sunrise {clockLabel(sun.sunrise)}</span>
                <span style={{ left: `${(sun.sunset / 1440) * 100}%` }}>Sunset {clockLabel(sun.sunset)}</span>
              </div>
            </div>
          )}
        </div>
      </div>
      {readoutBox}
    </section>
  );
}

/** The readout bubble under the ribbon (lib/dayTimeline `readout`). */
export function Readout({ ro, now = Date.now() }) {
  const caret = ro.caret === null ? 'calc(var(--od-rib-lead) / 2)' : `calc(var(--od-rib-lead) + (100% - var(--od-rib-lead)) * ${ro.caret.toFixed(4)})`;
  return (
    <div className="od-readout" role="status" aria-live="polite">
      <span className="od-readout-caret" aria-hidden="true" style={{ left: caret }} />
      <p className="od-readout-title">{ro.title}{ro.sub && <span className="od-readout-sub"> · {ro.sub}</span>}</p>
      {ro.lines.map(c => (
        <div key={c.key} className="od-readout-line">
          <span className="od-readout-time">{c.enteredMin < 0 ? `${periodParts(c.enteredAt, now)?.period} ${fmtETClock(c.enteredAt)}` : fmtETClock(c.enteredAt)}</span>
          <span className="od-plate">{c.plate}</span>
          <span className={`od-who is-${c.kind}`}><span className={`od-glyph is-${c.glyph}`}><CarGlyph glyph={c.glyph} /></span>{c.who}</span>
        </div>
      ))}
      {ro.empty && <p className="od-muted">{ro.emptyText}</p>}
      {ro.resText && <p className="od-muted od-readout-res"><CarGlyph glyph="house" size={18} />{ro.resText}</p>}
    </div>
  );
}

export default DayRibbon;
