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
 * properties list it, any role, or a LotLogic platform admin.
 */
export function officeProperty(me: unknown, propertyId: unknown): { id: string; name: string | null } | null {
  if (typeof propertyId !== "string" || !UUID.test(propertyId) || !me || typeof me !== "object") return null;
  const m = me as Record<string, unknown>;
  const props = Array.isArray(m.properties) ? m.properties as Array<Record<string, unknown>> : [];
  const p = props.find((x) => x && String(x.id).toLowerCase() === propertyId.toLowerCase());
  if (p && (m.type === "owner" || m.is_platform_admin === true)) return { id: propertyId.toLowerCase(), name: (p.name as string) ?? null };
  if (m.is_platform_admin === true) return { id: propertyId.toLowerCase(), name: null };
  return null;
}

/** `<property>/<UTC time, sortable>_<camera>.jpg`: listing a property's folder by name, descending, is newest first. */
export function motionPath(propertyId: string, cameraId: string, at: Date): string {
  const stamp = at.toISOString().replace(/[:.]/g, "-");
  return `${propertyId.toLowerCase()}/${stamp}_${cameraId}.jpg`;
}

/** {at, camera_id} from a stored name, or null for anything else in the folder. */
export function parseMotionName(name: string): { at: string; camera_id: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_([0-9a-f]{12})\.jpg$/.exec(name);
  if (!m) return null;
  return { at: `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`, camera_id: m[6] };
}

/** The runner signs the raw body: hex hmac-sha256 with the shared secret (CAMERA_RUNNER_SECRET). */
export async function runnerSigOk(secret: string | undefined, body: string, sigHex: string | null): Promise<boolean> {
  if (!secret || !sigHex || !/^[0-9a-f]{64}$/i.test(sigHex)) return false;
  const want = Array.from(await hmacBytes(secret, body), (x) => x.toString(16).padStart(2, "0")).join("");
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= want.charCodeAt(i) ^ sigHex.toLowerCase().charCodeAt(i);
  return diff === 0;
}

/** A runner upload, checked: {property_id, camera_id, detected_at, jpeg (base64)}. Throws a short reason. */
export function readUpload(body: unknown, now = Date.now()): { propertyId: string; cameraId: string; at: Date; jpeg: Uint8Array } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.property_id !== "string" || !UUID.test(b.property_id)) throw new Error("property_id");
  if (typeof b.camera_id !== "string" || !CAM.test(b.camera_id)) throw new Error("camera_id");
  const at = new Date(typeof b.detected_at === "string" ? b.detected_at : NaN);
  if (Number.isNaN(at.getTime()) || Math.abs(at.getTime() - now) > 10 * 60_000) throw new Error("detected_at");
  if (typeof b.jpeg !== "string" || b.jpeg.length > 2_000_000) throw new Error("jpeg");
  const bin = atob(b.jpeg);
  const jpeg = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error("jpeg");
  return { propertyId: b.property_id.toLowerCase(), cameraId: b.camera_id, at, jpeg };
}
