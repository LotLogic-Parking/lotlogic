// The pure half of office-cameras (index.ts says what the function is for). Tested in office.test.ts.

export const PASS_SECONDS = 15 * 60;
export const BUCKET = "camera-motion";
/** Motion pictures older than this are removed as new ones arrive. */
export const KEEP_DAYS = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAM = /^[0-9a-f]{12}$/;

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmacBytes(secret: string, msg: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}

/**
 * A pass for the camera runner, the same shape boot-portal signs (`<b64url(json)>.<b64url(hmac)>`), with
 * `props`: the property ids it opens. The runner shows a pass that carries `props` only those properties' cameras.
 */
export async function officePass(sub: string, propertyIds: string[], env: { url?: string; secret?: string }, now = Date.now()) {
  const url = (env.url ?? "").replace(/\/+$/, "");
  if (!url || !env.secret) return null;
  const exp = Math.floor(now / 1000) + PASS_SECONDS;
  const body = b64url(enc.encode(JSON.stringify({ exp, sub, props: propertyIds })));
  const token = `${body}.${b64url(await hmacBytes(env.secret, body))}`;
  return { url, token, expires_at: new Date(exp * 1000).toISOString() };
}

/**
 * The property in `/auth/me` this account may open cameras at, or null. A property office account (owner) whose
 * properties list it as an active member, any role, or a LotLogic platform admin.
 */
export function officeProperty(me: unknown, propertyId: unknown): { id: string; name: string | null } | null {
  if (typeof propertyId !== "string" || !UUID.test(propertyId) || !me || typeof me !== "object") return null;
  const m = me as Record<string, unknown>;
  const props = Array.isArray(m.properties) ? m.properties as Array<Record<string, unknown>> : [];
  const p = props.find((x) => x && String(x.id).toLowerCase() === propertyId.toLowerCase());
  if (m.is_platform_admin === true) return { id: propertyId.toLowerCase(), name: (p?.name as string) ?? null };
  // /auth/me also lists a property the account has only asked to join (member_status "pending"): not in yet.
  if (p && m.type === "owner" && (p.member_status ?? "active") === "active") return { id: propertyId.toLowerCase(), name: (p.name as string) ?? null };
  return null;
}

/**
 * `<property>/<UTC time, sortable>_<camera>.<jpg|mp4>`: one motion event is a still and a clip with the same name;
 * listing a property's folder by name, descending, is newest first.
 */
export function motionPath(propertyId: string, cameraId: string, at: Date, ext: "jpg" | "mp4" = "jpg"): string {
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  return `${propertyId.toLowerCase()}/${stamp}_${cameraId}.${ext}`;
}

/** {at, camera_id, ext} from a stored name, or null for anything else in the folder. */
export function parseMotionName(name: string): { at: string; camera_id: string; ext: "jpg" | "mp4" } | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_([0-9a-f]{12})\.(jpg|mp4)$/.exec(name);
  if (!m) return null;
  return { at: `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`, camera_id: m[6], ext: m[7] as "jpg" | "mp4" };
}

/** Stored names (newest first) into events: each event's still and clip, by its shared name. */
export function groupMotion(names: string[]): Array<{ at: string; camera_id: string; jpg: string | null; mp4: string | null }> {
  const out = new Map<string, { at: string; camera_id: string; jpg: string | null; mp4: string | null }>();
  for (const name of names) {
    const p = parseMotionName(name);
    if (!p) continue;
    const key = name.slice(0, -4);
    const e = out.get(key) ?? { at: p.at, camera_id: p.camera_id, jpg: null, mp4: null };
    e[p.ext] = name;
    out.set(key, e);
  }
  return [...out.values()];
}

/** The runner signs the raw body: hex hmac-sha256 with the shared secret (CAMERA_RUNNER_SECRET). */
export async function runnerSigOk(secret: string | undefined, body: string, sigHex: string | null): Promise<boolean> {
  if (!secret || !sigHex || !/^[0-9a-f]{64}$/i.test(sigHex)) return false;
  const want = Array.from(await hmacBytes(secret, body), (x) => x.toString(16).padStart(2, "0")).join("");
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= want.charCodeAt(i) ^ sigHex.toLowerCase().charCodeAt(i);
  return diff === 0;
}

/** A runner's request for upload links, checked: {property_id, camera_id, detected_at}. Throws a short reason. */
export function readClipRequest(body: unknown, now = Date.now()): { propertyId: string; cameraId: string; at: Date } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.property_id !== "string" || !UUID.test(b.property_id)) throw new Error("property_id");
  if (typeof b.camera_id !== "string" || !CAM.test(b.camera_id)) throw new Error("camera_id");
  const at = new Date(typeof b.detected_at === "string" ? b.detected_at : NaN);
  // The recording runs up to 3 minutes before it asks, so allow a little more than that.
  if (Number.isNaN(at.getTime()) || Math.abs(at.getTime() - now) > 10 * 60_000) throw new Error("detected_at");
  return { propertyId: b.property_id.toLowerCase(), cameraId: b.camera_id, at };
}
