// Tests for frontend/src/lib/propertyPage.js - the simplified property page (LotLogic and the tow company).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTENTION_PREVIEW, CAR_STATUS_TEXT, LOTLOGIC_TABS, PLACE_TITLES, PP_TABS, allowedView, attentionShown, bottomNavItems, buildAttention, buildHistory,
  carLineFor, checkVerdict, headerLine, historyViewsFor, moreItemsFor, nowChips, nowViewsFor, pageModeFor, pagePolls, reviewEvents, reviewPlates, stuckPlates,
  requestsBadgeKey, reviewLabel, viewForSection, whenLabel,
} from '../src/lib/propertyPage.js';

const NOW = Date.parse('2026-11-29T20:45:00Z'); // Sun 3:45 PM in Charlotte
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const later = (min) => new Date(NOW + min * 60000).toISOString();

const car = (plate, minutesHere, pass = null, extra = {}) => ({
  session_id: `s-${plate}`, plate, minutes_here: minutesHere, entered_at: ago(minutesHere), pass,
  entry_photo_url: `https://photos.test/${plate}.jpg`, camera_name: 'Entrance camera', ...extra,
});
const shortTerm = (minutesLeft, unit = '305') => ({ kind: 'short_term', status: 'active', unit, until: later(minutesLeft), minutes_left: minutesLeft });
const longTerm = (unit, status = 'approved') => ({ kind: 'long_term', status, unit });

const BANNED = /\b(residents?|visitors?|guests?|permanent|temporary|drivers?|cameras?)\b|\$/i;

test('pageModeFor: which login gets which page (docs/property-page.md "Who gets which page")', () => {
  // The leasing office (owner, not a platform admin): Today / Vehicles.
  assert.equal(pageModeFor({ propertyType: 'apartment', isOwner: true }), 'office');
  // Stevenson's: the classic page for every owner session, the platform admin's included.
  assert.equal(pageModeFor({ propertyType: 'apartment', isOwner: true, classic: true }), 'classic');
  assert.equal(pageModeFor({ propertyType: 'apartment', isOwner: true, platformAdmin: true, classic: true }), 'classic');
  // A platform admin at an apartment (Gabe, 2026-11-30: "Office screen is our page"): the office's
  // Today / Vehicles with LotLogic's places behind More.
  assert.equal(pageModeFor({ propertyType: 'apartment', isOwner: true, platformAdmin: true }), 'lotlogic');
  // The tow company, and "View as Partner" (the session's role is 'partner': isOwner and platformAdmin false).
  assert.equal(pageModeFor({ propertyType: 'apartment', isOwner: false }), 'simple');
  assert.equal(pageModeFor({ propertyType: 'apartment', isOwner: false, platformAdmin: false }), 'simple');
  assert.equal(pageModeFor({ propertyType: 'apartment', isOwner: false, classic: true }), 'simple');
  assert.equal(pageModeFor({ propertyType: 'truck_plaza', isOwner: true, platformAdmin: true }), 'plaza');
  assert.equal(pageModeFor({ propertyType: 'truck_plaza', isOwner: false }), 'plaza');
});

test('tabs, views and the More menu, per role', () => {
  assert.deepEqual(PP_TABS.map(t => [t.label, t.short]), [['On the property now', 'Now'], ['Parking passes', 'Passes'], ['History', 'History']]);
  assert.deepEqual(nowViewsFor({}).map(v => v.id), ['cards', 'list']);
  assert.deepEqual(nowViewsFor({ isPartner: true }).map(v => v.id), ['cards', 'lotstatus', 'list']);
  assert.deepEqual(historyViewsFor({}).map(v => v.id), ['activity', 'visits']);
  assert.deepEqual(historyViewsFor({ isPartner: true }).map(v => v.id), ['activity']);
  assert.deepEqual(moreItemsFor({ isOwner: true }).map(i => i.id), ['requests', 'review', 'stuck']);
  assert.deepEqual(moreItemsFor({ isPartner: true }).map(i => i.id), ['requests']);
});

