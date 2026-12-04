// Tests for frontend/src/lib/carStory.js - the picked car's status, sentence, story and actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TIMELINE_CAP, actionCopy, actionsFor, answerWord, bootAnswerOutcome, bootDeadlineLine, bootSentLine, earlierLabel,
  earlierVisits, noActionsText, openRequestsFor, pendingBootFor, sentence, statusOf, storyRows,
} from '../src/lib/carStory.js';
import { toCar } from '../src/lib/carIdentity.js';

const NOW = Date.parse('2026-12-01T23:37:00Z'); // Tue 6:37 PM in Charlotte
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const later = (min) => new Date(NOW + min * 60000).toISOString();
const mk = (plate, min, pass = null, extra = {}) => toCar({ session_id: `s-${plate}`, plate, entered_at: ago(min), minutes_here: min, pass, camera_name: 'Gate camera', ...extra }, NOW);
const res = (unit, status = 'approved') => ({ id: 7, kind: 'long_term', status, unit });
const pass = (unit, leftMin, extra = {}) => ({ id: 9, kind: 'short_term', status: 'active', unit, until: later(leftMin), created_at: ago(210), ...extra });

const noPass = mk('JHV6706', 1161);
const visitor = mk('MEX9047', 198, pass('4930', 155));
const resident = mk('LBK5175', 300, res('4920'));
const left = toCar({ session_id: 's-RZT', plate: 'RZT4410', entered_at: ago(266), exited_at: ago(137), pass: pass('4909', -10) }, NOW, { here: false });

const bootPending = { id: 'b1', plate: 'JHV6706', status: 'pending', reason: 'no_pass', reason_label: 'No parking pass', notes: 'here since last night', requested_at: ago(154), expires_at: later(30) };
const bootDenied = { ...bootPending, id: 'b2', status: 'denied', decided_at: ago(126), decision_note: 'Sister of 4912', expires_at: ago(10) };

test('pendingBootFor and openRequestsFor match by plate', () => {
  assert.equal(pendingBootFor(noPass, [bootPending], NOW).id, 'b1');
  assert.equal(pendingBootFor(noPass, [{ ...bootPending, expires_at: ago(1) }], NOW), null);
  assert.equal(pendingBootFor(visitor, [bootPending], NOW), null);
  const open = openRequestsFor(noPass, [{ kind: 'hold', plate: 'jhv 6706', expires_at: later(600), created_at: ago(5) }], NOW);
  assert.equal(open.hold.kind, 'hold');
  assert.equal(open.tow, null);
  // A hold past its expires_at is over, even while the server still lists it.
  assert.equal(openRequestsFor(noPass, [{ kind: 'hold', plate: 'JHV6706', expires_at: ago(1), created_at: ago(65) }], NOW).hold, null);
  assert.equal(statusOf(noPass, { requests: [{ kind: 'hold', plate: 'JHV6706', expires_at: ago(1) }], now: NOW }).text.startsWith('On hold'), false);
});

test('statusOf, first match wins', () => {
  assert.equal(statusOf(left, { now: NOW }).text, 'Left 4:20 PM');
  assert.equal(statusOf(noPass, { requests: [{ kind: 'tow', plate: 'JHV6706', created_at: ago(7) }], boots: [bootPending], now: NOW }).text, 'Tow requested at 6:30 PM');
  assert.deepEqual(statusOf(noPass, { boots: [bootPending], now: NOW }), { text: 'Boot request · answer by 7:07 PM', tone: 'boot' });
  assert.equal(statusOf(noPass, { boots: [bootPending], now: NOW, audience: 'lotlogic' }).text, 'Boot request · the office answers by 7:07 PM');
  assert.equal(statusOf(noPass, { boots: [bootDenied], now: NOW }).text, 'You answered: Do not enforce');
  assert.equal(statusOf(noPass, { requests: [{ kind: 'hold', plate: 'JHV6706', expires_at: later(60) }], now: NOW }).text, 'On hold until 7:37 PM');
  assert.equal(statusOf(resident, { now: NOW, tab: 'here' }).text, '');
  assert.equal(statusOf(resident, { now: NOW, tab: 'today' }).text, 'Here 5 h 0 m');
  assert.equal(statusOf(mk('P1', 30, pass('1', 600, { status: 'pending' })), { now: NOW }).text, 'Waiting for you');
  assert.equal(statusOf(noPass, { requests: [{ kind: 'photo', plate: 'JHV6706' }], now: NOW, tab: 'here' }).text, 'Waiting for the photo you asked for');
  assert.equal(statusOf(noPass, { requests: [{ kind: 'photo', plate: 'JHV6706' }], now: NOW }).text, 'Photo asked for · here 19 h 21 m');
  assert.deepEqual(statusOf(mk('SOON1', 60, pass('1', 95)), { now: NOW }), { text: 'Parking pass ends in 1 h 35 m', tone: 'soon' });
  assert.equal(statusOf(visitor, { now: NOW }).text, 'Here 3 h 18 m'); // more than 2 h left: not "soon"
  assert.equal(statusOf(mk('NEW1', 5), { now: NOW }).text, '10 m to register');
  assert.equal(statusOf(mk('D1', 90, null, { dispatched: true }), { now: NOW }).text, 'Our boot team was sent');
  assert.equal(statusOf(noPass, { now: NOW }).text, 'No boot request yet');
  assert.equal(statusOf(mk('OK1', 30, pass('1', 600)), { now: NOW, tab: 'here' }).text, 'Nothing to do');
  assert.equal(statusOf(mk('OK1', 30, pass('1', 600)), { now: NOW, tab: 'today' }).text, 'Here 30 m');
});

