# Dumpster activity clips (Norman Lofts camera 3)

Status: approved by Gabe 2026-11-25 ("do it"), option 1 of the 11/23 approaches.
Repos: frontend `lotlogic` (this doc), backend `lotlogic-backend`, forwarder
`lotlogic-camftp.py` on the VPN EC2 (source kept in the brain, see Forwarder).

## Intent

Norman Lofts' signed authorization lists "unauthorized or improper garbage
dumping near the bin" as a violation, and Kurt (the property owner) asked for a
24/7 dumpster camera with time-stamped evidence. Gabe (11/23): "when people go
in front of it we get a video and i want recordings of it uploaded in a side tab
for norman lofts of dumpster activity sorted by date where the video can be seen
and accessed for the admin at norman lofts." "Reports" = the tab only (no email,
no alerts, Gabe 11/23).

Success: every time a person walks in front of camera 3, a playable clip shows
up in a "Dumpster" section of Norman Lofts' dashboard within a few minutes,
newest first, grouped by day, playable in the page, visible to the property's
office login and LotLogic admins only.

## Goals
- Person-triggered MP4 clips from camera 3 reach private storage and a table.
- A per-property "Dumpster" section lists clips by date (ET) and plays them inline.
- Access: the property's office **admin** role (`min_role='admin'`; Kurt, the owner) + platform admins. NOT viewer/manager members, NOT the tow partner (Gabe 2026-11-25).
- No audio: every clip is stored without an audio track (Gabe 2026-11-25).
- Works for any future property with a dumpster camera (not hard-coded to Norman).

## Non-goals
- No email, SMS, push or Slack about clips. No daily report.
- No violation, tow or boot is created from a clip. No AI judgement of "dumping".
- No live view, no clip editing/trimming, no download button beyond the browser's own.
- No changes to plate cameras, `alpr_cameras`, or `camera-snapshot`.

## Anti-goals (a failure even if it "works")
- Camera 3 appearing anywhere plate cameras are counted (`has_cameras`, camera
  health/offline alarms, tow-clip roster, camera-snapshot ingest).
- Clips reachable by URL guessing or by another property's login (public bucket,
  long-lived links, unscoped list).
- Storage or admin credentials on the VPN EC2 (the box the camera network reaches).
- A clip that won't play in Chrome/Safari on a normal office PC (H.265 in the page).

## Constraints
- Camera: JideTech JM800S5, same firmware family as cameras 1/2, VPN IP
  172.31.47.213. Currently unreachable (since 11/23); camera config waits on
  that. Gabe logs into camera web UIs himself; Claude never types passwords.
- Transport: camera FTP → `lotlogic-camftp` on the VPN EC2 (172.31.46.50), the
  same path the plate snapshots use. FTP Store Path = camera serial.
- Prod DB migrations, Railway variables, merges and deploys are Gabe's to run.
- Backend tenant scoping: `require_subject` + `_assert_property_scope` /
  `services/scope.assert_property_access`; never accept owner/partner ids from the client.
- Frontend per-property sections: `sectionChipsFor()` in
  `ALPRPropertyDetailPage.jsx` is the single source of truth; read
  `docs/office-screen.md` before changing what a manager sees.

## Approaches considered
1. **Forwarder → backend ingest endpoint (chosen).** The forwarder POSTs each
   clip to a new backend route that writes it to the private clips bucket and
   records a row; the same backend serves the scoped list and short-lived play
   links. One system owns storage, scoping and tests. Cost: one new ingest key
   on the EC2 + Railway.
2. Forwarder → new Supabase edge function. No new key, but storage and viewing
   split across two systems and the function needs its own storage creds.
3. Forwarder writes straight to R2 and notifies the backend. Puts storage
   credentials on the camera-reachable box. Rejected.

## Design

### Camera 3 (configured once it is reachable; Gabe logs in)
- Main stream H.264 (not H.265), 1080p, ~2-4 Mbps. If the FTP recording comes
  from the sub stream, set the sub stream to 1080p H.264 the way cams 1/2 were.
- Event → Intelligent Detect: target **Human** only, a zone around the dumpster
  enclosure, all-day schedule, **Trigger Record**, pre-record 5 s, post-record
  30 s, Upload to FTP (172.31.46.50, user admin, any non-empty password, Store
  Path = camera serial lowercase). No snapshots, Motion Detect disabled (the
  shared-snapshot-config lesson from cams 1/2).
- Draw-target-box off. Clock: leave GMT+8 OSD alone (we use upload time) unless
  Gabe fixes timezones for all three.
- Unknown until the UI is reachable: the exact file type the firmware uploads
  (.mp4, .avi, or raw .h264/.h265). The forwarder handles all of them (below).