test('LotLogic\'s screen: Today | Vehicles, and More holds five places, none of them cameras', () => {
  assert.deepEqual(LOTLOGIC_TABS, ['today', 'vehicles']);
  const items = moreItemsFor({ lotlogic: true, isOwner: true });
  assert.deepEqual(items.map(i => [i.id, i.label]), [
    ['settings', 'Settings'],
    ['requests', 'Requests'],
    ['passes', 'Parking passes'],
    ['history', 'History'],
    ['boots', 'Request enforcement'],
  ]);
  for (const i of items) {
    assert.doesNotMatch(`${i.id} ${i.label}`, /camera/i);
    assert.doesNotMatch(i.label, BANNED);
    assert.equal(PLACE_TITLES[i.id], i.label, i.id);
  }
  // The simplified page's More does not change.
  assert.deepEqual(moreItemsFor({ isOwner: true }).map(i => i.id), ['requests', 'review', 'stuck']);
});

test('viewForSection on LotLogic\'s screen: old sections and deep links land on Today, Vehicles or a place', () => {
  const L = { lotlogic: true };
  assert.deepEqual(viewForSection('now', L), { view: 'today' });
  assert.deepEqual(viewForSection('today', L), { view: 'today' });
  assert.deepEqual(viewForSection('passes', L), { view: 'vehicles' });
  assert.deepEqual(viewForSection('live', L), { view: 'vehicles' });
  assert.deepEqual(viewForSection('log', L), { view: 'passes' });
  assert.deepEqual(viewForSection('history', L), { view: 'history', sub: 'activity' });
  assert.deepEqual(viewForSection('traffic', L), { view: 'history', sub: 'visits' });
  assert.deepEqual(viewForSection('requests', L), { view: 'requests' });
  // Plate reads to check and Tow notices not sent are off LotLogic's More: old links open Today.
  assert.deepEqual(viewForSection('review', L), { view: 'today' });
  assert.deepEqual(viewForSection('stuck', L), { view: 'today' });
  assert.deepEqual(viewForSection('boots', L), { view: 'boots' });
  // Settings has no camera setup here: a link to the old Cameras chip opens Settings.
  for (const s of ['all', 'qr', 'settings', 'cameras']) assert.deepEqual(viewForSection(s, L), { view: 'settings' }, s);
  assert.equal(viewForSection('lotstatus', L), null);
  assert.equal(viewForSection('nope', L), null);
  // Without the flag, the simplified page's map is unchanged.
  assert.deepEqual(viewForSection('passes'), { view: 'now', sub: 'list' });
  assert.equal(viewForSection('boots'), null);
});

test('allowedView on LotLogic\'s screen: Today, Vehicles and the More places; anything else is Today', () => {
  const L = { lotlogic: true, isOwner: true };
  for (const v of ['today', 'vehicles', 'settings', 'requests', 'passes', 'boots']) {
    assert.deepEqual(allowedView({ view: v }, L), { view: v }, v);
  }
  for (const v of ['review', 'stuck']) assert.deepEqual(allowedView({ view: v }, L), { view: 'today' }, v);
  assert.deepEqual(allowedView({ view: 'history', sub: 'visits' }, L), { view: 'history', sub: 'visits' });
  assert.deepEqual(allowedView({ view: 'history', sub: 'nope' }, L), { view: 'history', sub: 'activity' });
  assert.deepEqual(allowedView({ view: 'requests', request: 'r1' }, L), { view: 'requests', request: 'r1' });
  for (const v of ['now', 'cameras', 'nope']) assert.deepEqual(allowedView({ view: v }, L), { view: 'today' }, v);
  assert.deepEqual(allowedView(null, L), { view: 'today' });
});

test('a strip mall: Do not tow list where the others have Parking passes, on LotLogic\'s screen only', () => {
  const L = { lotlogic: true, isOwner: true };
  assert.deepEqual(moreItemsFor({ ...L, stripMall: true }).map(i => [i.id, i.label]), [
    ['settings', 'Settings'],
    ['requests', 'Requests'],
    ['dnt', 'Do not tow list'],
    ['history', 'History'],
    ['boots', 'Request enforcement'],
  ]);
  assert.deepEqual(moreItemsFor({ ...L, stripMall: true, cameras: true }).map(i => i.id).slice(-2), ['boots', 'cameras']);
  assert.deepEqual(allowedView({ view: 'dnt' }, { ...L, stripMall: true }), { view: 'dnt' });
  assert.deepEqual(allowedView({ view: 'passes' }, { ...L, stripMall: true }), { view: 'today' });
  assert.deepEqual(allowedView({ view: 'dnt' }, L), { view: 'today' });
  assert.ok(!moreItemsFor(L).some(i => i.id === 'dnt'));
});

