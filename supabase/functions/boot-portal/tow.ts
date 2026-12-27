// Dispatch tow (owner, 2026-12-24): any agent on a boot that is on the car taps Dispatch tow; boot-portal texts the
// property's tow company (properties.tow_company_id -> enforcement_partners.phone; Marcus at Advance Towing CLT for
// 4 Seasons and the North Tryon lots) the boot's details from the Twilio number, and records a "tow_dispatched" event.
// Once dispatched, the button is gone.

/** The reference the tow company replies with ("TOW-<ref>"): the first 12 hex of the placement id. The backend's
 * /violations/sms-webhook (services/sms.py boot_tow_ref) matches it the same way. */
export const towRef = (id: string) => String(id).replace(/-/g, "").toUpperCase().slice(0, 12);

export interface TowFacts {
  ref?: string | null;
  plate: string; state?: string | null; vehicle?: string | null; property?: string | null; address?: string | null;
  bootNumber?: string | null; placedAt?: string | null; agent?: string | null; lat?: number | null; lon?: number | null;
}

const et = (iso: string) => new Date(iso).toLocaleString("en-US", {
  timeZone: "America/New_York", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit",
});

/** The text the tow company gets. */
export function towText(f: TowFacts): string {
  const lines = [
    "LotLogic TOW REQUEST",
    `Plate: ${f.plate}${f.state ? ` (${f.state})` : ""}`,
    f.vehicle ? `Vehicle: ${f.vehicle}` : null,
    `Property: ${f.property ?? "unknown"}${f.address ? `, ${f.address}` : ""}`,
    f.bootNumber ? `Boot No. ${f.bootNumber}` : null,
    f.placedAt ? `Booted: ${et(f.placedAt)}` : null,
    f.agent ? `Agent: ${f.agent}` : null,
    typeof f.lat === "number" && typeof f.lon === "number" ? `Map: https://www.google.com/maps/search/?api=1&query=${f.lat},${f.lon}` : null,
    // Owner, 2026-12-24: "make it easier for him to respond". YES confirms (the backend matches it to his oldest open
    // request); TOW-<ref> still works for a specific one.
    "Reply YES to confirm, or open your tow requests: https://lotlogicparking.com/app?tab=boottows",
  ];
  return lines.filter(Boolean).join("\n");
}

export interface TowEvent { server_ts: string; details?: Record<string, unknown> | null }

/** The tow dispatched on a placement, from its "tow_dispatched" events (newest first), the tow company's
 * "tow_confirmed" reply and its "tow_eta" (location shared from the link): {at, by, company, confirmed_at, eta} or null. */
export function towState(events: TowEvent[] | null | undefined, confirmed?: TowEvent[] | null, etas?: TowEvent[] | null) {
  const e = (events ?? [])[0];
  if (!e) return null;
  const d = e.details ?? {};
  const x = (etas ?? [])[0];
  const eta = x ? { at: x.server_ts, minutes: Number(x.details?.eta_minutes) || null, arrive_at: (x.details?.arrive_at as string) ?? null } : null;
  return {
    at: e.server_ts, by: (d.name as string) ?? null, company: (d.tow_company as string) ?? null,
    via: ((d.via as string) ?? "text") as string,
    confirmed_at: ((confirmed ?? [])[0]?.server_ts ?? null) as string | null, eta,
  };
}

/** "+19805295237" -> "(980) 529-5237"; anything else as stored. */
export function usPhone(p: string | null | undefined): string {
  const d = String(p ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(p ?? "");
}

// ── the tow truck's ETA (owner, 2026-12-24: "ask for his location for the eta to be filled out") ──
// The confirmation reply carries a link (lotlogicparking.com/eta?t=<token>); one tap shares his phone's location and
// this estimates the drive. No routing service: straight-line distance x1.3 for roads, the first 8 km at 50 km/h
// (city) and the rest at 80 km/h (highway), plus 3 minutes to get rolling; at least 5. Shown as "about".
export const ETA_TOKEN_TTL_MS = 12 * 3600 * 1000;
export function etaMinutes(from: { lat: number; lon: number }, to: { lat: number; lon: number }): number {
  const R = 6371, rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(to.lat - from.lat), dLon = rad(to.lon - from.lon);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(dLon / 2) ** 2;
  const km = 2 * R * Math.asin(Math.sqrt(a));
  const road = km * 1.3, city = Math.min(road, 8);
  return Math.max(5, Math.round((city / 50 + (road - city) / 80) * 60 + 3));
}
export const validLatLon = (lat: unknown, lon: unknown) =>
  typeof lat === "number" && typeof lon === "number" && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
export const newEtaToken = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Twilio: one SMS (MMS when a photo URL is given). Throws with Twilio's message on failure. */
export async function sendSms(o: { sid: string; token: string; from: string; to: string; body: string; mediaUrl?: string | null }) {
  const form = new URLSearchParams({ To: o.to, From: o.from, Body: o.body });
  if (o.mediaUrl) form.append("MediaUrl", o.mediaUrl);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${o.sid}/Messages.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${o.sid}:${o.token}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.message || `Twilio ${res.status}`);
  return j.sid as string;
}

/** The cancellation the tow company gets when the boot comes off a car that was not towed. */
export function towCancelText(f: Pick<TowFacts, "plate" | "state" | "vehicle" | "property" | "address" | "bootNumber">): string {
  return [
    "LotLogic TOW CANCELLED - do not tow",
    `Plate: ${f.plate}${f.state ? ` (${f.state})` : ""}`,
    f.vehicle ? `Vehicle: ${f.vehicle}` : null,
    `Property: ${f.property ?? "unknown"}${f.address ? `, ${f.address}` : ""}`,
    f.bootNumber ? `Boot No. ${f.bootNumber}` : null,
    "The boot is off and the car is released.",
  ].filter(Boolean).join("\n");
}
