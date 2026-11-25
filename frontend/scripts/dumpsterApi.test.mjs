// The Dumpster section's two wrappers hit the backend contract's routes
// (plan 2026-11-25-dumpster-clips Task 4) with the ids encoded.
import test from 'node:test';
import assert from 'node:assert/strict';

import { dumpsterClipUrl, listDumpsterClips } from '../src/lib/dumpsterApi.js';

async function seenUrl(call) {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(url);
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try { await call(); } finally { globalThis.fetch = realFetch; }
  return seen[0];
}

test('listDumpsterClips: the property only, then before / limit when given', async () => {
  assert.ok((await seenUrl(() => listDumpsterClips('p 1'))).endsWith('/properties/p%201/dumpster-clips'));
  const before = '2026-11-24T22:00:00+00:00';
  const url = await seenUrl(() => listDumpsterClips('p1', { before, limit: 50 }));
  assert.ok(url.endsWith('/properties/p1/dumpster-clips?before=2026-11-24T22%3A00%3A00%2B00%3A00&limit=50'), url);
});

test('dumpsterClipUrl: the clip\'s play-link route', async () => {
  assert.ok((await seenUrl(() => dumpsterClipUrl('p1', 'c/1'))).endsWith('/properties/p1/dumpster-clips/c%2F1/url'));
});
