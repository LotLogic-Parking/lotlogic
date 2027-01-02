// office-cameras: a property office's own PTZ cameras (the Today screen's camera button, e.g. "Dumpster" at
// Norman Lofts), and the motion clips the camera runner records from them.
//
//   GET  /office-cameras/cameras?property_id= the same people: that property's pan/tilt cameras, always 200 (empty when
//                                              it has none, or the runner can't be reached), so Today can ask quietly
//   GET  /office-cameras/pass?property_id=    the office (or a LotLogic admin): a 15-minute camera-runner pass that
//                                              opens only that property's cameras (lotlogic-camera-runner, props claim)
//   GET  /office-cameras/motion?property_id=  the same people: that property's latest motion events, each a still and
//                                              a one-minute clip (signed URLs)
//   POST /office-cameras/motion               the camera runner only (X-Runner-Signature: hex hmac-sha256 of the body
//                                              with CAMERA_RUNNER_SECRET): upload links for one event's still and clip
//
// Who is signed in comes from the backend (GET /auth/me with the dashboard's token), as boot-portal does: its claims
// are not trusted here. The files live in the private Storage bucket `camera-motion`, 30 days.
// verify_jwt is off (supabase/config.toml): the runner has no JWT; every route checks its own caller.
import { admin, CORS, HttpError, json } from "../_shared/boot.ts";
import { BUCKET, groupMotion, KEEP_DAYS, motionPath, officePass, officeProperty, parseMotionName, readClipRequest, runnerSigOk } from "./office.ts";

const DASHBOARD_API = (Deno.env.get("LOTLOGIC_API_URL") ?? "https://lotlogic-backend-production.up.railway.app").replace(/\/+$/, "");
const SECRET = Deno.env.get("CAMERA_RUNNER_SECRET");
const LIST_MAX = 120; // files: 60 events, a still and a clip each
// 50 MB: the project's largest allowed file size (a 60 MB bucket limit made createBucket fail, 2026-12-18).
const BUCKET_OPTS = { public: false, fileSizeLimit: 50_000_000, allowedMimeTypes: ["image/jpeg", "video/mp4"] };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: { ...CORS, "Access-Control-Allow-Headers": `${CORS["Access-Control-Allow-Headers"]}, x-runner-signature` } });
  }
  const url = new URL(req.url);
  const route = url.pathname.split("/").filter(Boolean).pop();
  try {
    if (route === "motion" && req.method === "POST") return json(await uploadLinks(req));
    if (req.method === "GET" && (route === "pass" || route === "motion" || route === "cameras")) {
      const prop = await requireOffice(req, url.searchParams.get("property_id"));
      if (route === "pass") return json(await passFor(prop.id, prop.sub));
      if (route === "cameras") return json(await camerasAt(prop.id, prop.sub));
      return json(await listMotion(prop.id));
    }
    throw new HttpError(404, "not_found");
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code, message: e.message }, e.status);
    console.error(e);
    return json({ ok: false, error: "internal", message: "Something went wrong. Try again." }, 500);
  }
});

