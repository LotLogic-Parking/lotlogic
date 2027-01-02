// Cloudflare Email Worker: a dumpster camera's motion alert email starts a one-minute recording.
//
// Owner, 2026-12-21: "we're going to switch to email". The O-KAM app (Notification settings →
// Email notification) emails each camera's motion alerts to that camera's own address. Cloudflare
// Email Routing hands every such address to this worker, which asks the camera runner
// (victorLotLogic/lotlogic-camera-runner, POST /motion/alert, signed with the runner's shared
// secret) to record that camera. The runner files the clip under the camera's property, where
// LotLogic's admins and the property office see it (office-cameras function, 30 days).
//
// Routing setup (Cloudflare → lotlogicparking.com → Email Routing → Routing rules): one rule per
// address in CAMERAS, action "Send to a Worker" → camera-motion-email.
//
// Anything that is not a motion alert for a known camera (O-KAM's binding code, mail to an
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

    const { body, signature } = await alertRequest(camera, env.RUNNER_SECRET);
    try {
      const res = await fetch(`${env.RUNNER_URL.replace(/\/$/, "")}/motion/alert`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Runner-Signature": signature },
        body,
      });
      console.log(`motion alert camera=${camera} runner=${res.status} ${line}`);
    } catch (err) {
      console.error(`runner unreachable camera=${camera}: ${String(err)}`);
    }
    if (env.FORWARD_ALERTS === "1") await passOn(message, env, "alert copy");
  },
};