test('Live cameras: a LotLogic place only where the property has cameras this login may watch', () => {
  const L = { lotlogic: true, isOwner: true };
  assert.deepEqual(allowedView({ view: 'cameras' }, { ...L, cameras: true }), { view: 'cameras' });
  assert.deepEqual(allowedView({ view: 'cameras' }, L), { view: 'today' });
  assert.deepEqual(moreItemsFor({ ...L, cameras: true }).map(i => i.id).at(-1), 'cameras');
  assert.equal(moreItemsFor({ ...L, cameras: true }).at(-1).label, 'Live cameras');
  assert.ok(!moreItemsFor(L).some(i => i.id === 'cameras'));
  assert.ok(!moreItemsFor({ isOwner: true, cameras: true }).some(i => i.id === 'cameras'), 'never on the office screen');
});

test('viewForSection: every old section lands somewhere', () => {
  for (const s of ['passes', 'all', 'log', 'requests', 'lotstatus', 'live', 'traffic', 'qr', 'cameras', 'today', 'history', 'settings']) {
    assert.ok(viewForSection(s), s);
  }
  assert.deepEqual(viewForSection('passes'), { view: 'now', sub: 'list' });
  assert.deepEqual(viewForSection('live'), { view: 'now', sub: 'list' });
  assert.deepEqual(viewForSection('log'), { view: 'passes' });
  assert.deepEqual(viewForSection('traffic'), { view: 'history', sub: 'visits' });
  assert.deepEqual(viewForSection('all'), { view: 'settings' });
  assert.equal(viewForSection('nope'), null);
});

test('allowedView: the tow company never lands on LotLogic\'s review lists', () => {
  assert.deepEqual(allowedView({ view: 'review' }, { isPartner: true }), { view: 'now', sub: 'cards' });
  assert.deepEqual(allowedView({ view: 'stuck' }, { isPartner: true }), { view: 'now', sub: 'cards' });
  assert.deepEqual(allowedView({ view: 'settings' }, { isPartner: true }), { view: 'settings' });   // its button was always there
  assert.deepEqual(allowedView({ view: 'settings' }, { isOwner: true }), { view: 'settings' });
  assert.deepEqual(allowedView({ view: 'history', sub: 'visits' }, { isPartner: true }), { view: 'history', sub: 'activity' });
  assert.deepEqual(allowedView({ view: 'now', sub: 'lotstatus' }, { isOwner: true }), { view: 'now', sub: 'cards' });
  assert.deepEqual(allowedView({ view: 'now', sub: 'lotstatus' }, { isPartner: true }), { view: 'now', sub: 'lotstatus' });
  assert.deepEqual(allowedView(null), { view: 'now', sub: 'cards' });
});

test('headerLine: address · tow company · units, leaving out what is not known', () => {
  assert.equal(headerLine({ address: '14801 Statesville Rd', towName: 'N Style Towing', units: 45 }), '14801 Statesville Rd · N Style Towing · 45 units');
  assert.equal(headerLine({ address: '1 Main St', units: 1 }), '1 Main St · 1 unit');
  assert.equal(headerLine({ towName: 'NMLD Towing', units: null }), 'NMLD Towing');
  assert.equal(headerLine({}), '');
});

test('checkVerdict drops the office\'s "approve or deny it below"', () => {
  const found = { verdict: 'pending', row: { plate_text: 'KJR2210', unit_number: '214', kind: 'resident' }, hold: null, here: null };
  const v = checkVerdict(found, 'Norman Lofts');
  assert.equal(v.word, 'Waiting for approval');
  assert.doesNotMatch(v.detail, /above/);
  assert.equal(checkVerdict(null), null);
  assert.equal(checkVerdict({ verdict: 'not_registered' }, 'Norman Lofts').word, 'Not registered');
});

test('cards: status words and lines for LotLogic, with no "for you"', () => {
  assert.equal(CAR_STATUS_TEXT.wait, 'Waiting for approval');
  assert.equal(carLineFor(car('KJR2210', 20, longTerm('214', 'pending')), NOW), 'Unit 214 · waiting for approval');
  assert.equal(carLineFor(car('GMB1192', 20, shortTerm(45)), NOW), 'Pass ends 4:30 PM · Unit 305');
  assert.deepEqual(nowChips({ all: 5, none: 2, soon: 1, wait: 0, pass: 2 }).map(c => c.label), ['All', 'No pass', 'Ends soon', 'Parking pass']);
  assert.deepEqual(nowChips({ all: 1, none: 0, soon: 0, wait: 1, pass: 0 }).map(c => c.key), ['all', 'none', 'soon', 'wait', 'pass']);
});

