// Live view + pan/tilt of the O-KAM PTZ cameras (Cameras tab). The cameras sit on the Simbase private network,
// which only the camera runner on Railway can reach (repo victorLotLogic/lotlogic-camera-runner, live_server.py).
// The dashboard can't hold a secret, so it asks here for a short-lived pass and then talks to the runner with it.
//
// The pass is `<base64url(json {exp, sub})>.<base64url(hmac-sha256(body))>`, signed with CAMERA_RUNNER_SECRET, the
// runner's LIVE_TOKEN_SECRET. Who gets one: LotLogic's admins and LotLogic's own agents. A tow company's team only
// when CAMERA_PASS_TOW_COMPANIES=true, and its pass carries `props` (the property ids it tows for). Owner, 2026-12-24:
// Marcus "should only be able to see the tow requests and the camera feeds for the properties". The runner must
// enforce `props` (list and stream only those properties' cameras) before that switch is turned on: the runner lists
// every camera to any valid pass today.

export const PASS_SECONDS = 15 * 60;

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function signPass(secret: string, claims: Record<string, unknown>): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return `${body}.${b64url(sig)}`;
}

export type PassEnv = { url?: string; secret?: string };

/** {url, token, expires_at}, or null when the runner isn't configured (the tab then says the cameras aren't set up). */
export async function cameraPass(sub: string, env: PassEnv, now = Date.now(), props?: string[]) {
  const url = (env.url ?? "").replace(/\/+$/, "");
  if (!url || !env.secret) return null;
  const exp = Math.floor(now / 1000) + PASS_SECONDS;
  const claims: Record<string, unknown> = props ? { exp, sub, props } : { exp, sub };
  return { url, token: await signPass(env.secret, claims), expires_at: new Date(exp * 1000).toISOString() };
}
