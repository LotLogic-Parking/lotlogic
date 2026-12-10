// Parking problems inbox: the pure half (src/lib/serviceRequests.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUS_FILTERS, ageLabel, applyChange, emptyLine, handledLine, listFrom, listPath,
  mailtoHref, newestFirst, openCountFrom, photoPath, problemsEnabledFrom, spansProperties, telHref, whoLine,
} from '../src/lib/serviceRequests.js';
import { STRINGS } from '../src/shared/aptFlow.js';
import { bottomNavItems } from '../src/lib/propertyPage.js';
import { KNOWN_TAB_IDS } from '../src/lib/features.js';

const req = (id, extra = {}) => ({
  id, reference_id: `SR-${id}`, property_id: 'p1', property_name: 'Mayfield', name: 'Dana Ortiz',
  unit: '204', phone: '(704) 555-0123', email: 'dana@example.com', description: 'Line one\nLine two',
  status: 'open', created_at: '2026-12-08T23:00:00Z', handled_at: null, handled_by: null, ...extra,
});

test('listFrom: the contract body, and anything else is an empty inbox', () => {
  const body = { requests: [req('a'), req('b', { status: 'handled' })], open_count: 7 };
  assert.deepEqual(listFrom(body).requests.map(r => r.id), ['a', 'b']);
  assert.equal(listFrom(body).openCount, 7);
  for (const bad of [null, undefined, 'Not Found', { detail: 'Not Found' }, { requests: 'x' }]) {
    assert.deepEqual(listFrom(bad), { requests: [], openCount: 0 });
  }
  assert.equal(openCountFrom({ requests: [req('a'), req('b', { status: 'handled' })] }), 1);
});

test('listPath: the status filter and an optional property; never an owner or partner id', () => {
  assert.equal(listPath('open'), '/service-requests?status=open');
  assert.equal(listPath('handled', 'p-1'), '/service-requests?status=handled&property_id=p-1');
  assert.equal(listPath('bogus'), '/service-requests?status=open');
  assert.doesNotMatch(listPath('all', 'x'), /owner_id|partner_id/);
  assert.deepEqual(STATUS_FILTERS.map(f => f.label), ['Open', 'Handled']);
});

test('spansProperties / newestFirst', () => {
  assert.equal(spansProperties([req('a'), req('b')]), false);
  assert.equal(spansProperties([req('a'), req('b', { property_id: 'p2' })]), true);
  const sorted = newestFirst([req('old', { created_at: '2026-12-01T00:00:00Z' }), req('new')]);
  assert.deepEqual(sorted.map(r => r.id), ['new', 'old']);
});

test('applyChange: a handled report leaves Open, stays in Handled', () => {
  const list = [req('a'), req('b')];
  const handled = { ...req('a'), status: 'handled', handled_by: 'Dana' };
  assert.deepEqual(applyChange(list, handled, 'open').map(r => r.id), ['b']);
  assert.equal(applyChange(list, handled, 'all')[0].status, 'handled');
  assert.equal(applyChange(list, null, 'open'), list);
});

test('tel / mailto links', () => {
  assert.equal(telHref('(704) 555-0123'), 'tel:7045550123');
  assert.equal(telHref('+1 704-555-0123'), 'tel:+17045550123');
  assert.equal(telHref(''), null);
  assert.equal(telHref('none'), null);
  assert.equal(mailtoHref('dana@example.com'), 'mailto:dana@example.com');
  assert.equal(mailtoHref('not an email'), null);
});

test('words on the card', () => {
  const now = Date.parse('2026-12-09T00:00:00Z');
  assert.equal(ageLabel('2026-12-08T23:59:40Z', now), 'just now');
  assert.equal(ageLabel('2026-12-08T23:48:00Z', now), '12 min ago');
  assert.equal(ageLabel('2026-12-08T21:00:00Z', now), '3 h ago');
  assert.equal(ageLabel('2026-12-07T00:00:00Z', now), '2 days ago');
  assert.equal(ageLabel(null, now), '');
  assert.equal(whoLine(req('a')), 'Unit 204 · Dana Ortiz');
  assert.equal(whoLine(req('a', { unit: 'Unit 5', name: '' })), 'Unit 5');
  assert.equal(handledLine(req('a')), '');
  assert.match(handledLine(req('a', { status: 'handled', handled_by: 'Dana', handled_at: '2026-12-08T23:40:00Z' })), /^Handled by Dana · Tue, Dec 8, 6:40 PM$|^Handled by Dana · Tue Dec 8, 6:40 PM$/);
  assert.equal(handledLine(req('a', { status: 'handled' })), 'Handled');
  assert.match(emptyLine('open'), /No open parking problems/);
});

test('the tab is a known deep-link target, and the phone bar opens it where the app has it', () => {
  assert.ok(KNOWN_TAB_IDS.includes('problems'));
  const partner = bottomNavItems({ canGoBack: true, appTabs: ['lots', 'requests', 'lookup', 'activity', 'problems', 'account'] });
  assert.deepEqual(partner.map(i => i.label), ['Properties', 'Requests', 'Parking problems', 'Account']);
  assert.deepEqual(partner.find(i => i.id === 'problems').to, { nav: 'problems' });
  assert.equal(bottomNavItems({ appTabs: ['lots', 'account'] }).some(i => i.id === 'problems'), false);
});

test('problemsEnabledFrom: the server flag, or open reports; never a failed read', () => {
  assert.equal(problemsEnabledFrom({ requests: [], open_count: 0, enabled: true }), true);
  assert.equal(problemsEnabledFrom({ requests: [], open_count: 2, enabled: false }), true);
  assert.equal(problemsEnabledFrom({ requests: [], open_count: 0, enabled: false }), false);
  assert.equal(problemsEnabledFrom({ requests: [], open_count: 0 }), false);
  assert.equal(problemsEnabledFrom(undefined), false);
});

test('photoPath: the scoped proxy only when the report has a photo', () => {
  assert.equal(photoPath(req('a b', { has_photo: true })), '/service-requests/a%20b/photo');
  assert.equal(photoPath(req('a', { has_photo: false })), null);
  assert.equal(photoPath(req('a')), null);              // a report from before photos
  assert.equal(photoPath(null), null);
});

test('the report form asks for a photo of the car, in the naming rule', () => {
  const P = STRINGS.en.problem;
  assert.equal(P.photoLabel, 'Photo of the car');
  assert.match(P.photoHint, /license plate/);
  for (const k of ['photo', 'photoType', 'photoSize', 'photoUpload']) assert.ok(P.errors[k], k);
  assert.match(P.notResident, /parking pass/);
  assert.match(P.contactHint, /parking pass/);
  const all = [P.photoLabel, P.photoHint, P.uploading, P.notResident, P.contactHint, ...Object.values(P.errors)].join(' ');
  assert.doesNotMatch(all, /\b(resident|visitor|permanent|temporary|guest|driver)s?\b/i);
});
