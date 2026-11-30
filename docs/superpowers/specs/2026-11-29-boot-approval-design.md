# Boot approval by the property office (Norman Lofts first)

Approved by Gabe 2026-11-29 ("a, and go"): the property manager approves or
denies every boot by email; no answer means no boot.

## Why
Norman Lofts (Kurt Romondt, RPM Experts) calls LotLogic a pilot. A wrong $250
boot in the first month costs more trust than a missed car. Kurt wants the
final say on each boot.

## What happens
1. bootDispatch (cron-sessions-sweep) finds a car it would text to drivers
   today (unregistered apartment visit past GRACE_DISPATCH_MINUTES, live,
   exit camera, not paused, not too late). At a property whose
   `properties.boot_approval_emails` is non-empty it does **not** text drivers.
   It creates a `boot_approval_requests` row (status `pending`) and emails every
   address in `boot_approval_emails` once.
2. The email (Resend, from dispatch@lotlogicparking.com) shows the property,
   plate, entry photo, when the car came in, how long it has been there, and
   two big buttons: **Approve boot** and **Deny**. Each opens a page on the
   backend (`lotlogic-backend` `routers/boot_approvals.py`,
   `GET /boot-approvals/action?t=<token>&d=approve|deny`) that shows the same
   facts and asks to confirm with one more tap (`POST /boot-approvals/action`).
   A GET never changes anything, so email link scanners cannot approve a boot.
   Same pattern as the tow email's `/violations/action` and `/requests/action`.
   The backend deploys on merge (Railway), so no hand-deployed function.
3. Approve: the request becomes `approved` (decided_at, decided_by). On the
   next tick (within a minute) bootDispatch claims the visit and texts drivers
   exactly as it does today, with "Approved by the office at 3:42 PM" in the
   message. Deny: `denied`; the car is never booted for that visit.
4. No answer within `BOOT_APPROVAL_HOURS` (default 3): `expired`, no boot.
5. The car registers, leaves, or is otherwise no longer a grace visit while
   pending: `cancelled`; the page says "No longer needed: the car registered /
   left".
6. An approved request whose visit is gone by the time the sweep acts:
   `cancelled`, no text. Not when the visit is "gone" because the sweep
   already texted it under this approval (a run that died before linking, or
   an overlapping tick): then the request is linked to that boot violation and
   stays `approved`. The link is written right after the violation is
   recorded, before the text, and it sets the request back to `approved` if
   another tick closed it in between (never a `denied` one). An approved
   request the sweep could not act on within BOOT_MAX_LATE_MINUTES of
   approval: `expired` (no text hours later).

## Copy rules
CLAUDE.md naming rule: email and page text never say resident, visitor,
guest, permanent, temporary or driver; say "parking pass", "the car",
"our boot team". No fees or amounts anywhere (office screens and emails
never show money).

## Non-goals
- No approve/deny on the office dashboard yet (follow-up; the redesign mockup
  shows where it would go). No SMS to the office. No change to tow emails or
  to properties without `boot_approval_emails` (they dispatch exactly as now).

## Anti-goals
- A request waiting for approval must never reach the tow-email queue
  (it lives in its own table; alpr_violations is untouched until approval).
- A boot without an explicit approval, at an approval property.
- The sweep breaking because the migration is not applied yet: a missing
  column/table reads as "no approval properties", logged.

## Data (lotlogic-backend migration)
- `properties.boot_approval_emails text[]` (null = no approval step).
- `boot_approval_requests`: id uuid pk, property_id, session_id (unique while
  pending/approved), plate_text, entry_plate_event_id, photo_url, entered_at,
  status (pending|approved|denied|expired|cancelled), token_hash (sha256 of a
  random 32-byte token, unique), requested_at, expires_at, decided_at,
  decided_by, emailed_at, email_error, violation_id, cancel_reason. RLS on,
  no policies (service role only).

## Tick order inside bootDispatch (approval properties)
cancel moot pending → expire overdue pending → act on approved (claim + text,
or cancel/expire) → new requests for fresh sendable cars with no request.
Sessions with any request are excluded from the fresh pick so pending cars
never fill the 10-row tick.

## Rollout (Gabe)
The old sweep never reads `boot_approval_emails`. If the column is set while
the old sweep is the one deployed, the next unregistered car is texted to our
boot team with no approval. So the setting goes on only after proof that the
new sweep is live.

1. Apply the migration, then run `NOTIFY pgrst, 'reload schema';` so the
   API sees the new column and table. (A schema-cache error on the setting
   holds boot texts rather than skipping approval; it never fails open.)
2. Merge the backend PR (Railway deploys it).
3. Merge `fix/boot-dispatch-go-live` into `main` first (this branch is stacked
   on it and it is not in `main`), then merge this PR into `main`, not into
   the go-live branch. The sweep deploys only from `main`, through the
   `auto-deploy-cron-sessions-sweep` GitHub Action.
4. Confirm that Action run succeeded for the merge commit.
5. Prove the new sweep is live: read the next tick's JSON (call the function,
   or read its last response in the edge logs) and check that the
   `boot_approval_requested` key is present. No key = old sweep: stop.
6. Check the edge-function secrets: `EMAIL_OVERRIDE_TO` must be unset (it
   reroutes every email, these included) and `DISPATCH_EMAILS_DISABLED` off,
   and `BOOT_DRIVER_PHONES` set (without it nothing is requested or texted).
   No `boot_approval_config_read_failed` lines in the sweep logs.
7. Only then:
   `update properties set boot_approval_emails = '{kromondt@rpmexpert.com}' where id = '16eb1e60-8cea-4e1a-aed4-a92bf8200cb8';`

## Rollback
Before any revert or redeploy of `cron-sessions-sweep` from a ref without
this change, first run
`update properties set boot_approval_emails = null where boot_approval_emails is not null;`
(the office then gets no more requests, and that property dispatches as it
did before). Approved requests left unlinked are then never acted on; tell
the office. Turn the setting back on only after steps 5 and 6 above pass again.
