import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fmtETClock, normalizePlate } from '../../../lib/holdTime.js';
import { addDays, clockMinutes, etYmd, longDay, periodOf, todayStartMs } from '../../../lib/dayParts.js';
import { daylightStops, sunForDay } from '../../../lib/sunTimes.js';
import { words } from '../../../lib/carIdentity.js';
import { pendingBootRequests, isPastDeadline } from '../../../lib/bootRequests.js';
import {
  allCars, capHit, chips as dayChips, countsLine, dayCars, earlierName, fitsQuery, flatOrder, headline, hereCapHit, hereTotal, periodGroups, readout, ribbonHours, stillToCome,
} from '../../../lib/dayTimeline.js';
import { statusOf } from '../../../lib/carStory.js';
import { DayRibbon, Readout, shadeGradient } from './DayRibbon.jsx';
import { DayPeriods } from './DayPeriods.jsx';
import { FilterBar, NoMatch, useTip } from './FilterBar.jsx';
import { CarPanel } from './CarPanel.jsx';
import { CarSheet, usePhone } from './CarSheet.jsx';

// ── Today's day (spec 2026-12-02 §3; mockup R5 "Today") ───────
// The top of Today: the date and the part of the day, the one loud answer
// ("3 visitors have no parking pass."), the boot request waiting (or that
// none is), visitors-first counts, then the day ribbon, the filters and the
// day in periods with the shared car panel. Data comes from the page's one
// loader (useOfficeDay), shared with On Property. OfficeToday renders this
// above the pause banners' tools and the registrations.

