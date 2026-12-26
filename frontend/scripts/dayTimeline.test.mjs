// Tests for frontend/src/lib/dayTimeline.js - Today's ribbon and the day in periods.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXITS_CAP, allCars, capHit, chips, countsLine, dayCars, earlierName, emptyPeriodLine, fitsFilter, flatOrder, headline, hereAt,
  hereCapHit, hereTotal, laterWord, periodCounts, periodGroups, readout, residentsLine, ribbonHours, stillToCome,
} from '../src/lib/dayTimeline.js';

const NOW = Date.parse('2026-12-01T23:37:00Z'); // Tue 6:37 PM in Charlotte
const NOW_MIN = 18 * 60 + 37;
const at = (h, m = 0) => new Date(Date.parse('2026-12-01T05:00:00Z') + (h * 60 + m) * 60000).toISOString();
const res = (unit) => ({ kind: 'long_term', status: 'approved', unit });
const pass = (unit, untilIso) => ({ kind: 'short_term', status: 'active', unit, until: untilIso });
const here = (plate, enteredIso, p = null) => ({ session_id: `s-${plate}`, plate, entered_at: enteredIso, minutes_here: Math.floor((NOW - Date.parse(enteredIso)) / 60000), pass: p, camera_name: 'Gate camera' });
const gone = (plate, enteredIso, exitedIso, p = null) => ({ session_id: `s-${plate}`, plate, entered_at: enteredIso, exited_at: exitedIso, pass: p });

const presence = {
  on_property: [
    here('JHV6706', at(-1, 16)),                              // yesterday 11:16 PM, no pass
    here('MCJ8789', at(6, 58)),                               // morning, no pass
    here('KCR5203', at(14, 5), pass('4916', at(37, 47))),     // afternoon, pass until tomorrow
    here('MEX9047', at(15, 19), pass('4930', at(21, 12))),    // afternoon, pass ends 9:12 PM tonight
    here('LBK5175', at(8, 10), res('4920')),                  // morning resident
    here('TPB1194', at(-3, 0), res('4901')),                  // yesterday resident still here
  ],
  recent_exits: [
    gone('RZT4410', at(14, 11), at(16, 20), pass('4909', at(17, 0))),
    gone('SKT6127', at(13, 5), at(15, 50), res('4932')),
    gone('OLD1111', at(-5, 0), at(2, 0)),                     // came in yesterday, left today: not the day's
  ],
  as_of: new Date(NOW).toISOString(),
};

test('dayCars: came in today, or still here from before midnight', () => {
  const cars = dayCars(presence, NOW);
  assert.deepEqual(cars.map(c => c.plate), ['TPB1194', 'JHV6706', 'MCJ8789', 'LBK5175', 'SKT6127', 'KCR5203', 'RZT4410', 'MEX9047']);
  assert.equal(allCars(presence, NOW).length, 9);
});

test('capHit at 20 cars that left', () => {
  assert.equal(EXITS_CAP, 20);
  assert.equal(capHit(presence), false);
  assert.equal(capHit({ recent_exits: Array.from({ length: 20 }, () => ({})) }), true);
  assert.equal(capHit(null), false);
});

test('filters: visitors, no parking pass (here only), everyone', () => {
  const cars = dayCars(presence, NOW);
  assert.equal(cars.filter(c => fitsFilter(c, 'visitors')).length, 5);
  assert.deepEqual(cars.filter(c => fitsFilter(c, 'none')).map(c => c.plate), ['JHV6706', 'MCJ8789']);
  assert.equal(cars.filter(c => fitsFilter(c, 'all')).length, 8);
  assert.deepEqual(chips(cars).map(c => c.label), ['Visitors 5', 'No parking pass 2', 'Everyone']);
  assert.equal(chips(cars, { everyoneCount: true })[2].label, 'Everyone 8');
});

test('headline and counts put visitors first', () => {
  const cars = dayCars(presence, NOW);
  assert.equal(headline(cars), '2 visitors have no parking pass.');
  assert.equal(headline(cars.filter(c => c.kind !== 'nopass')), 'Every visitor has a parking pass.');
  assert.equal(headline(cars.filter(c => c.plate !== 'JHV6706')), '1 visitor has no parking pass.');
  assert.deepEqual(countsLine(cars), { lead: '4 visitors came in', tail: '2 residents' });  // TPB1194 came in yesterday
});

