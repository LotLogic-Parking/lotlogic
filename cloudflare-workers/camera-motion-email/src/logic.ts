// The pure half of the camera-motion-email worker: which camera an email is for, whether it is a
// motion alert or account mail (O-KAM's address-binding code), and the runner request's signature.

/** CAMERAS is JSON: {"<address local part>": "<camera id>"}, e.g. {"dumpster-3027": "18ef3c11ce77"}. */
export function cameraFor(to: string, camerasJson: string): string | null {
  let map: Record<string, string> = {};
  try {
    map = JSON.parse(camerasJson || "{}");
  } catch {
    return null;
  }
  const local = (to || "").trim().toLowerCase().split("@")[0].split("+")[0];
  const id = map[local];
  return typeof id === "string" && /^[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}

// Mail about the account, not a motion alert: binding an address sends a code that a person must
// read, so it is passed on and never recorded.
const ACCOUNT_RE = /verif|code|bind|confirm|password|activat|welcome|register/i;

export function isAccountMail(subject: string): boolean {
  return ACCOUNT_RE.test(subject || "");
}

/** The runner's /motion/alert body and its signature (hex HMAC-SHA256 with the shared secret). */
export async function alertRequest(camera: string, secret: string, nowMs = Date.now()) {
  if (!secret) throw new Error("RUNNER_SECRET is not set");
  const body = JSON.stringify({ camera, sent: Math.floor(nowMs / 1000) });
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  const signature = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return { body, signature };
}
