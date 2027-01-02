import test from 'node:test';
import assert from 'node:assert/strict';
import { bootHeadline, bootPlate, bootsByDay, bootStatus, onCars, recordingCameras, stripMallOffice } from '../src/lib/stripMall.js';

const boot = (over) => ({ id: 'b', plate_text: 'KMD4821', plate_state: 'NC', state: 'on_car', placed_at: '2027-01-02T15:00:00Z', removed_at: null, ...over });

test('only the office of a strip mall gets the page', () => {
  assert.equal(stripMallOffice({ is_strip_mall: true }, { office: true }), true);
  assert.equal(stripMallOffice({ is_strip_mall: false }, { office: true }), false);
  assert.equal(stripMallOffice({ is_strip_mall: true }, { office: false }), false); // LotLogic and the tow company keep their pages
  assert.equal(stripMallOffice(undefined, { office: true }), false);
});

test('a boot reads as on the car, cleared to come off, or removed with its time (Eastern)', () => {
  assert.deepEqual(bootStatus(boot()), { label: 'On the car', tone: 'on' });
  assert.equal(bootStatus(boot({ state: 'released' })).label, 'Cleared to come off');
  assert.equal(bootStatus(boot({ state: 'removed', removed_at: '2027-01-02T21:12:00Z' })).label, 'Removed 4:12 PM');
  assert.equal(bootStatus(boot({ state: 'removed', removed_at: '2027-01-04T02:05:00Z' })).label, 'Removed Sun, Jan 3, 9:05 PM');
  assert.equal(bootStatus(boot({ state: 'removed' })).label, 'Removed');
});

test('the plate, and the headline counts boots still on cars', () => {
  assert.equal(bootPlate(boot()), 'KMD4821 (NC)');
  assert.equal(bootPlate(boot({ plate_state: null })), 'KMD4821');
  assert.equal(bootPlate(boot({ plate_text: null })), 'No plate read');
  const boots = [boot(), boot({ state: 'released' }), boot({ state: 'removed' })];
  assert.equal(onCars(boots).length, 2);
  assert.equal(bootHeadline(boots), '2 boots are on cars right now.');
  assert.equal(bootHeadline([boot()]), '1 boot is on a car right now.');
  assert.equal(bootHeadline([]), 'No boot is on a car right now.');
});

test('boots group by the Eastern day they were placed', () => {
  const days = bootsByDay([boot({ placed_at: '2027-01-03T03:00:00Z' }), boot({ placed_at: '2027-01-02T15:00:00Z' }), boot({ placed_at: '2027-01-02T02:00:00Z' }), boot({ placed_at: null })]);
  assert.deepEqual(days.map(d => [d.day, d.boots.length]), [['Sat, Jan 2', 2], ['Fri, Jan 1', 1], ['Date not recorded', 1]]);
});

test('which cameras the recordings came from', () => {
  const cams = [{ id: 'a', name: 'Main' }, { id: 'b', name: 'Dumpster' }];
  assert.deepEqual(recordingCameras([{ camera_id: 'b' }, { camera_id: 'b' }], cams), ['Dumpster']);
  assert.deepEqual(recordingCameras([], cams), []);
});
