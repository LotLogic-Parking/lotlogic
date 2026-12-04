// ── Sunrise and sunset at a property (spec 2026-12-02 §3.2) ─────
//
// Nothing in the app knew when the sun rises; the day ribbon and the On
// Property clock shade the night. Computed here from the property's `lat` /
// `lng` (the `properties` row) with NOAA's simplified solar formula (good to
// a couple of minutes at the latitudes we serve). No coordinates → null, and
// the screens leave the shading out rather than guess. Pure;
// `scripts/sunTimes.test.mjs` covers it.

import { clockMinutes } from './dayParts.js';

const RAD = Math.PI / 180;
/** The twilight fade drawn either side of sunrise and sunset, in minutes. */
export const TWILIGHT_MINUTES = 30;

const finite = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * `{sunrise, sunset}` on `ymd` ("2026-12-01") at (`lat`, `lng`), each as the
 * lot's clock minutes after midnight, plus `sunriseMs` / `sunsetMs`. Null when
 * the coordinates are missing or out of range, or the sun does not rise or set
 * that day (polar day or night).
 */
export function sunTimes(lat, lng, ymd) {
  const la = finite(lat);
  const lo = finite(lng);
  if (la === null || lo === null || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dayUtc = Date.UTC(y, mo - 1, d);
  const doy = Math.round((dayUtc - Date.UTC(y, 0, 1)) / 86400000) + 1;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const g = (2 * Math.PI / (leap ? 366 : 365)) * (doy - 1);
  const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
    - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
    + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const cosHa = Math.cos(90.833 * RAD) / (Math.cos(la * RAD) * Math.cos(decl)) - Math.tan(la * RAD) * Math.tan(decl);
  if (!Number.isFinite(cosHa) || cosHa > 1 || cosHa < -1) return null;
  const ha = Math.acos(cosHa) / RAD;
  const riseUtcMin = 720 - 4 * (lo + ha) - eqtime;
  const setUtcMin = 720 - 4 * (lo - ha) - eqtime;
  const sunriseMs = dayUtc + Math.round(riseUtcMin * 60000);
  const sunsetMs = dayUtc + Math.round(setUtcMin * 60000);
  return { sunrise: clockMinutes(sunriseMs), sunset: clockMinutes(sunsetMs), sunriseMs, sunsetMs };
}

/** True when a clock minute is before sunrise or from sunset on. */
export function isNight(clockMin, sun) {
  if (!sun || !Number.isFinite(clockMin)) return false;
  const m = ((clockMin % 1440) + 1440) % 1440;
  return m < sun.sunrise || m >= sun.sunset;
}

/**
 * The daylight under a stretch of time, as gradient stops: `[{pct, night}]`
 * from 0 to 100, night → day fading over the TWILIGHT_MINUTES before sunrise
 * and day → night over the ones after sunset. `startMs` / `endMs` bound the
 * stretch; `suns` are the sunTimes of every day it touches (null entries are
 * skipped). Empty when there is no sun data: the caller draws no shading.
 */
export function daylightStops(startMs, endMs, suns) {
  const list = (Array.isArray(suns) ? suns : []).filter(s => s && Number.isFinite(s.sunriseMs) && Number.isFinite(s.sunsetMs));
  if (!list.length || !(endMs > startMs)) return [];
  const span = endMs - startMs;
  const tw = TWILIGHT_MINUTES * 60000;
  const marks = [];
  for (const s of list) {
    marks.push({ at: s.sunriseMs - tw, night: true }, { at: s.sunriseMs, night: false });
    marks.push({ at: s.sunsetMs, night: false }, { at: s.sunsetMs + tw, night: true });
  }
  marks.sort((a, b) => a.at - b.at);
  // The state at the start: the last mark before it, else night before the first sunrise.
  let state = true;
  for (const mk of marks) { if (mk.at <= startMs) state = mk.night; }
  const pct = (t) => Math.round(((t - startMs) / span) * 10000) / 100;
  const out = [{ pct: 0, night: state }];
  for (const mk of marks) {
    if (mk.at <= startMs || mk.at >= endMs) continue;
    out.push({ pct: pct(mk.at), night: mk.night });
  }
  // The end: the state at endMs, a fade cut in two interpolates on its own.
  let endState = state;
  for (const mk of marks) { if (mk.at <= endMs) endState = mk.night; }
  out.push({ pct: 100, night: endState });
  return out;
}

/** The sun times for the lot's day `ymd`, or null; a shorthand the screens share. */
export function sunForDay(property, ymd) {
  if (!property) return null;
  return sunTimes(property.lat ?? property.latitude, property.lng ?? property.longitude, ymd);
}