test('buildAttention merges every source, most urgent first, one row per thing', () => {
  const rows = buildAttention({
    now: NOW,
    bootsTab: true,
    boots: [
      { id: 'b1', plate: 'PNX4821', status: 'pending', expires_at: later(147) },
      { id: 'b2', plate: 'OLD1111', status: 'pending', expires_at: ago(5) },   // past its deadline: gone
      { id: 'b3', plate: 'DONE222', status: 'approved', expires_at: later(60) },
    ],
    cars: [
      car('PNX4821', 47),                    // has a boot request: listed once, as the boot request
      car('TRK5530', 14),
      car('GMB1192', 120, shortTerm(45)),
      car('CX58546', 300, longTerm('112')),
    ],
    permits: [
      { kind: 'resident', key: 'resident:1', id: 1, status: 'pending', plate_text: 'KJR2210', unit_number: '214', created_at: ago(90) },
      { kind: 'resident', key: 'resident:2', id: 2, status: 'approved', plate_text: 'CX58546', unit_number: '112', created_at: ago(9000) },
    ],
    requests: [
      { id: 'r1', kind: 'tow', status: 'active', plate: 'HXT4410', ref: 'T-2052', created_at: ago(330) },
      { id: 'r2', kind: 'hold', status: 'active', plate: 'HLD1234', ref: 'H-2051', created_at: ago(60), expires_at: later(135) },
      { id: 'r3', kind: 'tow', status: 'fulfilled', plate: 'GONE123', created_at: ago(30) },
    ],
    stuck: [{ id: 'v1', plate_text: 'STK9090', created_at: ago(200) }],
    events: [
      { id: 'e1', plate_text: 'GMB11?2', match_status: 'low_confidence', created_at: ago(85), camera_id: 'c1' },
      { id: 'e2', plate_text: 'GMB11?2', match_status: 'low_confidence', created_at: ago(84), camera_id: 'c1' },
      { id: 'e3', plate_text: 'OK12345', match_status: 'matched', created_at: ago(10) },
    ],
  });
  assert.deepEqual(rows.map(r => [r.kind, r.plate]), [
    ['boot', 'PNX4821'],
    ['nopass', 'TRK5530'],
    ['stuck', 'STK9090'],
    ['tow', 'HXT4410'],
    ['registration', 'KJR2210'],
    ['soon', 'GMB1192'],
    ['review', 'GMB11?2'],
    ['hold', 'HLD1234'],
  ]);
  assert.deepEqual(rows.map(r => r.tone), ['boot', 'red', 'red', 'red', 'blue', 'amber', 'blue', 'gray']);
  const by = Object.fromEntries(rows.map(r => [r.kind, r]));
  assert.equal(by.boot.text, 'boot request waiting · expires 6:12 PM');
  assert.deepEqual(by.boot.target, { nav: 'enforcement' });
  assert.equal(by.nopass.text, 'no parking pass · 1 m to register · here 14 m');
  assert.equal(by.soon.text, 'pass ends 4:30 PM');
  assert.equal(by.tow.text, 'tow requested 10:15 AM · T-2052');
  assert.deepEqual(by.tow.target, { view: 'requests', request: 'r1' });
  assert.equal(by.hold.text, 'on hold until 6:00 PM · H-2051');
  assert.equal(by.registration.text, 'waiting for approval · Unit 214');
  assert.deepEqual(by.registration.target, { view: 'passes', segment: 'pending', q: 'KJR2210' });
  assert.equal(by.review.text, 'unclear read · seen 2:21 PM');
  assert.equal(by.stuck.text, 'tow notice not sent to the tow company');
  for (const r of rows) assert.doesNotMatch(`${r.text} ${r.action}`, BANNED, r.text);
});

test('buildAttention: a boot request without the Boots tab opens the car; nothing loaded adds nothing', () => {
  const rows = buildAttention({ now: NOW, boots: [{ id: 'b1', plate: 'PNX4821', status: 'pending', expires_at: later(30) }] });
  assert.equal(rows[0].action, 'See the car');
  assert.deepEqual(rows[0].target, { view: 'now', sub: 'cards', filter: 'none', q: 'PNX4821' });
  assert.deepEqual(buildAttention({ now: NOW }), []);
  assert.deepEqual(buildAttention({ now: NOW, boots: null, cars: null, permits: null, requests: null, stuck: null, events: null }), []);
});