async function requireOffice(req: Request, propertyId: string | null) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "signed_out", "Please sign in.");
  let r: Response;
  try {
    r = await fetch(`${DASHBOARD_API}/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
  } catch {
    throw new HttpError(503, "auth_unavailable", "Couldn't check your sign-in. Try again.");
  }
  if (r.status === 401 || r.status === 403) throw new HttpError(401, "signed_out", "Please sign in again.");
  if (!r.ok) throw new HttpError(503, "auth_unavailable", "Couldn't check your sign-in. Try again.");
  const me = await r.json().catch(() => null);
  const prop = officeProperty(me, propertyId);
  if (!prop) throw new HttpError(403, "not_allowed", "These cameras aren't at your property.");
  return { ...prop, sub: `office:${(me as { email?: string })?.email ?? "?"}` };
}

async function passFor(propertyId: string, sub: string) {
  const pass = await officePass(sub, [propertyId], { url: Deno.env.get("CAMERA_RUNNER_URL"), secret: SECRET });
  if (!pass) throw new HttpError(503, "cameras_not_set_up", "The cameras aren't connected yet.");
  return { ok: true, ...pass };
}

async function camerasAt(propertyId: string, sub: string) {
  const pass = await officePass(sub, [propertyId], { url: Deno.env.get("CAMERA_RUNNER_URL"), secret: SECRET });
  if (!pass) return { ok: true, cameras: [] };
  try {
    const r = await fetch(`${pass.url}/cameras`, { headers: { Authorization: `Bearer ${pass.token}` }, signal: AbortSignal.timeout(8000) });
    const body = r.ok ? await r.json() : null;
    const cams = Array.isArray(body?.cameras) ? body.cameras : [];
    return {
      ok: true,
      cameras: cams.filter((c: Record<string, unknown>) => c?.ptz && String(c.property_id ?? "").toLowerCase() === propertyId)
        .map((c: Record<string, unknown>) => ({ id: c.id, name: c.name, property_id: c.property_id, ptz: true })),
    };
  } catch (e) {
    console.warn("runner camera list failed:", e instanceof Error ? e.message : e);
    return { ok: true, cameras: [], unreachable: true };
  }
}

async function listMotion(propertyId: string) {
  const db = admin();
  const { data, error } = await db.storage.from(BUCKET).list(propertyId, { limit: LIST_MAX, sortBy: { column: "name", order: "desc" } });
  if (error) {
    // No bucket yet: nothing has moved since the runner started recording.
    if (/not found/i.test(error.message)) return { ok: true, events: [] };
    throw error;
  }
  const events = groupMotion((data ?? []).map((f) => f.name)).filter((e) => e.jpg);
  if (!events.length) return { ok: true, events: [] };
  const names = events.flatMap((e) => [e.jpg, e.mp4].filter(Boolean) as string[]);
  const { data: signed, error: sErr } = await db.storage.from(BUCKET)
    .createSignedUrls(names.map((n) => `${propertyId}/${n}`), 3600);
  if (sErr) throw sErr;
  const url = new Map(names.map((n, i) => [n, signed?.[i]?.signedUrl ?? null]));
  return {
    ok: true,
    events: events.map((e) => ({ at: e.at, camera_id: e.camera_id, url: url.get(e.jpg!) ?? null, clip_url: e.mp4 ? url.get(e.mp4) ?? null : null }))
      .filter((e) => e.url),
  };
}

/** The runner's request: signed upload links for an event's still and clip (it PUTs the files to Storage itself). */
async function uploadLinks(req: Request) {
  const raw = await req.text();
  if (!(await runnerSigOk(SECRET, raw, req.headers.get("x-runner-signature")))) throw new HttpError(401, "bad_signature");
  let up;
  try {
    up = readClipRequest(JSON.parse(raw));
  } catch (e) {
    throw new HttpError(400, "bad_request", e instanceof Error ? e.message : "bad request");
  }
  const db = admin();
  const { error: bErr } = await db.storage.getBucket(BUCKET);
  if (bErr) {
    const { error: cErr } = await db.storage.createBucket(BUCKET, BUCKET_OPTS);
    if (cErr && !/exists/i.test(cErr.message)) throw cErr;
  }
  const uploads: Record<string, string> = {};
  for (const ext of ["jpg", "mp4"] as const) {
    const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(motionPath(up.propertyId, up.cameraId, up.at, ext));
    if (error || !data) throw error ?? new Error("no upload link");
    uploads[ext] = data.signedUrl;
  }
  await prune(db, up.propertyId).catch((e) => console.warn("prune failed:", e?.message ?? e));
  return { ok: true, uploads };
}

/** Drop this property's pictures older than KEEP_DAYS (oldest first, a page at a time). */
async function prune(db: ReturnType<typeof admin>, propertyId: string) {
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  const { data } = await db.storage.from(BUCKET).list(propertyId, { limit: 100, sortBy: { column: "name", order: "asc" } });
  const old = (data ?? []).filter((f) => {
    const p = parseMotionName(f.name);
    return p && new Date(p.at).getTime() < cutoff;
  }).map((f) => `${propertyId}/${f.name}`);
  if (old.length) await db.storage.from(BUCKET).remove(old);
}
