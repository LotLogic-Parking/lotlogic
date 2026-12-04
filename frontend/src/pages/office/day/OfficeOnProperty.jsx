import React, { useEffect, useMemo, useRef, useState } from 'react';
import { asOfLine } from '../../../lib/lotStatus.js';
import { PASSES_COPY } from '../../../lib/passes.js';
import { clockLabel } from '../../../lib/dayParts.js';
import { daylightStops } from '../../../lib/sunTimes.js';
import { countWord, words } from '../../../lib/carIdentity.js';
import { allCars, chips as dayChips, hereCapHit, hereTotal } from '../../../lib/dayTimeline.js';
import {
  axis, counterText, flatOrder, hereHeadline, residentsHiddenText, residentsToggleLabel, sections,
} from '../../../lib/onProperty.js';
import { statusOf } from '../../../lib/carStory.js';
import { FilterBar, NoMatch, useTip } from './FilterBar.jsx';
import { AxisHeader, StayList } from './StayRows.jsx';
import { shadeGradient } from './DayRibbon.jsx';
import { BootBanner, scrollToId } from './OfficeTodayDay.jsx';
import { CarPanel } from './CarPanel.jsx';
import { CarSheet, usePhone } from './CarSheet.jsx';
import { CarGlyph, Chevron } from './Glyphs.jsx';

// ── On Property (spec 2026-12-02 §5; mockup R5, the owner's pick) ──
//
// Replaces Vehicles. Who is here now: "20 cars on the property", the
// filters ("Visitors" by default), then the visitors on one shared clock from
// yesterday 6 PM to now (a bar from arrival to Now, the boxed time here,
// "Longest here | Newest first"), then the residents, quiet and grey, the
// first 5 and "Show all". The same car panel as Today, inline after the
// picked car's section (a full-screen sheet on a phone). At a property with
// no camera there is no one to show here: one muted line and the registered
// vehicles (the page passes them), never the word camera on LotLogic's screen.

