# Dumpster Activity Clips Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Person-triggered MP4 clips from a property's dumpster camera are stored privately and listed, by ET date, in a "Dumpster" section that the property's office admin can play inline.

**Architecture:** Camera FTP → `lotlogic-camftp` forwarder on the VPN EC2 (normalises to H.264 MP4, strips audio, spools, retries) → backend `POST /ingest/dumpster-clips` (dedicated ingest key; writes to the private clips bucket; row in `dumpster_clips`) → backend scoped list + presigned-URL routes → frontend `DumpsterTab` (inline `<video>`). Three independent lanes: backend (Tasks 1-4, repo `lotlogic-backend`), frontend (Task 5, repo `lotlogic`, mocks the backend contract), forwarder (Task 6, brain repo).

**Tech Stack:** FastAPI + SQLAlchemy async + Postgres (backend, pytest, real-Postgres harness in `tests/portal`); React 18 + esbuild + Playwright (frontend); Python 3 stdlib asyncio + ffmpeg (forwarder, unittest).

**Spec:** `/Users/gabe/lotlogic-dumpster/docs/superpowers/specs/2026-11-25-dumpster-clips-design.md`

**Worktrees / branches:** backend `/Users/gabe/lotlogic-backend-dumpster` (`feat/dumpster-clips`), frontend `/Users/gabe/lotlogic-dumpster` (`feat/dumpster-clips`), forwarder `/Users/gabe/gabe-brain/areas/ops/projects/norman-camftp/` (brain repo, commit on its current branch).

## Global Constraints

- Access to clips: `assert_property_access(db, subject, property_id, allow_partner=False, min_role='admin')`; platform admins pass. Partners, viewers and managers get 404.
- Clips are stored with **no audio track** (forwarder always `-an`).
- Storage key: `dumpster-clips/<property_id>/<YYYY-MM-DD in America/New_York>/<started_at epoch seconds>-<serial>-<8 hex>.mp4`. Store keys, never URLs.
- Never write a clip to the public `parking-snapshots` bucket. No clips bucket configured → ingest returns 503.
- Play links: presigned GET, 900 s (`CLIP_URL_TTL_S` pattern), response header `Cache-Control: private, no-store`, body `{url, expires_at}`.
- Ingest auth: header `X-Clip-Ingest-Key` compared with `hmac.compare_digest` to `settings.dumpster_ingest_key`; unset key → 503; wrong/missing → 401. The path is exempt from the session/X-API-Key middleware and accepts no other credential.
- Body cap 100 MB (`DUMPSTER_MAX_CLIP_BYTES = 100 * 1024 * 1024`) → 413; streamed to a temp file, never held whole in memory.
- Dumpster cameras never appear in `alpr_cameras`, never set `features.cameras`, never reach `camera-snapshot`.
- UI copy is plain; the user-facing naming rule (frontend CLAUDE.md: never "Resident/Visitor/Guest/…") applies. Section label: **"Dumpster"**. Empty state: "No dumpster activity yet. Clips appear here a few minutes after someone is in front of the dumpster camera."
- Times shown in ET (America/New_York). Group headers "Today", "Yesterday", else e.g. "Mon Nov 24".
- Forwarder: `CLIP_CAMS` disjoint from `CAMS` (refuse to start on overlap); `MAX_CLIP_BYTES` 80 MB → FTP `552`; `CLIP_DAY_CAP` default 60/camera/UTC day; spool `/var/spool/lotlogic-clips/`, retry every 300 s, give up after 24 h → `failed/`; spool total capped at 500 MB (EC2 has 1.4 GB free) — oldest dropped first with a log line.
- No prod writes by agents: no migrations applied, no Railway vars, no deploys, no merges. Pushing the feature branches and opening PRs is allowed.

## Review Focus

