// Dispatch tow (owner, 2026-12-24): any agent on a boot that is on the car taps Dispatch tow; boot-portal texts the
// property's tow company (properties.tow_company_id -> enforcement_partners.phone; Marcus at Advance Towing CLT for
// 4 Seasons and the North Tryon lots) the boot's details from the Twilio number, and records a "tow_dispatched" event.
// Once dispatched, the button is gone.

export interface TowFacts {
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
  ];
  return lines.filter(Boolean).join("\n");
}

export interface TowEvent { server_ts: string; details?: Record<string, unknown> | null }

/** The tow dispatched on a placement, from its "tow_dispatched" events (newest first): {at, by, company} or null. */
export function towState(events: TowEvent[] | null | undefined) {
  const e = (events ?? [])[0];
  if (!e) return null;
  const d = e.details ?? {};
  return { at: e.server_ts, by: (d.name as string) ?? null, company: (d.tow_company as string) ?? null };
}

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