export function OfficeOnProperty({
  day, now, property, audience = 'office', sun, picked, onPick, canRequest, canManage,
  onHold, onAskPhoto, onRequestTow, onOpenPass, noCameraList = null, cameras, onSeeOtherBoot,
}) {
  const W = words();
  const phone = usePhone();
  const [filter, setFilter] = useState('visitors');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('longest');
  const [resAll, setResAll] = useState(false);
  const [sheetKey, setSheetKey] = useState(null);
  const [tipOff, gotIt] = useTip('od.tip.here');

  const presence = day.presence;
  const cars = useMemo(() => allCars(presence, now, { audience }).filter(c => c.here), [presence, now, audience]);
  const sec = useMemo(() => sections(cars, { filter, q, resAll, sort }), [cars, filter, q, resAll, sort]);
  const flat = flatOrder(sec);
  const ax = useMemo(() => axis(now), [now]);
  const shade = sun?.today ? shadeGradient(daylightStops(ax.start, ax.end, [sun.yesterday, sun.today]), 'var(--od-night-2)', 'transparent') : '';
  const bandShade = sun?.today ? shadeGradient(daylightStops(ax.start, ax.end, [sun.yesterday, sun.today]), 'var(--od-night-band)', 'var(--od-card)') : '';
  const ctx = { boots: day.boots || [], requests: day.requests || [], now, tab: 'here', audience };
  const statusFor = (c) => statusOf(c, ctx);
  const head = hereHeadline(cars);
  // The backend cuts `on_property` at 200 rows; the title uses its full count.
  const total = hereTotal(presence);
  const hereCapped = hereCapHit(presence);
  if (hereCapped) head.title = countWord(total, 'car on the property', 'cars on the property');
  const pickedCar = picked ? cars.find(c => c.key === picked.key) || null : null;
  const shownPicked = pickedCar && flat.some(c => c.key === pickedCar.key) ? pickedCar : null;
  // A property with no camera is never read (useOfficeDay): the page's
  // features answer until a payload says otherwise.
  const hasCameras = typeof presence?.has_cameras === 'boolean' ? presence.has_cameras : cameras !== false;
  // After a pick, bring the panel into view (desktop) and, from Previous /
  // Next, give it the focus so the keyboard does not fall back to the page.
  const focusPanel = useRef(false);
  useEffect(() => {
    if (phone || !shownPicked) return;
    scrollToId('od-here-panel');
    if (focusPanel.current) { focusPanel.current = false; try { document.getElementById('od-panel-plate')?.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }, [shownPicked?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (car) => { onPick(car); gotIt(); if (phone) setSheetKey(car.key); };
  const panelProps = (car) => ({
    car, flat, counter: counterText(car, sec, sort), onPick: (c) => { focusPanel.current = true; pick(c); }, now, day, property, audience,
    canRequest, canManage, onHold, onAskPhoto, onRequestTow, onOpenPass,
  });
  const panel = !phone && shownPicked ? <div id="od-here-panel"><CarPanel {...panelProps(shownPicked)} headingId="od-panel-plate" /></div> : null;
  const sheetCar = phone && sheetKey ? cars.find(c => c.key === sheetKey) || null : null;
  const noMatch = !!q.trim() && sec.visitors.length === 0 && sec.residents.length === 0;
  const visCount = cars.filter(c => !c.resident).length;

  let body;
  if (!hasCameras) {
    body = (
      <>
        <p className="ls-note">{PASSES_COPY.not_set_up}</p>
        {noCameraList && <div className="ot-nocam">{noCameraList}</div>}
      </>
    );
  } else if (!presence && day.presenceFailed) {
    body = (
      <div className="pq-empty pq-empty--error">
        <p>Couldn't load who is on the property. This is not "nobody is here".</p>
        <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={day.loadPresence}>Retry</button>
      </div>
    );
  } else if (!presence) {
    body = <div className="od-skel" aria-hidden="true"><span className="ot-skel" /><span className="ot-skel" /></div>;
  } else {
    body = (
      <>
        <FilterBar
          chips={dayChips(cars, { everyoneCount: true })} filter={filter} onFilter={(k) => { setFilter(k); }}
          q={q} onQuery={setQ} idPrefix="od-here"
          tip={tipOff ? '' : `${W.many} come first. The longer the bar, the longer the car has been here. Pick a car to see what happened and what you can do.`}
          onTipOff={gotIt}
        />
        {noMatch ? <NoMatch q={q} onClear={() => { setQ(''); setFilter('visitors'); }} /> : (
          <>
            <section className="od-sec" aria-labelledby="od-vis-h">
              <div className="od-sec-head">
                <div className="od-sec-id">
                  <div className="od-sec-title">
                    <h2 id="od-vis-h" className="od-h2">{W.many}</h2>
                    <span className="od-sec-count">{countWord(visCount, 'here now', 'here now')}</span>
                  </div>
                  <p className="od-sec-note">
                    One clock from yesterday 6 PM to now. Each bar starts when the car came in.
                    {sun?.today ? ` Shaded hours are night: sunset ${clockLabel(sun.today.sunset)}, sunrise ${clockLabel(sun.today.sunrise)}.` : ''}
                  </p>
                </div>
                <div className="od-seg" role="group" aria-label="Sort the cars">
                  {[['longest', 'Longest here'], ['newest', 'Newest first']].map(([id, label]) => (
                    <button key={id} type="button" aria-pressed={sort === id} onClick={() => setSort(id)}>{label}</button>
                  ))}
                </div>
              </div>
              <div className="od-stays-scroll">
                <div className="od-stays-wrap">
                  <AxisHeader ax={ax} shade={bandShade} />
                  <StayList cars={sec.visitors} ax={ax} now={now} shade={shade} statusFor={statusFor} pickedKey={shownPicked?.key} onPick={pick}
                    empty={filter === 'none' && !q.trim() ? `Every ${W.low} here has a parking pass.` : `No ${W.lows} match.`} />
                </div>
              </div>
            </section>
            {panel && !shownPicked.resident && panel}

            {sec.residentsHidden ? (
              <div className="od-tip">
                <p className="od-tip-res"><CarGlyph glyph="house" size={18} />{residentsHiddenText(sec)}</p>
                <button type="button" className="od-btn is-soft" onClick={() => setFilter('all')}>Show everyone</button>
              </div>
            ) : (
              <section className="od-sec is-quiet" aria-labelledby="od-res-h">
                <div className="od-sec-title">
                  <h2 id="od-res-h" className="od-h2 is-quiet"><CarGlyph glyph="house" size={20} />Residents</h2>
                  <span className="od-sec-count">{countWord(sec.residentsTotal, 'here now', 'here now')}</span>
                  <span className="od-sec-note">Registered to a unit. Pick one to manage it.</span>
                </div>
                <div className="od-stays-scroll">
                  <div className="od-stays-wrap">
                    <AxisHeader ax={ax} shade={bandShade} />
                    <StayList cars={sec.residents} ax={ax} now={now} shade={shade} statusFor={statusFor} pickedKey={shownPicked?.key} onPick={pick} quiet empty="No residents match." />
                  </div>
                </div>
                {sec.toggle && (
                  <div className="od-sec-foot">
                    <button type="button" className="od-link" aria-expanded={resAll} onClick={() => setResAll(v => !v)}>
                      {residentsToggleLabel(sec, resAll)}<Chevron dir={resAll ? 'up' : 'down'} />
                    </button>
                  </div>
                )}
              </section>
            )}
            {panel && shownPicked.resident && panel}
          </>
        )}
        <p className="od-asof">
          <span data-testid="passes-asof">{presence?.as_of ? asOfLine(presence.as_of) : ''}</span>
          {presence?.as_of && <span aria-hidden="true"> · </span>}
          <button type="button" className="od-link" onClick={day.refresh}>{day.presenceLoading ? 'Refreshing…' : 'Refresh'}</button>
        </p>
      </>
    );
  }

  return (
    <section className="od od-here" aria-label="On Property" data-testid="office-on-property">
      <section className="od-summary" aria-label="On the property now">
        <h1 className="od-h1">{presence && hasCameras ? head.title : 'On Property'}</h1>
        {presence && hasCameras && <BootBanner boots={day.boots} cars={cars} now={now} audience={audience} onSee={(car) => pick(car)} onSeeOther={onSeeOtherBoot} />}
        {presence && hasCameras && <p className="od-counts"><strong>{head.lead}</strong> · {head.tail}</p>}
        {presence && hasCameras && hereCapped && <p className="od-muted">{`Showing the first ${presence.on_property.length} of ${total} cars to come in. The newest are not listed.`}</p>}
      </section>
      {presence && day.presenceFailed && (
        <div className="pq-banner" role="status">
          Couldn't refresh. What's shown may be out of date.
          <button type="button" className="pq-btn pq-btn--quiet pq-btn--small" onClick={day.loadPresence}>Retry</button>
        </div>
      )}
      {body}
      {sheetCar && <CarSheet {...panelProps(sheetCar)} onClose={() => setSheetKey(null)} />}
    </section>
  );
}

export default OfficeOnProperty;