test('sentence: when it came in, how long, and what is open', () => {
  assert.equal(sentence(noPass, { now: NOW, boots: [bootPending] }),
    'Came in yesterday at 11:16 PM and has been here 19 h 21 m without a parking pass. LotLogic sent a boot request at 4:03 PM and is waiting for your answer.');
  assert.equal(sentence(visitor, { now: NOW }), 'Came in at 3:19 PM and has been here 3 h 18 m. The parking pass ends at 9:12 PM, in 2 h 35 m.');
  assert.equal(sentence(resident, { now: NOW }), 'Came in at 1:37 PM and has been here 5 h 0 m. Registered to Unit 4920.');
  assert.equal(sentence(left, { now: NOW }), 'Came in at 2:11 PM and left at 4:20 PM, after 2 h 9 m.');
  assert.match(sentence(noPass, { now: NOW, requests: [{ kind: 'photo', plate: 'JHV6706', created_by: { type: 'owner' } }] }), /You asked for a photo\.$/);
  assert.match(sentence(mk('T1', 600, pass('1', 1200)), { now: NOW }), /ends tomorrow at /);
});

const events = [
  { at: ago(2), kind: 'check', detail: 'DO NOT TOW — parking pass', ref: null },
  { at: ago(60), kind: 'request_opened', detail: 'photo request P-1844 opened by Office', ref: 'P-1844' },
  { at: ago(198), kind: 'entered', detail: 'seen entering · Mayfield gate — entry (C)', ref: 's-MEX9047', photo_url: 'https://x/1.jpg' },
  { at: ago(205), kind: 'pass_filed', detail: 'short-term parking pass, 6 h', ref: null },
  { at: ago(3000), kind: 'exited', detail: 'seen leaving · Mayfield gate', ref: 'old-1' },
  { at: ago(3600), kind: 'entered', detail: 'seen entering · Mayfield gate', ref: 'old-1' },
];

test('storyRows: later, now, this visit\'s events newest first, never a camera, never a check', () => {
  const rows = storyRows(visitor, { events, now: NOW });
  assert.deepEqual(rows.map(r => r.kind), ['later', 'now', 'event', 'arrival', 'event']);
  assert.equal(rows[0].title, 'Still to come: the parking pass ends');
  assert.equal(rows[0].time, '9:12 PM');
  assert.equal(rows[1].title, 'Still here · 3 h 18 m');
  assert.equal(rows[1].detail, 'The parking pass ends in 2 h 35 m.');
  assert.equal(rows[2].title, 'You asked LotLogic for a photo');
  assert.equal(rows[2].detail, 'P-1844');
  assert.equal(rows[3].title, 'Came in · Visitor · Parking pass from Unit 4930 · until 9:12 PM');
  assert.equal(rows[3].period, 'Afternoon');
  assert.equal(rows[3].glyph, 'ticket');
  assert.equal(rows[4].title, 'Unit 4930 created a parking pass');
  const text = JSON.stringify(rows);
  assert.doesNotMatch(text, /camera|gate|DO NOT TOW|s-MEX9047/i);
});

test('storyRows: boot rows and the office\'s answer; LotLogic\'s screen says "The office"', () => {
  const rows = storyRows(noPass, { events: [], boots: [bootDenied], now: NOW });
  const titles = rows.map(r => r.title);
  assert.deepEqual(titles, ['Still here · 19 h 21 m', 'You answered: Do not enforce', 'LotLogic sent a boot request', 'Came in · Visitor · No parking pass']);
  assert.equal(rows[1].detail, 'Your note: “Sister of 4912”');
  assert.equal(rows[2].detail, '“No parking pass · here since last night”');
  assert.equal(rows[3].period, 'Yesterday');
  const ll = storyRows(noPass, { boots: [bootPending], now: NOW, audience: 'lotlogic' });
  assert.equal(ll[0].detail, 'Waiting for the office to answer the boot request.');
  assert.match(ll.find(r => r.kind === 'boot').detail, /Answer needed by 7:07 PM\./);
});

