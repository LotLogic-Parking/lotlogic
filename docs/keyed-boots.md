# Keyed boots and the evidence trail

LotLogic fields **keyed boots only**: ordinary wheel boots with a number painted on them and a key to match. No motor,
no sensor puck, no LTE. The portal never moves a boot; it records what the agent and the motorist did, so every boot
has an evidence trail if it is ever disputed. (The motor boot and the boot_00 sensor puck were removed on 2026-12-14:
`boot-report` was deleted, Puck 01 retired and its audio deleted. Their old records stay in the database.)

Schema: `lotlogic-backend/migrations/20261211150000_keyed_boots.sql`, `20261214120000_keyed_only.sql`.
Code: `supabase/functions/boot-portal/` (agents), `boot-pay/` (motorist), `_shared/release.ts` (the release wording),
`frontend/src/agent/logic.js` + `frontend/src/pages/EnforcementPage.jsx` (agent screens), `boot-release/` (pay page).

## Lifecycle

| Step | Who | What is recorded |
|---|---|---|
| Add | LotLogic admin | Enforcement tab → **Add boot**, named by the number on the boot. It gets an 8-character code (`boots.qr_code`) and a QR sticker to print: `https://boot-release.vercel.app/?c=<code>`, with the code printed under it. |
| Place | Agent | Four steps: property → vehicle (plate **typed** by the agent, state, make, model, color, spot) → boot + **one wide photo of the boot on the car** (`lock_photo_url`) → the agent's name, signature and attestation. Phone GPS and time are stored. The placement is `active` at once. |
| Pay by card | Motorist | Scans the QR code (or types the code at boot-release.vercel.app). Reads the **release of liability** (`cardReleaseText`), prints their name, signs, ticks "I agree" (`POST /boot-pay {action:"sign"}`: `motorist_release_*`, `motorist_release_via = 'pay_page'`, a `release_signed` event with IP and device). Only then **Pay now** opens Square checkout; boot-pay refuses checkout until the release is signed. Paid → `release_authorized`; the page says an agent is on the way. |
| Pay in cash | Agent + motorist | Boot page → **Take cash** (`POST /boot-portal/cash`). The agent enters the amount (at least the fee; less is a waiver, dispatch only). The motorist reads the release (`cashReleaseText`), prints their name and signs on the agent's phone. Stored: `paid_amount_cents`, `paid_at`, `cash_received_by`, `cash_lat/lon`, `motorist_release_*`, `motorist_release_via = 'agent'`; `release_reason = 'cash'`; a `paid_cash` event. Shares are split as for a card payment. |
| Waive / emergency | Dispatch / any agent | Release without payment (dispatch, with a reason) or emergency release (any agent, a reason and 20+ characters, logged as `emergency_release`). |
| Removed | Agent | **Mark removed**: time, agent and phone GPS on the `removed` event; the placement becomes `unlocked`. |

The payments log lists cash rows as *Cash to …*. If a card checkout the motorist had started is also paid, the row
says *Paid in cash and by card: refund one*. The admin Today panel flags a boot paid more than 10 minutes ago that no
agent has marked removed yet.

## Deploying

- `boot-portal` deploys from CI on merge to `main` (`.github/workflows/auto-deploy-boot-portal.yml`).
- `boot-pay` is deployed by hand on purpose (a portal change never redeploys the payment path).
- The pay page `boot-release/` is its own Vercel project, `boot-release`, deployed by hand (see its README).
  `boot-pay`'s `BOOT_PAY_PAGE_URL` secret must be `https://boot-release.vercel.app`.

## Open items

- **Release wording is a draft** (`RELEASE_VERSION = draft-2026-12-14` in `_shared/release.ts`, mirrored in
  `frontend/src/agent/logic.js`). Get it reviewed by counsel; change the text and the version together.
- **Zelle** through the pay page is not built: Zelle has no API to confirm a payment, so dispatch would confirm each one.
