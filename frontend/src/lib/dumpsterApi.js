// ── The Dumpster section's two backend reads (lotlogic-backend routers/dumpster_clips.py) ──
//
// Both are scoped server-side to the property's office admin and platform
// admins (`assert_property_access(..., allow_partner=False, min_role='admin')`);
// anyone else gets a 404. Errors are `apiFetch`'s, rethrown untouched.

import { apiFetch } from './api.js';

const seg = (id) => encodeURIComponent(String(id));

/**
 * GET /properties/{id}/dumpster-clips?before=&limit= →
 * `{clips: [{id, started_at, duration_s, bytes, camera_name}], next_before}`, newest first.
 */
export function listDumpsterClips(propertyId, { before, limit } = {}) {
  const sp = new URLSearchParams();
  if (before) sp.set('before', String(before));
  if (limit) sp.set('limit', String(limit));
  const qs = sp.toString();
  return apiFetch(`/properties/${seg(propertyId)}/dumpster-clips${qs ? `?${qs}` : ''}`);
}

/**
 * GET /properties/{id}/dumpster-clips/{clipId}/url → `{url, expires_at}`: a
 * presigned link good for 15 minutes. Fetched on Play, never cached, because a
 * `<video src>` cannot carry the session's bearer token.
 */
export function dumpsterClipUrl(propertyId, clipId) {
  return apiFetch(`/properties/${seg(propertyId)}/dumpster-clips/${seg(clipId)}/url`);
}