### Forwarder (`lotlogic-camftp.py`)
- New env `CLIP_CAMS` (comma list of serials). Files from those cameras are
  clips: never posted to camera-snapshot, never counted against DAY_CAP/MIN_GAP.
- Clip size cap `MAX_CLIP_BYTES` (default 80 MB) instead of the 12 MB JPEG cap.
- Each received clip is written to a spool dir (`/var/spool/lotlogic-clips/`),
  normalised to MP4 with ffmpeg: `-c copy -movflags +faststart` when the video is
  H.264; transcode `libx264 -preset veryfast -crf 26 -an` when it is H.265 or the
  copy fails. Duration read with ffprobe.
- POST to `${CLIP_INGEST_URL}` (backend `/ingest/dumpster-clips`) with headers
  `X-Clip-Ingest-Key`, `X-Camera-Serial`, `X-Clip-Started-At` (upload time minus
  duration, ISO UTC), `X-Clip-Duration-S`, `Content-Type: video/mp4`, body = file.
- Success (2xx) deletes the spool file. Failure keeps it; a retry loop resends
  spooled clips every 5 min, gives up after 24 h (logs and moves to `failed/`).
- Stats line gains `clips_recv/clips_posted/clips_failed`.
- Needs `ffmpeg` installed on the EC2 (Gabe: `sudo apt-get install -y ffmpeg`).
- Source of truth for the script moves into the brain at
  `areas/ops/projects/norman-camftp/lotlogic-camftp.py` (today it only lives in a
  session scratchpad and on the EC2).

### Backend (`lotlogic-backend`)
- Migration: tables
  - `dumpster_cameras(id uuid pk, property_id uuid fk properties, serial text
    unique (lowercase), name text, active bool default true, created_at)`.
  - `dumpster_clips(id uuid pk, property_id uuid fk, camera_id uuid fk
    dumpster_cameras, clip_key text, bytes bigint, duration_s numeric,
    started_at timestamptz, received_at timestamptz default now(), created_at)`,
    index (property_id, started_at desc).
  - RLS on, REVOKE all from anon/authenticated (backend-only, like tow_clip_files).
    Add both to `scripts/db/expected_schema.sql`.
  - Seed for Norman Lofts camera 3 is a separate Gabe-run statement in the PR
    body, not in the migration (serial read off the camera once reachable).
- Config: `dumpster_ingest_key: str = ""` (env `DUMPSTER_INGEST_KEY`);
  `dumpster_clips_bucket` defaulting to `tow_clips_bucket` (private). If neither
  is set, ingest returns 503 (never fall back to the public snapshots bucket).
- `POST /ingest/dumpster-clips`: authenticated only by `X-Clip-Ingest-Key`
  (constant-time compare; 401 otherwise; 503 if the key is unset). The path is
  exempt from the session/X-API-Key middleware and accepts nothing else. Looks
  up the active `dumpster_cameras` row by serial (404 unknown/inactive). Caps the
  body at 100 MB (413). Rejects non-MP4 (checks `ftyp` box). Stores at
  `dumpster-clips/<property_id>/<YYYY-MM-DD ET>/<started_at epoch>-<serial>-<8hex>.mp4`,
  inserts the row, returns `{id}`. Idempotent on (camera, started_at, bytes).
- `GET /properties/{property_id}/dumpster-clips?before=<iso>&limit=50`:
  `require_subject` + property scope with `allow_partner=False, min_role='admin'`;
  platform admin allowed. Returns `{clips:[{id, started_at, duration_s, bytes, camera_name}],
  next_before}` newest first.