test('buildAttention: a car on an active hold is listed once, as the hold, never as "no parking pass"', () => {
  const rows = buildAttention({
    now: NOW,
    cars: [car('ABC123', 180), car('ABC 124', 30), car('XPD0001', 60)],
    requests: [
      { id: 'h1', kind: 'hold', status: 'active', plate: 'ABC123', ref: 'H-3001', created_at: ago(200), expires_at: later(135) },
      { id: 'h2', kind: 'hold', status: 'active', plate_text: 'abc-124', created_at: ago(40) },               // no end time: still a hold
      { id: 'h3', kind: 'hold', status: 'active', plate: 'XPD0001', created_at: ago(300), expires_at: ago(10) }, // ran out: the car is uncovered
    ],
  });
  assert.deepEqual(rows.map(r => [r.kind, r.plate]), [
    ['nopass', 'XPD0001'],
    ['hold', 'XPD0001'],
    ['hold', 'ABC123'],
    ['hold', 'abc-124'],
  ]);
  assert.equal(rows.filter(r => r.kind === 'nopass').length, 1);
  assert.ok(!rows.some(r => r.kind === 'nopass' && /ABC ?12[34]/.test(r.plate)));
  assert.equal(rows.find(r => r.plate === 'ABC123').text, 'on hold until 6:00 PM · H-3001');
});

test('the car the boot team was sent to, and a pass that ended with the car still here', () => {
  const rows = buildAttention({ now: NOW, cars: [car('KMD4821', 95, null, { dispatched: true }), car('END0001', 200, shortTerm(-30))] });
  const text = Object.fromEntries(rows.map(r => [r.plate, r.text]));
  assert.match(text.END0001, /^parking pass ended · here 3 h 20 m$/);
  assert.ok(text.KMD4821);
});

test('attentionShown: the first few, then "See all N"', () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ key: String(i) }));
  assert.equal(ATTENTION_PREVIEW, 4);
  assert.deepEqual(attentionShown(rows), { rows: rows.slice(0, 4), more: 'See all 6' });
  assert.deepEqual(attentionShown(rows, true), { rows, more: null });
  assert.deepEqual(attentionShown(rows.slice(0, 3)), { rows: rows.slice(0, 3), more: null });
  assert.deepEqual(attentionShown(null), { rows: [], more: null });
});

test('reviewEvents and their labels never say camera', () => {
  const ev = reviewEvents([
    { id: 1, match_status: 'matched', created_at: ago(1) },
    { id: 2, match_status: 'camera_suspended', created_at: ago(5) },
    { id: 3, match_status: 'low_confidence', created_at: ago(2) },
  ]);
  assert.deepEqual(ev.map(e => e.id), [3, 2]);
  for (const s of ['low_confidence', 'review_needed', 'camera_suspended', 'overstay', 'whatever_else']) assert.doesNotMatch(reviewLabel(s), BANNED);
});

test('whenLabel: today, yesterday, else the weekday and date (Charlotte time)', () => {
  assert.equal(whenLabel(ago(74), NOW), 'Today 2:31 PM');
  assert.equal(whenLabel(ago(60 * 24), NOW), 'Yesterday 3:45 PM');
  assert.equal(whenLabel(ago(60 * 24 * 3), NOW), 'Thu Nov 26 3:45 PM');
  assert.equal(whenLabel(null, NOW), '');
});