1. A forwarder retry of the same clip (network blip after the backend stored it) → exactly one row and one object (idempotency on `(camera_id, started_at, bytes)`; second call returns the first row's id with 200). Test in Task 3.
2. A clip arriving at 23:59:50 ET / 04:59:50 UTC groups under the ET date in both the storage key and the UI header, not the UTC date. Tests in Task 3 (key) and Task 5 (grouping).
3. A presigned link that expired while the office left the page open → the `<video>` errors, the tab refetches the URL once and plays; a second failure shows "Couldn't load this clip. Try again." Test in Task 5.
4. A partner (N Style) login or an office `viewer`/`manager` for Norman → no Dumpster chip, and the API returns 404 (not 403, not data). Tests in Task 4 and Task 5.
5. The EC2 disk filling from a backend outage → spool cap drops oldest clips first and plate snapshots keep flowing. Test in Task 6.

---

### Task 1: Schema — `dumpster_cameras` and `dumpster_clips`

**Files:**
- Create: `migrations/20261125120000_dumpster_clips.sql`
- Modify (regenerate together from a local rebuild, per backend `CLAUDE.md` schema section / CI `schema-rebuild`): `scripts/db/expected_schema.sql`, `scripts/db/expected_census.txt`, `docs/db/schema.md`
- Test: `tests/portal/test_dumpster_schema_db.py`; if the portal harness builds from `tests/portal/schema/portal_schema.sql`, add the two tables there too.

**Interfaces:**
- Produces tables:
  - `dumpster_cameras(id uuid pk default gen_random_uuid(), property_id uuid not null references properties(id) on delete cascade, serial text not null unique check (serial = lower(serial)), name text not null default 'Dumpster camera', active boolean not null default true, created_at timestamptz not null default now())`
  - `dumpster_clips(id uuid pk default gen_random_uuid(), property_id uuid not null references properties(id) on delete cascade, camera_id uuid not null references dumpster_cameras(id) on delete cascade, clip_key text not null unique, bytes bigint not null check (bytes > 0), duration_s numeric(8,2), started_at timestamptz not null, received_at timestamptz not null default now(), created_at timestamptz not null default now(), unique (camera_id, started_at, bytes))`, index `dumpster_clips_property_started_idx (property_id, started_at desc)`.
  - Both: `enable row level security`; `revoke all … from anon, authenticated` (pattern: `migrations/20260911144837_tow_clip_files.sql:59-62`). Comment on `clip_key`: key not URL.

- [ ] **Step 1:** Write `test_dumpster_schema_db.py`: `test_tables_exist_with_rls` (both in `pg_tables`, `relrowsecurity` true), `test_anon_has_no_privileges` (`has_table_privilege('anon', 'dumpster_clips', 'SELECT')` is false; same for `authenticated`), `test_duplicate_clip_rejected` (second insert with same `(camera_id, started_at, bytes)` raises `UniqueViolation`), `test_serial_must_be_lowercase` (insert `'EF00'` raises `CheckViolation`).
- [ ] **Step 2:** Run `pytest tests/portal/test_dumpster_schema_db.py -v` → FAIL (tables missing).
- [ ] **Step 3:** Write the migration; regenerate the three schema files with the repo's rebuild script.
- [ ] **Step 4:** Run the test file and `pytest tests/test_schema_tooling.py -v` → PASS.
- [ ] **Step 5:** Commit `feat(db): dumpster_cameras + dumpster_clips tables`.

### Task 2: Config and private-bucket storage helpers

**Files:**
- Modify: `config.py` (next to `tow_clips_bucket`), `services/storage.py`
- Test: `tests/test_dumpster_storage.py`

**Interfaces:**
- Produces settings: `dumpster_ingest_key: str = ""`, `dumpster_clips_bucket: str = ""`, `dumpster_r2_access_key_id: str = ""`, `dumpster_r2_secret_access_key: str = ""`.
- Produces in `services/storage.py`:
  - `def dumpster_bucket() -> str | None` — `settings.dumpster_clips_bucket or settings.tow_clips_bucket or None`; never `r2_bucket_name`.
  - `async def upload_file_to(bucket: str, key: str, path: str, content_type: str, *, access_key_id: str | None = None, secret_access_key: str | None = None) -> None` — boto3 `upload_file` in an executor with a client built from the given creds (default: main R2 creds); raises on failure. `upload_bytes` stays unchanged.
  - `async def presign_dumpster_clip(key: str, expires_in: int = 900) -> str` — presign GET on `dumpster_bucket()` with the dumpster creds when set.

- [ ] **Step 1:** Tests: `test_bucket_never_falls_back_to_public` (both unset → `None` even though `r2_bucket_name='parking-snapshots'`), `test_bucket_prefers_dumpster_then_tow` , `test_upload_uses_dumpster_creds_when_set` (monkeypatch boto3 client factory; assert creds and bucket passed), `test_presign_ttl_900`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pytest tests/test_dumpster_storage.py -v` → PASS.
- [ ] **Step 5:** Commit `feat(storage): private dumpster clips bucket helpers`.

### Task 3: Ingest endpoint `POST /ingest/dumpster-clips`

**Files:**
- Create: `routers/dumpster_ingest.py`, `services/dumpster_clips.py`
- Modify: `routers/portal/__init__.py` (one `PORTAL_ROUTER_MODULES` line and one `PORTAL_PUBLIC_PATHS` line, `# dumpster clips (2026-11-25)`)
- Test: `tests/portal/test_dumpster_ingest_api.py`

**Interfaces:**
- Consumes: Task 1 tables; Task 2 `dumpster_bucket`, `upload_file_to`.
- Produces in `services/dumpster_clips.py`:
  - `def clip_key(property_id: uuid.UUID, serial: str, started_at: datetime, token: str) -> str` — the Global Constraints key format, date in America/New_York.
  - `def is_mp4(head: bytes) -> bool` — bytes 4..8 == `b"ftyp"`.
  - `async def ingest_clip(db, *, serial: str, started_at: datetime, duration_s: float | None, path: str, size: int) -> tuple[uuid.UUID, bool]` — returns `(clip_id, created)`; looks up the active camera (raise `LookupError` if none), returns the existing row on the idempotency key without uploading, else uploads then inserts.
- Route: headers `X-Clip-Ingest-Key`, `X-Camera-Serial` (lower-cased), `X-Clip-Started-At` (ISO 8601 with offset; missing/invalid → 422), `X-Clip-Duration-S` (optional float). Responses: 201 `{id}` new, 200 `{id}` duplicate, 401, 404 unknown/inactive serial, 413 over cap, 415 not MP4, 422 bad headers, 503 key or bucket unset. Body streamed via `request.stream()` to a `NamedTemporaryFile`, aborting at the cap; temp file always deleted.

- [ ] **Step 1:** Tests (fake storage via monkeypatch): `test_missing_key_401`, `test_key_unset_503`, `test_bucket_unset_503`, `test_unknown_serial_404`, `test_inactive_camera_404`, `test_not_mp4_415`, `test_over_cap_413` (patch the cap small), `test_creates_row_and_uploads_201` (asserts key prefix `dumpster-clips/<pid>/2026-11-24/` for `X-Clip-Started-At: 2026-11-25T04:59:50+00:00`), `test_retry_is_idempotent_200` (same headers+body twice → one row, one upload, same id), `test_session_jwt_not_accepted` (owner bearer token without ingest key → 401), `test_clip_key_et_date` (unit, `clip_key` at 04:59:50Z → `2026-11-24`).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement service + router; register.
- [ ] **Step 4:** Run the file plus `pytest tests/test_no_client_tenant_id.py tests/test_portal_registry.py -v` → PASS.
- [ ] **Step 5:** Commit `feat(api): dumpster clip ingest`.

### Task 4: Scoped list, play URL and `/auth/me` flag

**Files:**
- Create: `routers/dumpster_clips.py`
- Modify: `services/dumpster_clips.py`, `services/auth_me.py`, `routers/portal/__init__.py` (one line), `tests/portal/test_auth_me_shape.py`
- Test: `tests/portal/test_dumpster_clips_api.py`

**Interfaces:**
- Consumes: Task 2 `presign_dumpster_clip`; Task 3 service module.
- Produces routes (both `Depends(require_subject)` + `assert_property_access(..., allow_partner=False, min_role='admin')`):
  - `GET /properties/{property_id}/dumpster-clips?before=<iso>&limit=<1..100, default 50>` → `{clips: [{id, started_at, duration_s, bytes, camera_name}], next_before: iso|null}`, newest first by `started_at`, `next_before` = last item's `started_at` when a full page was returned.
  - `GET /properties/{property_id}/dumpster-clips/{clip_id}/url` → `{url, expires_at}`, header `Cache-Control: private, no-store`; a clip of another property → 404.
- Produces `/auth/me` `properties[].features.dumpster_clips: bool` — true only when an active `dumpster_cameras` row exists for the property AND the property's role is `admin` or `platform_admin`; always false on the partner path. Computed beside `_FEATURES_SQL` (new `f_dumpster` column) and masked in `_features(row, *, dumpster_ok: bool)`.

- [ ] **Step 1:** Tests: `test_owner_admin_lists_newest_first`, `test_pagination_next_before`, `test_other_owner_404`, `test_partner_404`, `test_viewer_member_404`, `test_manager_member_404`, `test_platform_admin_sees`, `test_url_ttl_and_no_store` (`expires_at` ≈ now+900 s, header present), `test_url_other_property_clip_404`, `test_auth_me_flag_admin_true`, `test_auth_me_flag_viewer_false`, `test_auth_me_flag_partner_false`, `test_auth_me_flag_no_camera_false`; update the exact-dict assertion in `test_auth_me_shape.py` to include `"dumpster_clips": False`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the two files plus `pytest tests/portal -q` and `ruff check .` → PASS.
- [ ] **Step 5:** Commit `feat(api): dumpster clips list, play URL, auth/me flag`. Then push the branch and open the backend PR (body: what it adds, Gabe's rollout steps 1 and 4 from the spec, the seed statement `insert into dumpster_cameras(property_id, serial, name) values ('16eb1e60-8cea-4e1a-aed4-a92bf8200cb8', '<camera 3 serial, lowercase>', 'Dumpster camera');`, and "verify the ingest key's R2 credentials can write to the clips bucket with one test upload").

### Task 5: Frontend — Dumpster section

**Files:**
- Create: `frontend/src/pages/lot/DumpsterTab.jsx`, `frontend/src/lib/dumpsterApi.js`, `frontend/scripts/dumpsterGroups.test.mjs` (or the repo's unit-test location for `node --test`), `tests/e2e/dumpster.spec.ts`
- Modify: `frontend/src/pages/ALPRPropertyDetailPage.jsx` (`sectionChipsFor`, lazy import, `view === 'dumpster'` block), `frontend/src/lib/lotStatus.js` (`SOLO_SECTION_IDS`), `tests/fixtures/dashboardWorld.ts` (`features.dumpster_clips`, route stubs), `frontend/vercel.json` (`media-src 'self' https://*.r2.cloudflarestorage.com` in each `/app` CSP), `docs/office-screen.md`

**Interfaces:**
- Consumes (backend contract, Task 4): the two GET routes and `features.dumpster_clips`.
- Produces: `listDumpsterClips(propertyId, { before, limit })`, `dumpsterClipUrl(propertyId, clipId)` in `lib/dumpsterApi.js` via `apiFetch`; pure `groupClipsByEtDay(clips, now) -> [{label, clips}]` exported from `DumpsterTab.jsx` (or a small `lib/dumpsterGroups.js`).
- Chip: `{ id: 'dumpster', label: 'Dumpster' }` added when `features?.dumpster_clips` — office branch with `more: true`; classic-office, truck-plaza and admin branches plain; never in the partner branch. Deep link `?section=dumpster` validated by `resolveSectionFilter`.
- Row: ET time ("2:14 PM"), duration ("0:35"), camera name, "Play" button. Play → fetch URL → inline `<video controls playsInline preload="metadata" src=…>`; one open at a time; `onError` refetches once, then shows "Couldn't load this clip. Try again." "Load older" when `next_before`. Loading, empty and error-with-retry states.

- [ ] **Step 1:** Unit test `groupClipsByEtDay`: `Today`/`Yesterday`/`Mon Nov 24` labels with `now = 2026-11-25T15:00:00Z`; a clip at `2026-11-25T04:59:50Z` lands under "Mon Nov 24"; order newest first. e2e (`dashboardWorld` stubs): chip shows for office admin with flag; hidden without flag; hidden for partner; list groups render; Play renders a `<video>` with the stubbed URL; video `error` triggers exactly one URL refetch; Load older appends; empty state copy exact.
- [ ] **Step 2:** `cd frontend && npm test` and `cd tests && npx playwright test e2e/dumpster.spec.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `cd frontend && npm run build && npm test && npm run check:naming`; the dumpster e2e spec; `cd tests && npm run visual:check` against a local `npm run dev` (no diffs on existing pages) → PASS.
- [ ] **Step 5:** Commit `feat(office): Dumpster section with inline clip player`; push; open the frontend PR noting it depends on the backend PR.

### Task 6: Forwarder — clip path

**Files:**
- Create: `/Users/gabe/gabe-brain/areas/ops/projects/norman-camftp/lotlogic-camftp.py` (start from the verified live copy `scratchpad/norman/ftpfwd/lotlogic-camftp.py`, sha256 `ea53656094fc2ec485423064ff3fef684c7ce3a23865ca2398e240fb452e129d`, plus `lotlogic-camftp.service`), `.../norman-camftp/test_camftp_clips.py`, `.../norman-camftp/DEPLOY.md`
- First commit = the unmodified live copy, so the diff shows only the clip work.

**Interfaces:**
- Consumes: backend ingest contract (Task 3 headers/status codes).
- Produces env: `CLIP_CAMS`, `CLIP_INGEST_URL`, `DUMPSTER_INGEST_KEY`, `MAX_CLIP_BYTES` (80 MB), `CLIP_DAY_CAP` (60), `CLIP_SPOOL` (`/var/spool/lotlogic-clips`), `CLIP_SPOOL_MAX_BYTES` (500 MB), `CLIP_RETRY_S` (300), `CLIP_GIVEUP_S` (86400).
- Functions: `normalize_clip(src: str, dst: str) -> float` (ffprobe codec; H.264 → `ffmpeg -y -i src -map 0:v:0 -c:v copy -an -movflags +faststart dst`; else `-c:v libx264 -preset veryfast -crf 26 -an -movflags +faststart`; returns duration s; raises on failure), `post_clip(path: str, serial: str, started_at: str, duration: float) -> int` (status), `spool_enforce_cap()`, `clip_retry_loop()`. Keep the script runnable on Python 3.9+ (no `X | None` annotations at runtime; the Mac test runner is 3.9). JPEG/plate path unchanged; clip files never go to camera-snapshot and never touch `DAY_CAP`/`MIN_GAP`.

- [ ] **Step 1:** Tests (unittest, subprocess/urllib patched, temp dirs; one real-ffmpeg test skipped if `ffmpeg` missing that builds a 2 s H.265+AAC test clip and asserts output is H.264 with no audio stream): `test_overlap_cams_refused`, `test_clip_cam_never_posts_snapshot`, `test_over_cap_replies_552`, `test_day_cap_drops_and_counts`, `test_success_deletes_spool_file`, `test_failure_keeps_then_retries`, `test_giveup_moves_to_failed_after_24h`, `test_spool_cap_drops_oldest`, `test_started_at_is_upload_minus_duration`, `test_jpeg_path_unchanged` (a CAMS camera JPEG still reaches `post()` with the same URL/headers as before).
- [ ] **Step 2:** `python3 -m unittest test_camftp_clips -v` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests → PASS; `python3 -m py_compile lotlogic-camftp.py`.
- [ ] **Step 5:** Write `DEPLOY.md` (Gabe's commands: `sudo apt-get install -y ffmpeg`; `sudo install -d -o root -m 700 /var/spool/lotlogic-clips`; copy the script to `/usr/local/bin/`; append `CLIP_CAMS=<serial>`, `CLIP_INGEST_URL=https://lotlogic-backend-production.up.railway.app/ingest/dumpster-clips`, `DUMPSTER_INGEST_KEY=<from Railway>` to `/etc/lotlogic/camftp.env`; `sudo systemctl restart lotlogic-camftp`; check `journalctl -u lotlogic-camftp -n 20` shows `clip_cams=`; rollback = restore the previous script). Commit in the brain repo `norman-camftp: dumpster clip path`.