- `GET /properties/{property_id}/dumpster-clips/{clip_id}/url`: same scope;
  returns `{url, expires_at}` — presigned GET, 15 min, `Cache-Control: private,
  no-store` (the tow-clip pattern; JSON because a `<video src>` can't carry the bearer).
- `/auth/me` features: `dumpster_clips` = EXISTS active `dumpster_cameras` for
  the property (in `_FEATURES_SQL`). Does not touch `cameras`/`has_cameras`.
- Routers registered via `PORTAL_ROUTER_MODULES`; tests: ingest auth/size/type/
  unknown serial, scoping (owner sees, other owner 404, partner 404, admin sees),
  pagination, presign TTL, features flag, `test_no_client_tenant_id` passes.

### Frontend (`lotlogic`)
- New section id `dumpster`, label "Dumpster", shown only when
  `features.dumpster_clips` is true: office branch of `sectionChipsFor()` as a
  `more:true` chip, and for platform admins. Deep link `?section=dumpster`.
  Solo section (`SOLO_SECTION_IDS`). Not shown to partners.
- New `pages/lot/DumpsterTab.jsx`: list grouped by ET date headers ("Today",
  "Yesterday", "Mon Nov 24"), each row = time (ET), duration, camera name, play.
  Play fetches the presigned URL and renders an inline `<video controls
  playsInline preload="metadata">` in the row (one open at a time). Expired URL
  (video error) refetches once. "Load older" button uses `next_before`. Empty
  state: "No dumpster activity yet. Clips appear here a few minutes after someone
  is in front of the dumpster camera." Error state with retry.
- API wrapper next to the existing ones, via `apiFetch`.
- e2e: route stubs in `tests/fixtures/dashboardWorld.ts` + a spec covering chip
  visibility (office with flag / without flag / partner), grouping, inline play,
  load older, empty state.
- `docs/office-screen.md` updated.

## Decisions after the builder check (2026-11-25)
- **Audio stripped** in the forwarder on every path (`-an`); ingest also rejects files that still carry an audio track (cheap `ffprobe`-free check is not possible server-side, so the forwarder is the enforcement point and ingest logs a warning if the moov box lists a `soun` handler).
- **Access = admin role only**: both GETs use `assert_property_access(..., allow_partner=False, min_role='admin')`; `/auth/me` exposes `features.dumpster_clips` only where the subject's role on that property is admin/platform admin (partners never get it — `_FEATURES_SQL` is shared with the partner query, so the flag is computed outside it or masked for partners). `tests/portal/test_auth_me_shape.py` is updated for the new key.
- **Storage credentials**: the backend's main R2 key may be scoped to `parking-snapshots` only. Config gets `dumpster_clips_bucket` (defaults to `tow_clips_bucket`) plus optional `dumpster_r2_access_key_id` / `dumpster_r2_secret_access_key` (default to the main R2 key). New helper `upload_bytes_to(bucket, key, data, content_type, creds)`; `upload_bytes` is left alone. Never fall back to the public bucket: no bucket → ingest 503. Gabe confirms at rollout that the key used can write to the bucket (one test upload).
- **Body handling**: ingest streams the request body to a temp file with a 100 MB cap (single uvicorn worker — never hold 100 MB in memory), checks the `ftyp` box, then uploads.
- **Schema files**: regenerate `scripts/db/expected_schema.sql`, `scripts/db/expected_census.txt` and `docs/db/schema.md` together from a local rebuild (backend CLAUDE.md / CI `schema-rebuild`).
- **Chip in every non-partner branch**: `sectionChipsFor()` adds the `dumpster` chip in the office, classic-office, truck-plaza and admin branches whenever `features.dumpster_clips` is true; never in the partner branch.
- **CSP**: add the R2 presign host to `media-src` in `frontend/vercel.json` (report-only today, avoid a report per play).
- **Forwarder**:
  - Clip cameras are recognised from `CLIP_CAMS` and must NOT be in `CAMS` (startup refuses overlap).
  - An upload over `MAX_CLIP_BYTES` (80 MB) answers `552` (not `226`) and is logged; JPEG cap unchanged.
  - `CLIP_DAY_CAP` (default 60 clips/camera/day) protects the cellular data plan and solar battery; over-cap clips are dropped with a log line and counted in stats.
  - Camera bitrate target 1.5 Mbps → ~6-7 MB per 35 s clip.
  - Built against the **live** copy on the EC2 (`/usr/local/bin/lotlogic-camftp.py`), pulled and diffed first; the scratchpad copy is from 11/22.
  - Accepts `.mp4/.avi/.h264/.h265/.264/.265/.dav` and normalises with ffmpeg. If the firmware turns out not to upload recordings by FTP at all (only checkable once camera 3 is reachable), plan B is the forwarder pulling ~35 s of RTSP on an FTP snapshot trigger; the backend and frontend are unchanged either way.

## Left to the builder
- Exact file names/component structure inside each repo, following neighbours.
- Copy beyond the strings above (keep plain, no jargon).

## Rollout (Gabe's steps, listed in the PR bodies)
1. Merge + deploy backend; apply the migration; set `DUMPSTER_INGEST_KEY` (and
   `DUMPSTER_CLIPS_BUCKET` only if not reusing the tow clips bucket) on Railway.
2. Merge + deploy frontend.
3. On the VPN EC2: install ffmpeg, deploy the new forwarder, add `CLIP_CAMS`,
   `CLIP_INGEST_URL`, `DUMPSTER_INGEST_KEY` to `/etc/lotlogic/camftp.env`, restart.
4. When camera 3 is reachable: log in, Claude applies the camera settings, read
   the serial, run the seed insert.
5. Walk in front of the dumpster; the clip appears in the tab.

## Retention
None in v1 (same as tow clips today). ~20 MB/clip; even 50 clips/day is ~30 GB/month
(~$0.45/month on R2). Revisit with the planned R2 lifecycle work.