const reducedMotion = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};
export const scrollToId = (id) => {
  try { document.getElementById(id)?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' }); } catch { /* ignore */ }
};

/** The page's daylight for today (and yesterday, for On Property), from the property's coordinates. */
export function useSun(property, now) {
  const today = etYmd(now);
  return useMemo(() => ({
    today: sunForDay(property, today),
    yesterday: sunForDay(property, addDays(today, -1)),
  }), [property, today]);
}

export function BootBanner({ boots, cars, now, audience, onSee, onSeeOther }) {
  if (!Array.isArray(boots)) return null;
  const waiting = pendingBootRequests(boots).filter(r => !isPastDeadline(r, now));
  if (!waiting.length) return <p className="od-lede">No boot request is waiting for {audience === 'lotlogic' ? "the office's" : 'your'} answer.</p>;
  const req = waiting[0];
  const car = cars.find(c => c.here && normalizePlate(c.plate) === normalizePlate(req.plate)) || null;
  return (
    <div className="od-bootline">
      <span className="od-pill is-boot">Boot request</span>
      <span className="od-bootline-words">
        {req.plate} is waiting for {audience === 'lotlogic' ? "the office's" : 'your'} answer by {fmtETClock(req.expires_at)}.
        {waiting.length > 1 ? ` ${waiting.length - 1} more ${waiting.length === 2 ? 'is' : 'are'} waiting.` : ''}
      </span>
      {(car || onSeeOther) && <button type="button" className="od-link" onClick={() => (car ? onSee(car, req) : onSeeOther(req))}>See it</button>}
    </div>
  );
}

export function OfficeTodayDay({
  day, now, property, audience = 'office', sun, picked, onPick, canRequest, canManage,
  onHold, onAskPhoto, onRequestTow, onOpenPass, onSeeOtherBoot,
  // The page's search at the top of Today (OfficeToday's FindBar), when given.
  query, onQuery,
}) {
  const W = words();
  const phone = usePhone();
  const [filter, setFilter] = useState('visitors');
  const [ownQ, setOwnQ] = useState('');
  const controlled = typeof query === 'string' && typeof onQuery === 'function';
  const q = controlled ? query : ownQ;
  const setQ = controlled ? onQuery : setOwnQ;
  const [open, setOpen] = useState({});
  const [focus, setFocus] = useState({ hour: null, period: null });
  const [hover, setHover] = useState(null);
  const [sheetKey, setSheetKey] = useState(null);
  const [tipOff, gotIt] = useTip('od.tip.today');

  const presence = day.presence;
  const nowMin = clockMinutes(now);
  const all = useMemo(() => allCars(presence, now, { audience }), [presence, now, audience]);
  const cars = useMemo(() => dayCars(presence, now, { audience }), [presence, now, audience]);
  const groups = useMemo(() => periodGroups(cars, nowMin, now), [cars, nowMin, now]);
  const hours = useMemo(() => ribbonHours(cars, nowMin), [cars, nowMin]);
  // Cars that left may be missing (the 20-exit cap) or the newest cars here
  // may be (the 200-row cap): then no "came in" number is shown as fact.
  const hereCapped = hereCapHit(presence);
  const capped = capHit(presence) || hereCapped;
  const counts = countsLine(cars, { capped });
  const ctx = { boots: day.boots || [], requests: day.requests || [], now, tab: 'today', audience };
  const statusFor = (c) => statusOf(c, ctx);

  const isOpen = useCallback((key, n) => {
    if (q.trim()) return n > 0;
    if (open[key] !== undefined) return open[key];
    return filter === 'all';
  }, [q, open, filter]);
  const flat = useMemo(() => flatOrder(groups, { filter, q, open: (k) => isOpen(k, 1), pickedKey: picked?.key }), [groups, filter, q, isOpen, picked]);
  const pickedCar = picked ? cars.find(c => c.key === picked.key) || null : null;

  const pick = (car) => {
    onPick(car);
    gotIt();
    if (phone) setSheetKey(car.key);
  };
  const goPeriod = (key) => { setFocus({ hour: null, period: key }); gotIt(); scrollToId(`od-p-${key}`); };
  const goHour = (h) => { const k = periodOf(h * 60).key; setFocus({ hour: h, period: k }); gotIt(); scrollToId(`od-p-${k}`); };
  const goNow = () => { setFocus({ hour: null, period: null }); setHover(null); scrollToId(`od-p-${periodOf(nowMin).key}`); };

  const scope = hover === -1 ? { period: 'yesterday' }
    : Number.isInteger(hover) ? { hour: hover }
      : Number.isInteger(focus.hour) ? { hour: focus.hour }
        : focus.period ? { period: focus.period } : null;
  const ro = readout(scope, { cars, all, now, capped });
  const shade = sun?.today ? shadeGradient(daylightStops(todayStartMs(now), todayStartMs(now) + 86400000, [sun.today])) : '';

  const counterFor = (car) => {
    const i = flat.findIndex(c => c.key === car.key);
    const name = car.enteredMin < 0 ? earlierName(cars, now) : periodOf(car.enteredMin).name;
    return i >= 0 ? `${name} · car ${i + 1} of ${flat.length}` : name;
  };
  // From Previous / Next the panel may move to another period: bring it into
  // view and give its heading the focus so the keyboard is not dropped.
  const focusPanel = useRef(false);
  useEffect(() => {
    if (phone || !pickedCar || !focusPanel.current) return;
    focusPanel.current = false;
    try {
      const el = document.getElementById('od-panel-plate');
      el?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' });
      el?.focus({ preventScroll: true });
    } catch { /* ignore */ }
  }, [pickedCar?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const panelProps = (car) => ({
    car, flat, counter: counterFor(car), onPick: (c) => { focusPanel.current = true; pick(c); }, now, day, property, audience,
    canRequest, canManage, onHold, onAskPhoto, onRequestTow, onOpenPass,
  });
  const panelFor = (g) => {
    if (phone || !pickedCar || !g.cars.some(c => c.key === pickedCar.key)) return null;
    return { after: pickedCar.resident ? 'residents' : 'visitors', node: <CarPanel {...panelProps(pickedCar)} headingId="od-panel-plate" /> };
  };
  const sheetCar = phone && sheetKey ? cars.find(c => c.key === sheetKey) || null : null;
  const noMatch = !!q.trim() && !cars.some(c => fitsQuery(c, q));

  return (
    <div className="od od-today" data-testid="today-day">
      <section className="od-summary" aria-label="Today">
        <p className="od-dateline">{longDay(now)} · {periodOf(nowMin).name} · {fmtETClock(now)}</p>
        <h1 className="od-h1">{presence ? headline(cars) : 'Today'}</h1>
        <BootBanner boots={day.boots} cars={cars} now={now} audience={audience}
          onSee={(car) => { pick(car); setFocus({ hour: null, period: car.enteredMin < 0 ? 'yesterday' : periodOf(car.enteredMin).key }); scrollToId(`od-p-${car.enteredMin < 0 ? 'yesterday' : periodOf(car.enteredMin).key}`); }}
          onSeeOther={onSeeOtherBoot} />
        {presence && <p className="od-counts"><strong>{counts.lead}</strong> · {counts.tail}</p>}
        {presence && hereCapped && <p className="od-muted">{`Showing the first ${presence.on_property.length} of ${hereTotal(presence)} cars on the property. The newest are not listed.`}</p>}
      </section>

      {!presence && day.presenceFailed && (
        <div className="pq-empty pq-empty--error">
          <p>Couldn't load who is on the property. This is not "nobody is here".</p>
          <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={day.loadPresence}>Retry</button>
        </div>
      )}
      {!presence && !day.presenceFailed && <div className="od-skel" aria-hidden="true"><span className="ot-skel" /><span className="ot-skel" /></div>}

      {presence && (
        <>
          <DayRibbon
            cars={cars} hours={hours} groups={groups} nowMin={nowMin} now={now} sun={sun?.today} shade={shade}
            filter={filter} q={q} picked={pickedCar} focus={focus} capped={capped}
            onHover={setHover} onPickHour={goHour} onPickPeriod={goPeriod} onNow={goNow}
            readoutBox={<Readout ro={ro} now={now} />}
          />
          <FilterBar
            chips={dayChips(cars)} filter={filter} onFilter={(k) => { setFilter(k); setOpen({}); }}
            q={q} onQuery={setQ} idPrefix="od-today" showFind={!controlled}
            tip={tipOff ? '' : `${W.many} come first. Residents fold into one line under each part of the day; open it to see them. Pick an hour on the day to jump there.`}
            onTipOff={gotIt}
          />
          {noMatch ? (
            <NoMatch q={q} onClear={() => { setQ(''); setFilter('visitors'); }} />
          ) : (
            <DayPeriods
              groups={groups} now={now} sun={sun?.today} filter={filter} q={q}
              isOpen={isOpen} onToggle={(k, was) => setOpen(o => ({ ...o, [k]: !was }))}
              pickedKey={pickedCar?.key} onPick={pick} focusKey={focus.period}
              statusFor={statusFor} panelFor={panelFor} still={stillToCome(cars, now)} capped={capped}
            />
          )}
        </>
      )}
      {sheetCar && <CarSheet {...panelProps(sheetCar)} onClose={() => setSheetKey(null)} />}
    </div>
  );
}

export default OfficeTodayDay;