test('buildHistory: one line per visit and direction, passes and requests, newest first', () => {
  const rows = buildHistory({
    now: NOW,
    events: [
      { id: 'a1', plate_text: 'TRK5530', event_type: 'entry', match_status: 'unmatched', session_id: 's1', created_at: ago(14), camera_id: 'c1' },
      { id: 'a2', plate_text: 'TRK5530', event_type: 'entry', match_status: 'unmatched', session_id: 's1', created_at: ago(13) },
      { id: 'a3', plate_text: 'CX58546', event_type: 'entry', match_status: 'resident', session_id: 's2', created_at: ago(120) },
      { id: 'a4', plate_text: 'CX58546', event_type: 'exit', match_status: 'resident', session_id: 's2', created_at: ago(30) },
      { id: 'a5', plate_text: 'NOISE11', event_type: 'entry', match_status: 'dedup_suppressed', created_at: ago(5) },
    ],
    permits: [
      { kind: 'resident', key: 'resident:1', status: 'pending', plate_text: 'KJR2210', unit_number: '214', created_at: ago(151) },
      { kind: 'guest', key: 'guest:2', status: 'expired', plate_text: 'VQA9021', host_unit: '118', created_at: ago(60 * 30), valid_until: ago(60 * 18 + 45) },
    ],
    requests: [{ id: 'r1', kind: 'tow', plate: 'HXT4410', ref: 'T-2052', created_at: ago(393) }],
  });
  assert.deepEqual(rows.map(r => [r.when, r.plate, r.what]), [
    ['Today 3:31 PM', 'TRK5530', 'Came in, no parking pass'],
    ['Today 3:15 PM', 'CX58546', 'Left'],
    ['Today 1:45 PM', 'CX58546', 'Came in, parking pass'],
    ['Today 1:14 PM', 'KJR2210', 'Long-term parking pass sent for approval (Unit 214)'],
    ['Today 9:12 AM', 'HXT4410', 'Tow requested · T-2052'],
    ['Yesterday 9:00 PM', 'VQA9021', 'Parking pass ended'],
    ['Yesterday 9:45 AM', 'VQA9021', 'Parking pass sent for approval (Unit 118)'],
  ]);
  for (const r of rows) assert.doesNotMatch(r.what, BANNED);
  assert.deepEqual(buildHistory({ now: NOW }), []);
});

test('bottomNavItems: Properties · Requests · Boots · Account, only where the login has them', () => {
  const admin = bottomNavItems({ canGoBack: true, appTabs: ['lots', 'money', 'admin', 'enforcement', 'account'] });
  assert.deepEqual(admin.map(i => i.label), ['Properties', 'Requests', 'Boots', 'Account']);
  assert.deepEqual(admin.map(i => i.current), [true, false, false, false]);
  assert.deepEqual(admin.find(i => i.id === 'boots').to, { nav: 'enforcement' });
  // A login without the app's Requests tab (LotLogic): Requests is this property's, and lit while it is open.
  assert.deepEqual(admin.find(i => i.id === 'requests').to, { view: 'requests' });
  assert.deepEqual(bottomNavItems({ canGoBack: true, appTabs: ['lots', 'account'], current: 'requests' }).map(i => i.current), [false, true, false]);
  // The tow company has the app's Requests tab, whose badge the bar carries (every property, the confirm
  // cards, the join requests): Requests opens that tab, so the count and the list it opens agree.
  const partner = bottomNavItems({ canGoBack: true, appTabs: ['lots', 'requests', 'lookup', 'activity', 'account'], current: 'requests' });
  assert.deepEqual(partner.map(i => i.label), ['Properties', 'Requests', 'Account']);
  assert.deepEqual(partner.find(i => i.id === 'requests').to, { nav: 'requests' });
  // This property's Requests place is not the app's Requests: the bar keeps Properties lit there.
  assert.deepEqual(partner.map(i => i.current), [true, false, false]);
  assert.deepEqual(bottomNavItems({}).map(i => i.label), ['Requests']);
  assert.deepEqual(bottomNavItems({}).find(i => i.id === 'requests').to, { view: 'requests' });
});

test('requestsBadgeKey: changes exactly when what the app\'s Requests badge counts changes', () => {
  const tow = { id: 't1', kind: 'tow', status: 'active' };
  const photo = { id: 'p1', kind: 'photo' };
  const hold = { id: 'h1', kind: 'hold', status: 'active' };
  const base = requestsBadgeKey([tow, photo, hold]);
  assert.equal(requestsBadgeKey([photo, hold, tow]), base);                         // order does not matter
  assert.equal(requestsBadgeKey([tow, photo]), base);                               // holds are not counted
  assert.equal(requestsBadgeKey([tow, photo, hold, { id: 'h2', kind: 'hold' }]), base);
  assert.notEqual(requestsBadgeKey([tow]), base);                                   // a photo fulfilled
  assert.notEqual(requestsBadgeKey([tow, photo, { id: 't2', kind: 'tow' }]), base); // a tow placed
  assert.notEqual(requestsBadgeKey([{ ...tow, status: 'fulfilled' }, photo]), base);
  assert.equal(requestsBadgeKey(null), requestsBadgeKey([]));
});