test('periodGroups: Yesterday when a car is still here from it, then each part of the day begun', () => {
  const groups = periodGroups(dayCars(presence, NOW), NOW_MIN);
  assert.deepEqual(groups.map(g => g.period.key), ['yesterday', 'overnight', 'morning', 'afternoon', 'evening']);
  assert.deepEqual(groups.map(g => g.current), [false, false, false, false, true]);
  const morning = groups.find(g => g.period.key === 'morning');
  assert.deepEqual(morning.visitors.map(c => c.plate), ['MCJ8789']);
  assert.deepEqual(morning.residents.map(c => c.plate), ['LBK5175']);
  // At 9 AM only overnight and morning have begun.
  assert.deepEqual(periodGroups([], 540).map(g => g.period.key), ['overnight', 'morning']);
});

test('period headings and the folded residents line', () => {
  const groups = periodGroups(dayCars(presence, NOW), NOW_MIN);
  const y = groups[0];
  const aft = groups.find(g => g.period.key === 'afternoon');
  assert.deepEqual(periodCounts(y), { lead: '1 visitor still here', tail: '' });
  assert.deepEqual(periodCounts(aft), { lead: '3 visitors came in', tail: '1 resident' });
  assert.equal(residentsLine(aft), '1 resident came in · 1 left');
  // Capped: cars that left may be missing, so only the cars still here are counted.
  assert.equal(residentsLine(aft, { capped: true }), '0 residents still here');
  assert.deepEqual(periodCounts(aft, { capped: true }), { lead: '2 visitors still here', tail: '' });
  assert.equal(emptyPeriodLine(groups.find(g => g.period.key === 'overnight'), { capped: true }), 'No visitors still here came in overnight.');
  assert.equal(residentsLine(aft, { q: '4932' }), '1 resident matches');
  const over = groups.find(g => g.period.key === 'overnight');
  assert.equal(emptyPeriodLine(over), 'No visitors came in overnight.');
  assert.equal(emptyPeriodLine(y), 'No visitors from yesterday are still here.');
});

test('ribbonHours: visitors and residents by the hour they came in', () => {
  const hours = ribbonHours(dayCars(presence, NOW), NOW_MIN);
  assert.equal(hours.length, 24);
  assert.deepEqual(hours[6].visitors.map(c => c.plate), ['MCJ8789']);
  assert.deepEqual(hours[8].residents.map(c => c.plate), ['LBK5175']);
  assert.equal(hours[18].isNow, true);
  assert.equal(hours[19].later, true);
  assert.equal(hours[18].later, false);
  assert.equal(hours[13].label, '1 PM');
});

test('hereAt counts the cars on the property at an instant', () => {
  const all = allCars(presence, NOW);
  assert.equal(hereAt(all, Date.parse(at(16, 0))), 7);  // RZT4410 still here; SKT6127 and OLD1111 gone
  assert.equal(hereAt(all, NOW), 6);
});

test('readout: an hour, the current hour, a later hour, a period, yesterday', () => {
  const all = allCars(presence, NOW);
  const cars = dayCars(presence, NOW);
  const h14 = readout({ hour: 14 }, { cars, all, now: NOW });
  assert.equal(h14.title, 'Afternoon · 2 PM to 3 PM');
  assert.equal(h14.sub, '7 here at 3 PM');
  assert.deepEqual(h14.lines.map(c => c.plate), ['KCR5203', 'RZT4410']);
  assert.equal(readout({ hour: 14 }, { cars, all, now: NOW, capped: true }).sub, '');
  const h18 = readout({ hour: 18 }, { cars, all, now: NOW });
  assert.equal(h18.title, 'Evening · 6 PM to now');
  assert.equal(h18.sub, '6 here now');
  const h20 = readout({ hour: 20 }, { cars, all, now: NOW });
  assert.equal(h20.sub, 'Later today. It is 6:37 PM now.');
  assert.equal(h20.empty, false);
  const morning = readout({ period: 'morning' }, { cars, all, now: NOW });
  assert.equal(morning.title, 'Morning · 6 AM to 12 PM');
  assert.equal(morning.resText, '1 resident came in');
  const dflt = readout(null, { cars, all, now: NOW });
  assert.equal(dflt.title, 'Evening · 5 PM to now');
  assert.equal(dflt.empty, true);
  const y = readout({ period: 'yesterday' }, { cars, all, now: NOW });
  assert.equal(y.title, 'Yesterday · Monday, November 30');
  assert.equal(y.sub, '1 visitor still here');
  assert.equal(y.caret, null);
});

