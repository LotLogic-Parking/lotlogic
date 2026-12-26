// Cloudflare Email Worker: a dumpster camera's motion alert email starts a one-minute recording.
//
// Owner, 2026-12-21: "we're going to switch to email". The O-KAM app (Notification settings →
// Email notification) emails each camera's motion alerts to that camera's own address. Cloudflare
// Email Routing hands every such address to this worker, which asks the camera runner
// (victorLotLogic/lotlogic-camera-runner, POST /motion/alert, signed with the runner's shared
// secret) to record that camera. The runner files the clip under the camera's property, where
// LotLogic's admins and the property office see it (office-cameras function, 30 days).
//
// Routing: `wrangler deploy` creates one Email Routing rule per address in wrangler.toml's
// `addresses` (keep it in step with CAMERAS); no rules to add by hand.
//
// Anything that is not a motion alert for a known camera (O-KAM's address verification, mail to an
// address not in CAMERAS) goes on to FORWARD_TO, which must be a verified destination address in
// Email Routing. While FORWARD_ALERTS is "1" the alerts go there too, so a person can see what
// they look like; turn it off once they are known.
//
// Vars (wrangler.toml): RUNNER_URL, CAMERAS (JSON {local part: camera id}), FORWARD_TO,
// FORWARD_ALERTS. Secret: RUNNER_SECRET (= the runner's LIVE_TOKEN_SECRET = Supabase's
// CAMERA_RUNNER_SECRET), set with `wrangler secret put RUNNER_SECRET`.

import { alertRequest, cameraFor, isAccountMail } from "./logic.ts";

interface Env {
  RUNNER_URL: string;
  RUNNER_SECRET: string;
  CAMERAS: string;
  FORWARD_TO?: string;
  FORWARD_ALERTS?: string;
}

interface EmailMessage {
  from: string;
  to: string;
  headers: Headers;
  raw: ReadableStream;
  rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<void>;
}

type ExecutionContext = { waitUntil(p: Promise<unknown>): void; passThroughOnException(): void };

async function passOn(message: EmailMessage, env: Env, why: string) {
  if (!env.FORWARD_TO) {
    console.warn(`not forwarded (no FORWARD_TO): ${why}`);
    return;
  }
  try {
    await message.forward(env.FORWARD_TO);
  } catch (err) {
    console.error(`forward to FORWARD_TO failed: ${String(err)}`);
  }
}

export default {
  async email(message: EmailMessage, env: Env, _ctx: ExecutionContext): Promise<void> {
    const subject = message.headers.get("subject") || "";
    const camera = cameraFor(message.to, env.CAMERAS);
    const line = `to=${message.to} from=${message.from} subject=${subject.slice(0, 100)}`;

    if (!camera) {
      console.warn(`no camera for this address: ${line}`);
      return passOn(message, env, "unknown address");
    }
    if (isAccountMail(subject)) {
      console.log(`account mail, passed on: ${line}`);
      return passOn(message, env, "account mail");
    }

    // Signing is inside the try: without RUNNER_SECRET it throws, and an uncaught error here would
    // fail the delivery instead of passing the alert on to a person.
    let recorded = false;
    try {
      const { body, signature } = await alertRequest(camera, env.RUNNER_SECRET);
      const res = await fetch(`${env.RUNNER_URL.replace(/\/$/, "")}/motion/alert`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Runner-Signature": signature },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      recorded = res.ok;
      const log = res.ok ? console.log : console.error;
      log(`motion alert camera=${camera} runner=${res.status} ${line}`);
    } catch (err) {
      console.error(`motion alert not sent camera=${camera}: ${String(err)} ${line}`);
    }
    // An alert that recorded nothing always goes to a person, whatever FORWARD_ALERTS says.
    if (!recorded) return passOn(message, env, "alert not recorded");
    if (env.FORWARD_ALERTS === "1") await passOn(message, env, "alert copy");
  },
};