test('pagePolls: the page stops a read while the open view reads it itself and hands it up', () => {
  const all = { presence: true, permits: true, requests: true };
  assert.deepEqual(pagePolls({ view: 'now', sub: 'cards' }), all);
  assert.deepEqual(pagePolls({ view: 'now', sub: 'lotstatus' }), all);
  assert.deepEqual(pagePolls({ view: 'history', sub: 'activity' }), all);
  assert.deepEqual(pagePolls({ view: 'settings' }), all);
  // Now › List polls the cars on the property every 30 s (PassesTab / LiveTab).
  assert.deepEqual(pagePolls({ view: 'now', sub: 'list' }), { ...all, presence: false });
  // Parking passes: the approval queue reads and polls the passes.
  assert.deepEqual(pagePolls({ view: 'passes' }), { ...all, permits: false });
  // ... unless the property has no pass flow and the upsell shows instead.
  assert.deepEqual(pagePolls({ view: 'passes' }, { passesQueue: false }), all);
  // Requests polls its own list every 30 s.
  assert.deepEqual(pagePolls({ view: 'requests' }), { ...all, requests: false });
  assert.deepEqual(pagePolls(null), all);
});

test('pagePolls on LotLogic\'s screen: Today and Vehicles read the cars, pauses and boot requests themselves', () => {
  const L = { lotlogic: true };
  const base = { presence: false, boots: false, pauses: false };
  assert.deepEqual(pagePolls({ view: 'today' }, L), { ...base, permits: false, requests: true });
  assert.deepEqual(pagePolls({ view: 'vehicles' }, L), { ...base, permits: false, requests: true });
  assert.deepEqual(pagePolls({ view: 'settings' }, L), { ...base, permits: false, requests: true });
  // History lists the passes sent and answered: the page reads them there.
  assert.deepEqual(pagePolls({ view: 'history', sub: 'activity' }, L), { ...base, permits: true, requests: true });
  // Requests reads its own list (and hands it up for More's count).
  assert.deepEqual(pagePolls({ view: 'requests' }, L), { ...base, permits: false, requests: false });
});

test('plate reads and stuck tow notices: one unit (plates), one set, for Needs attention, More and the place', () => {
  // 12 plates to check (more than the old page's 10), one of them read three times.
  const events = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, plate_text: `RVW${1000 + i}`, match_status: 'low_confidence', created_at: ago(10 + i * 7) })),
    { id: 'e0b', plate_text: 'RVW1000', match_status: 'review_needed', created_at: ago(200) },
    { id: 'e0c', plate_text: 'rvw-1000', match_status: 'overstay', created_at: ago(300) },
    { id: 'ok', plate_text: 'OK12345', match_status: 'matched', created_at: ago(1) },
  ];
  const reads = reviewPlates(events);
  assert.equal(reads.length, 12);
  assert.equal(reads[0].id, 'e0');                                       // the newest read of each plate
  assert.deepEqual(reads.map(e => e.id), reads.slice().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).map(e => e.id));
  // 30 notices (more than the old page's 25) for 27 plates.
  const stuck = [
    ...Array.from({ length: 27 }, (_, i) => ({ id: `v${i}`, plate_text: `STK${2000 + i}`, created_at: ago(30 + i * 11) })),
    { id: 'v0b', plate_text: 'STK2000', created_at: ago(900) },
    { id: 'v1b', plate_text: 'STK2001', created_at: ago(950) },
    { id: 'v1c', plate_text: 'STK 2001', created_at: ago(990) },
  ];
  const notices = stuckPlates(stuck);
  assert.equal(notices.length, 27);
  assert.deepEqual(notices.slice(0, 2).map(v => v.id), ['v0', 'v1']);

  const rows = buildAttention({ now: NOW, events, stuck });
  const review = rows.filter(r => r.kind === 'review');
  const stuckRows = rows.filter(r => r.kind === 'stuck');
  assert.equal(review.length, reads.length);                             // the More count is reads.length
  assert.equal(stuckRows.length, notices.length);                        // the More count is notices.length
  // Every row's plate is in the list its row opens.
  assert.deepEqual(new Set(review.map(r => r.plate)), new Set(reads.map(e => e.plate_text)));
  assert.deepEqual(new Set(stuckRows.map(r => r.plate)), new Set(notices.map(v => v.plate_text)));
  assert.deepEqual(reviewPlates(null), []);
  assert.deepEqual(stuckPlates(undefined), []);
});