test('flatOrder: visitors that match (and the picked car), then open residents', () => {
  const groups = periodGroups(dayCars(presence, NOW), NOW_MIN);
  assert.deepEqual(flatOrder(groups, { filter: 'visitors' }).map(c => c.plate), ['JHV6706', 'MCJ8789', 'KCR5203', 'RZT4410', 'MEX9047']);
  assert.deepEqual(flatOrder(groups, { filter: 'none' }).map(c => c.plate), ['JHV6706', 'MCJ8789']);
  const picked = groups.find(g => g.period.key === 'afternoon').visitors[0].key;
  assert.deepEqual(flatOrder(groups, { filter: 'none', pickedKey: picked }).map(c => c.plate), ['JHV6706', 'MCJ8789', 'KCR5203']);
  assert.deepEqual(flatOrder(groups, { filter: 'all', open: () => true }).map(c => c.plate),
    ['JHV6706', 'TPB1194', 'MCJ8789', 'LBK5175', 'KCR5203', 'RZT4410', 'MEX9047', 'SKT6127']);
  assert.deepEqual(flatOrder(groups, { q: '4930' }).map(c => c.plate), ['MEX9047']);
});

test('stillToCome: the soonest parking pass ending later today', () => {
  const s = stillToCome(dayCars(presence, NOW), NOW);
  assert.equal(s.plate, 'MEX9047');
  assert.equal(s.text, 'Still to come tonight: at 9:12 PM the parking pass for MEX9047 ends.');
  assert.equal(stillToCome([], NOW), null);
});

test('nothing here ever carries a camera name', () => {
  const cars = dayCars(presence, NOW);
  const text = JSON.stringify([headline(cars), countsLine(cars), readout(null, { cars, all: allCars(presence, NOW), now: NOW }).title]);
  assert.doesNotMatch(text, /camera/i);
});

test('headline with no visitor here', () => {
  assert.equal(headline([]), 'No visitors on the property.');
  assert.equal(headline(dayCars(presence, NOW).filter(c => c.resident)), 'No visitors on the property.');
});

test('countsLine and readout when the exit cap is hit never say how many came in', () => {
  const cars = dayCars(presence, NOW);
  const all = allCars(presence, NOW);
  assert.deepEqual(countsLine(cars, { capped: true }), { lead: '4 visitors here now', tail: '2 residents' });
  const morning = readout({ period: 'morning' }, { cars, all, now: NOW, capped: true });
  assert.equal(morning.resText, '');
  const h16 = readout({ hour: 14 }, { cars, all, now: NOW, capped: true });
  assert.deepEqual(h16.lines.map(c => c.plate), ['KCR5203']);  // RZT4410 left
  assert.equal(readout({ hour: 13 }, { cars, all, now: NOW, capped: true }).emptyText, 'No visitors still here came in.');
});

test('hereTotal and hereCapHit use counts.on_property past the 200-row cap', () => {
  assert.equal(hereTotal(null), null);
  assert.equal(hereTotal(presence), 6);
  assert.equal(hereCapHit(presence), false);
  const capped = { ...presence, counts: { on_property: 240 } };
  assert.equal(hereTotal(capped), 240);
  assert.equal(hereCapHit(capped), true);
  // A stale count never undercounts the list.
  assert.equal(hereTotal({ ...presence, counts: { on_property: 2 } }), 6);
});

test('cars here from before yesterday: the group is Earlier, the readout names the oldest day', () => {
  const old = { ...presence, on_property: [...presence.on_property, here('OLD2222', at(-72, 0))] };  // Sat Nov 28
  const cars = dayCars(old, NOW);
  assert.equal(earlierName(dayCars(presence, NOW), NOW), 'Yesterday');
  assert.equal(earlierName(cars, NOW), 'Earlier');
  const g = periodGroups(cars, NOW_MIN, NOW)[0];
  assert.equal(g.period.key, 'yesterday');
  assert.equal(g.period.name, 'Earlier');
  assert.equal(emptyPeriodLine({ ...g, cars: [], visitors: [], residents: [] }), 'No visitors from before today are still here.');
  const y = readout({ period: 'yesterday' }, { cars, all: allCars(old, NOW), now: NOW });
  assert.equal(y.title, 'Earlier · since Saturday, November 28');
  assert.equal(y.sub, '2 visitors still here');
});

test('laterWord: tonight only in the evening', () => {
  assert.equal(laterWord(Date.parse(at(21, 12)), NOW), 'tonight');
  assert.equal(laterWord(Date.parse(at(15, 10)), Date.parse(at(14, 30))), 'today');
});
