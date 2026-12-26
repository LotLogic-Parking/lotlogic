// Tests for the Charge card half of frontend/src/agent/logic.js: the link that opens Square Point of Sale, what Square
// sends back, the card sheet's checks and the release the motorist signs (mirrors _shared/release.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agentCardReleaseText, AGENT_CARD_RELEASE_VERSION, cardMissing, PAY_PAGE, payPageFor, readSquareReturn, SQUARE_APP_ID, SQUARE_CALLBACK, squareChargeUrl,
} from '../src/agent/logic.js';

test('squareChargeUrl: iPhone opens square-commerce-v1 with the amount, card only, our app and callback', () => {
  const url = squareChargeUrl({ amountCents: 25000, note: 'Boot ABC123 boot_deployment:x', state: 'dep-1', android: false });
  assert.ok(url.startsWith('square-commerce-v1://payment/create?data='));
  const data = JSON.parse(decodeURIComponent(url.split('data=')[1]));
  assert.deepEqual(data, {
    amount_money: { amount: 25000, currency_code: 'USD' }, callback_url: SQUARE_CALLBACK, client_id: SQUARE_APP_ID, version: '1.3',
    notes: 'Boot ABC123 boot_deployment:x', state: 'dep-1', options: { supported_tender_types: ['CREDIT_CARD'], auto_return: true },
  });
});

test('squareChargeUrl: Android sends an intent with every required extra', () => {
  const url = squareChargeUrl({ amountCents: 7550, note: 'n', state: 'dep-1', android: true });
  assert.ok(url.startsWith('intent:#Intent;action=com.squareup.pos.action.CHARGE;package=com.squareup;'));
  assert.ok(url.endsWith(';end'));
  for (const part of [
    `S.com.squareup.pos.WEB_CALLBACK_URI=${encodeURIComponent(SQUARE_CALLBACK)}`, `S.com.squareup.pos.CLIENT_ID=${SQUARE_APP_ID}`,
    'S.com.squareup.pos.API_VERSION=v2.0', 'i.com.squareup.pos.TOTAL_AMOUNT=7550', 'S.com.squareup.pos.CURRENCY_CODE=USD',
    'S.com.squareup.pos.TENDER_TYPES=com.squareup.pos.TENDER_CARD', 'S.com.squareup.pos.REQUEST_METADATA=dep-1',
  ]) assert.ok(url.includes(part), part);
});

test('readSquareReturn: iPhone success, cancel and offline', () => {
  const ios = (d) => `?data=${encodeURIComponent(JSON.stringify(d))}`;
  assert.deepEqual(readSquareReturn(ios({ status: 'ok', transaction_id: 'T1', client_transaction_id: 'C1', state: 'dep-1' })),
    { ok: true, transactionId: 'T1', clientTransactionId: 'C1', state: 'dep-1' });
  const cancel = readSquareReturn(ios({ status: 'error', error_code: 'payment_canceled', state: 'dep-1' }));
  assert.equal(cancel.ok, false); assert.equal(cancel.error, 'payment_canceled'); assert.match(cancel.message, /Nothing was charged/);
  assert.deepEqual(readSquareReturn(ios({ status: 'ok', client_transaction_id: 'C1' })), { ok: true, transactionId: null, clientTransactionId: 'C1', state: null });
  assert.equal(readSquareReturn('?data=not-json').ok, false);
});

test('readSquareReturn: Android success and errors', () => {
  assert.deepEqual(readSquareReturn('?com.squareup.pos.SERVER_TRANSACTION_ID=T1&com.squareup.pos.CLIENT_TRANSACTION_ID=C1&com.squareup.pos.REQUEST_METADATA=dep-1'),
    { ok: true, transactionId: 'T1', clientTransactionId: 'C1', state: 'dep-1' });
  const e = readSquareReturn('?com.squareup.pos.ERROR_CODE=TRANSACTION_CANCELED&com.squareup.pos.REQUEST_METADATA=dep-1');
  assert.equal(e.ok, false); assert.equal(e.state, 'dep-1'); assert.match(e.message, /canceled/);
  assert.equal(readSquareReturn('?status=none').ok, false);
});

test('cardMissing: any amount above zero, a name and a signature', () => {
  assert.deepEqual(cardMissing({ amount: '75', name: 'Jane Doe', signature: 'png' }), []); // less than the fee is fine
  assert.deepEqual(cardMissing({ amount: '0', name: 'J', signature: null }), ['the amount to charge', "the motorist's printed name", "the motorist's signature"]);
});

test('agentCardReleaseText: names the card, the amount, the agent and the release version', () => {
  const t = agentCardReleaseText({ name: 'Jane Doe', amountCents: 25000, plate: 'ABC123', bootNumber: '7', agent: 'Sam Lee', at: '2026-12-24T20:05:00Z' });
  assert.equal(t, 'I, Jane Doe, paid $250.00 by card to Sam Lee of LotLogic on 12/24/2026, 3:05 PM to have boot No. 7 removed from the vehicle with plate ABC123. ' +
    'I confirm the boot was removed in my presence and that I have inspected the vehicle and its wheel. I release LotLogic, its agents and the property ' +
    `from any claim of damage arising from the boot or its removal. (Release ${AGENT_CARD_RELEASE_VERSION})`);
});

test('payPageFor: the pay page opened at one placement', () => {
  assert.equal(payPageFor('3f2c1d4e-0000-4000-8000-000000000001'), `${PAY_PAGE}/?d=3f2c1d4e-0000-4000-8000-000000000001`);
});