test('storyRows: a car that left ends with Left', () => {
  const rows = storyRows(left, { events: [], now: NOW });
  assert.deepEqual(rows.map(r => r.title), ['Left', 'Came in · Visitor · Parking pass from Unit 4909']);
  assert.equal(rows[0].detail, 'Here 2 h 9 m.');
});

test('earlierVisits: other sessions before this one; "first time" only when the timeline is complete', () => {
  const { visits, firstTime } = earlierVisits(visitor, events, NOW);
  assert.equal(visits.length, 1);
  assert.equal(visits[0].title, 'Earlier visit · Visitor');
  assert.equal(visits[0].period, 'Sun Nov 29');
  assert.match(visits[0].detail, /^Left /);
  assert.equal(firstTime, false);
  assert.equal(earlierVisits(visitor, [], NOW).firstTime, true);
  const full = Array.from({ length: TIMELINE_CAP }, (_, i) => ({ at: ago(i), kind: 'check' }));
  assert.equal(earlierVisits(visitor, full, NOW).firstTime, false);
  assert.equal(earlierLabel(2, false), 'Show 2 earlier visits');
  assert.equal(earlierLabel(1, false), 'Show 1 earlier visit');
  assert.equal(earlierLabel(1, true), 'Hide earlier visits');
});

test('actionsFor: only actions that exist, in order; the office has full control over a pass', () => {
  const all = { canRequest: true, canManage: true, hasPermitsRow: true, canOpenPass: true };
  assert.deepEqual(actionsFor(noPass, all), ['give', 'photo', 'hold', 'tow']);
  assert.deepEqual(actionsFor(noPass, { ...all, canRestore: true }), ['give', 'restore', 'photo', 'hold', 'tow']);
  assert.deepEqual(actionsFor(noPass, { ...all, hasPermitsRow: false, canRestore: true }), ['give', 'photo', 'hold', 'tow'], 'Restore needs the old registration');
  assert.deepEqual(actionsFor(noPass, { canRequest: true }), ['photo', 'hold', 'tow'], 'no Give without the right to manage');
  assert.deepEqual(actionsFor(visitor, all), ['extend', 'edit', 'end', 'hold', 'tow']);
  assert.deepEqual(actionsFor(visitor, { ...all, hasPermitsRow: false }), ['hold', 'tow']);
  assert.deepEqual(actionsFor(resident, all), ['reg', 'edit', 'vehicle', 'hold', 'tow', 'remove']);
  assert.deepEqual(actionsFor(mk('P1', 30, pass('1', 600, { status: 'pending' })), all), ['edit', 'hold', 'tow', 'open']);
  assert.equal(actionCopy('give').label, 'Give a parking pass');
  assert.equal(actionCopy('vehicle').label, 'Add another vehicle');
  assert.deepEqual(actionsFor(left, all), []);
  assert.deepEqual(actionsFor(noPass, {}), []);
  assert.deepEqual(actionsFor(resident, { hasPermitsRow: true }), ['reg']);
  assert.equal(actionCopy('pass'), null);
  assert.equal(actionCopy('tow', { towName: 'N Style Towing' }).line, 'LotLogic asks N Style Towing to take the car away.');
  assert.equal(actionCopy('tow').line, 'LotLogic asks the tow company to take the car away.');
  assert.equal(noActionsText(left), 'This visitor left at 4:20 PM. There is nothing to do.');
});

test('boot words: Enforce / Do not enforce, never Approve / Deny', () => {
  assert.equal(answerWord('approved'), 'Enforce');
  assert.equal(answerWord('denied'), 'Do not enforce');
  assert.equal(answerWord('pending'), '');
  assert.equal(bootAnswerOutcome('approve', { status: 'approved' }), 'You answered: Enforce. LotLogic boots this car.');
  assert.equal(bootAnswerOutcome('deny', { status: 'denied' }), 'You answered: Do not enforce. The car is left alone.');
  assert.equal(bootAnswerOutcome('approve', { status: 'denied', decided_via: 'email' }), 'Already answered by email: Do not enforce. The car is left alone.');
  assert.match(bootAnswerOutcome('approve', { status: 'cancelled', plate: 'JHV6706' }), /^Not booted: JHV6706/);
  assert.equal(bootSentLine(bootPending, NOW), 'LotLogic sent it in the afternoon, at 4:03 PM');
  assert.equal(bootDeadlineLine(bootPending, NOW), 'If you do nothing by 7:07 PM, the car is not booted.');
  assert.equal(bootDeadlineLine({ ...bootPending, expires_at: ago(1) }, NOW), 'Expired · the car will not be booted.');
  assert.doesNotMatch([bootAnswerOutcome('approve', {}), bootAnswerOutcome('deny', {})].join(' '), /approve|deny/i);
});
