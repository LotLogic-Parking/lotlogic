// Tests for frontend/src/lib/dumpsterGroups.js - the pure half of the Dumpster
// section (spec 2026-11-25-dumpster-clips, plan Task 5): clips grouped under
// Charlotte (America/New_York) days, never UTC days.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DUMPSTER_EMPTY, clipDuration, clipTime, groupClipsByEtDay } from '../src/lib/dumpsterGroups.js';

// 10:00 AM ET on Wed Nov 25 2026.
const NOW = new Date('2026-11-25T15:00:00Z');
const clip = (id, started_at, extra = {}) => ({ id, started_at, duration_s: 35, bytes: 6_000_000, camera_name: 'Dumpster camera', ...extra });

test('labels: Today, Yesterday, then "Mon Nov 23" style, newest first', () => {
  const groups = groupClipsByEtDay([
    clip('a', '2026-11-23T18:00:00Z'),  // Mon Nov 23, 1:00 PM ET
    clip('b', '2026-11-25T14:10:00Z'),  // today, 9:10 AM ET
    clip('c', '2026-11-24T22:00:00Z'),  // yesterday, 5:00 PM ET
    clip('d', '2026-11-25T14:50:00Z'),  // today, 9:50 AM ET
  ], NOW);
  assert.deepEqual(groups.map(g => g.label), ['Today', 'Yesterday', 'Mon Nov 23']);
  assert.deepEqual(groups.map(g => g.clips.map(c => c.id)), [['d', 'b'], ['c'], ['a']]);
});

test('a clip at 23:59:50 ET (04:59:50 UTC the next day) is under its ET day', () => {
  const groups = groupClipsByEtDay([
    clip('late', '2026-11-25T04:59:50Z'),  // Tue Nov 24, 11:59:50 PM ET
    clip('early', '2026-11-25T05:00:10Z'), // Wed Nov 25, 12:00:10 AM ET
  ], NOW);
  assert.deepEqual(groups.map(g => [g.label, g.clips.map(c => c.id)]), [['Today', ['early']], ['Yesterday', ['late']]]);
});

test('the 23:59:50 ET clip keeps its ET date in the "Tue Nov 24" label once it is older than Yesterday', () => {
  // Nov 24 2026 is a Tuesday; the UTC date of the same instant would say Wed Nov 25.
  const later = new Date('2026-11-26T15:00:00Z'); // Thu Nov 26, 10:00 AM ET
  const groups = groupClipsByEtDay([clip('late', '2026-11-25T04:59:50Z')], later);
  assert.deepEqual(groups.map(g => g.label), ['Tue Nov 24']);
});

test('the plan\'s instant: with now = 2026-11-25T15:00:00Z, 04:59:50Z lands under the ET day before', () => {
  // Same instant as the plan names; today is Wed Nov 25 ET, so Tue Nov 24 is
  // Yesterday - the UTC date (Nov 25) would have said Today.
  const groups = groupClipsByEtDay([clip('late', '2026-11-25T04:59:50Z')], NOW);
  assert.equal(groups[0].label, 'Yesterday');
  assert.notEqual(groups[0].label, 'Today');
});

test('Yesterday across the fall-back day (a 25-hour day in Charlotte)', () => {
  // Mon Nov 2 2026, 12:30 AM ET; DST ended at 2 AM on Sun Nov 1.
  const now = new Date('2026-11-02T05:30:00Z');
  const groups = groupClipsByEtDay([clip('sun', '2026-11-01T04:30:00Z')], now); // Sun Nov 1, 12:30 AM EDT
  assert.deepEqual(groups.map(g => g.label), ['Yesterday']);
});

test('order: newest first across days and inside a day, whatever order they arrive in', () => {
  const groups = groupClipsByEtDay([
    clip('x1', '2026-11-20T12:00:00Z'),
    clip('x3', '2026-11-25T13:00:00Z'),
    clip('x2', '2026-11-25T12:00:00Z'),
  ], NOW);
  assert.deepEqual(groups.flatMap(g => g.clips.map(c => c.id)), ['x3', 'x2', 'x1']);
});

test('empty, missing or unreadable input gives no groups; a clip with no time is dropped', () => {
  assert.deepEqual(groupClipsByEtDay([], NOW), []);
  assert.deepEqual(groupClipsByEtDay(null, NOW), []);
  assert.deepEqual(groupClipsByEtDay([clip('bad', 'not a date')], NOW), []);
});

test('clipTime: Charlotte time, "2:14 PM"', () => {
  assert.equal(clipTime('2026-11-25T19:14:00Z'), '2:14 PM');
  assert.equal(clipTime('2026-11-25T04:59:50Z'), '11:59 PM');
  assert.equal(clipTime(null), '');
});

test('clipDuration: "0:35", minutes and seconds, numbers or numeric strings', () => {
  assert.equal(clipDuration(35), '0:35');
  assert.equal(clipDuration('35.4'), '0:35');
  assert.equal(clipDuration(5), '0:05');
  assert.equal(clipDuration(95), '1:35');
  assert.equal(clipDuration(3725), '1:02:05');
  assert.equal(clipDuration(null), '');
  assert.equal(clipDuration(-1), '');
});

test('the empty-state copy is the spec\'s, word for word', () => {
  assert.equal(DUMPSTER_EMPTY, 'No dumpster activity yet. Clips appear here a few minutes after someone is in front of the dumpster camera.');
});
