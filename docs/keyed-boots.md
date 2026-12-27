# Keyed boots and the evidence trail

LotLogic fields **keyed boots only**: ordinary wheel boots with a number painted on them and a key to match. No motor,
no sensor puck, no LTE. **Boots are not registered or assigned** (owner, 2026-12-14): an agent puts any boot on a car,
and the record is the *placement* (`boot_deployments`), not the boot. The portal never moves a boot; it records what the
agent and the motorist did, so every placement has an evidence trail if it is ever disputed. (The motor boot and the boot_00 sensor puck were removed on 2026-12-14:
`boot-report` was deleted, Puck 01 retired and its audio deleted. Their old records stay in the database.)

Schema: `lotlogic-backend/migrations/20261211150000_keyed_boots.sql`, `20261214120000_keyed_only.sql`,
`20261214160000_boot_placements_without_boots.sql` (placements without a boot row, `boot_number`, one open placement
per plate).
Code: `supabase/functions/boot-portal/` (agents), `boot-pay/` (motorist), `_shared/release.ts` (the release wording),
`frontend/src/agent/logic.js` + `frontend/src/pages/EnforcementPage.jsx` (agent screens), `boot-release/` (pay page).

## Lifecycle

| Step | Who | What is recorded |
|---|---|---|
| Pay QR | Agent | No pay sticker goes on the boot any more (owner, 2026-12-24); the sticker still goes on the window. At the car the agent opens the boot and taps **Show pay QR**: a QR of the pay page opened at that one placement (`https://boot-release.vercel.app/?d=<id>`). The agent may change the amount first (boot-portal `POST /fee`, any amount). Or **Take cash**. Card at the car is off since Square closed (2026-12-27): boot-portal `/card` and `/card-recent` answer `410 card_off` until Stripe Terminal is built. |
| Place | Agent | One page, then a signature (owner, 2026-12-18): the property (the agent's only one, else the last one they booted at), then the agent fits the boot, puts the sticker on the window, and takes **two photos**: the **plate** (`plate_photo_path`) and the **boot on the car with the sticker on the window** (`lock_photo_url`). boot-portal `read-plate` sends the plate photo to Plate Recognizer (`plate_read.ts`) and fills in the plate, state, make, model and color; the agent fixes the plate if it was misread, or types it when nothing could be read (the reader's plate is kept on the `driver_signed` event as `plate_read` when it was changed). The boot number, vehicle, location and notes are optional, under *More details*. **Submit**, then the agent **signs** the attestation under their account name to confirm. Phone GPS and time are stored. The placement is `active` at once and the screen opens it. A plate can have only one open placement. |
| Pay by card | Motorist | Scans the agent's pay QR, which opens the page at the placement (`?d=`), or goes to boot-release.vercel.app. Either way the motorist **types the plate**, and it must match the plate on the boot submission (owner, 2026-12-24): by id, boot-pay refuses a `?d=` read or a checkout whose `plate` is not the placement's (`404 plate_mismatch`); without the id it finds the open placement by plate (`GET /boot-pay?plate=`). The typed plate is kept in the tab (sessionStorage), never in the URL. Reads the **Terms and Services** (`cardTermsText`) and ticks "I agree to the Terms and Services": no name, no signature (owner, 2026-12-16). Only then is **Pay now** enabled; it sends `POST /boot-pay {action:"checkout", agree:true}`, which records the agreement (`motorist_release_text` / `_at`, `motorist_release_via = 'pay_page'`, a `release_signed` event with `method: "terms_tick"`, IP and device) and opens a Stripe Checkout Session (`_shared/stripe.ts`; boot-pay `/stripe-webhook` marks it paid). boot-pay refuses checkout without `agree`. Paid → `release_authorized`; the page says an agent is on the way. |
| Pay in cash | Agent + motorist | Placement page → **Take cash** (`POST /boot-portal/cash`). The agent enters the amount (at least the fee; less is a waiver, dispatch only). The motorist reads the release (`cashReleaseText`), prints their name and signs on the agent's phone. Stored: `paid_amount_cents`, `paid_at`, `cash_received_by`, `cash_lat/lon`, `motorist_release_*`, `motorist_release_via = 'agent'`; `release_reason = 'cash'`; a `paid_cash` event. Shares are split as for a card payment. |
| Waive / emergency | Dispatch / any agent | Release without payment (dispatch, with a reason) or emergency release (any agent, a reason and 20+ characters, logged as `emergency_release`). |
| Removed | Agent | **Mark removed**: time, agent and phone GPS on the `removed` event; the placement becomes `unlocked`. |

The payments log lists cash rows as *Cash to …*. If a card checkout the motorist had started is also paid, the row
says *Paid in cash and by card: refund one*. The admin Today panel flags a placement paid more than 10 minutes ago that
no agent has marked removed yet.

Anyone can type a plate on the pay page and see whether that car is booted, with the plate masked (`ZR•••12`), the
vehicle, the property and the fee. (Written when one sticker went on every boot; since 2026-12-24 the agent shows a per-boot pay QR instead.)

## Deploying

- `boot-portal` deploys from CI on merge to `main` (`.github/workflows/auto-deploy-boot-portal.yml`).
- `boot-pay` is deployed by hand on purpose (a portal change never redeploys the payment path).
- The pay page `boot-release/` is its own Vercel project, `boot-release`, deployed by hand (see its README).
  `boot-pay`'s `BOOT_PAY_PAGE_URL` secret must be `https://boot-release.vercel.app`.

## Open items

- **Make, model and color** need Plate Recognizer's MMC add-on. The plan has it; the cameras stopped asking for it on
  2026-11-10 (`PR_MMC_ENABLED=false` on camera-snapshot), which does not affect `read-plate`. If the add-on ever lapses,
  `read-plate` reads the plate and state only, and the vehicle stays blank unless the agent types it.

- **Release wording is a draft** (`RELEASE_VERSION = draft-2026-12-14.2` in `_shared/release.ts`, mirrored in
  `frontend/src/agent/logic.js`). Get it reviewed by counsel; change the text and the version together.
  The card Terms and Services are versioned apart (`CARD_TERMS_VERSION = draft-2026-12-16.1`) and are a draft too.
- **Zelle** through the pay page is not built: Zelle has no API to confirm a payment, so dispatch would confirm each one.

## Marking a boot removed (owner, 2026-12-24)

**Mark removed** opens a short form. The agent must give the **time the boot came off** (pre-filled with now; a time later than now is read as yesterday), the **amount collected** (card and cash, $0 if nothing; pre-filled with what was paid) and **whether a tow was dispatched** (Yes / No, no default). **Notes** are optional. boot-portal `POST /removed` checks the same (`boot-portal/removal.ts`: time within the last day and not in the future, amount 0 to $5,000, tow a yes or no). It appends one line to the placement's notes, e.g. `Removed 12/24, 9:40 PM · collected $150.00 · tow dispatched: no · <note>`, and stores the fields on the `removed` event. `unlocked_at` stays the server clock.

## Dispatch tow (owner, 2026-12-24)

On a boot that is on the car and unpaid, any agent sees **Dispatch tow** (second, after Show pay QR). It asks once, then boot-portal `POST /tow` texts the property's tow company (`properties.tow_company_id` -> `enforcement_partners.phone`) from `TWILIO_FROM_NUMBER`: plate and state, vehicle, property and address, boot number, when booted, the agent, a map link, and the boot photo (a 7-day signed link, as MMS). Marcus at **Advance Towing CLT** (+1 980-529-5237) is the tow company for 4 Seasons, 3720 North Tryon and 5015 North Tryon. It records a `tow_dispatched` event (who, company, Twilio message id) and a notes line, once per boot; the button is then gone, the boot shows "Tow dispatched at ...", and Mark removed starts with "tow dispatched: yes". A property with no tow company, or a failed text, says so and tells the agent to call.

### Tow confirmation and cancellation (owner, 2026-12-24)

- The tow text ends "Reply TOW-<ref> to confirm." (`towRef`: the first 12 hex of the placement id). Replies to the 877 number go to the backend's `/violations/sms-webhook` (lotlogic-backend `routers/violations.py`). It records a `tow_confirmed` boot event when the reply comes from that property's tow company phone and the boot is still on, texts back "Tow confirmed for <plate>", and says "do not tow" if the boot is already off. The agent's notice turns to "Tow confirmed at ...".
- Taking off a boot a tow was dispatched for: Mark removed asks "Was the car towed?" instead of "Was a tow dispatched?". **No** texts the tow company "TOW CANCELLED - do not tow" (`tow_cancelled` event; a failed text logs `tow_cancel_failed` and tells the agent to call). **Yes** sends nothing.

### The tow company's side (owner, 2026-12-24)

- The tow text says "Reply YES to confirm, or open your tow requests: lotlogicparking.com/app?tab=boottows". A one-word YES (Y, OK, 10-4, thumbs-up...) confirms the company's oldest open request (backend `_confirm_next_boot_tow`) and replies with the ETA link and how many more are open; `TOW-<ref>` still confirms a specific one.
- **Boot tows** tab (`frontend/src/pages/BootTowsPage.jsx`, tow-company logins on portal properties): open requests at the properties the company tows for (`properties.tow_company_id`), and ones cancelled in the last 6 h. **Confirm tow** (boot-portal `POST /tow-confirm`), then **Send my location for the ETA**. Reads boot-portal `GET /tow-requests`.
- ETA: `lotlogicparking.com/eta?t=<token>` (`frontend/eta.html`) or the tab's button posts the phone's location to boot-portal `/tow-eta` (public, by the dispatch's `eta_token`, 12 h, boot still on). No routing service: straight line x1.3, 50 km/h for the first 8 km then 80, plus 3 min. Kept as a `tow_eta` event; the agent sees "Truck ETA about 11 min (around ...)".

### Payments on Stripe (owner, 2026-12-27: "pivoting to stripe because square is done")

- The pay QR opens a **Stripe Checkout Session** (boot-pay `checkout`), amount = the placement's `fee_cents`, metadata `boot_deployment_id`. Apple Pay / Google Pay / cards come from the Dashboard's payment-method settings (no `payment_method_types`).
- boot-pay `POST /stripe-webhook` (signature checked with `STRIPE_WEBHOOK_SECRET`): `checkout.session.completed` / `async_payment_succeeded` with `payment_status = paid` → `boot_mark_paid`; `refund.*` → `boot_record_refund`. The page's status poll asks Stripe directly if a webhook is late.
- Changing the amount (boot-portal `POST /fee`) expires the open session. If a motorist still pays an old one, the webhook takes it when it covers the new amount and logs it otherwise.
- The Payments log lists Stripe PaymentIntents (card, fee, refunds, receipt, "Open in Stripe") joined to boots.
- The `square_*` columns now hold Stripe ids (`square_order_id` = Checkout Session, `square_payment_id` = PaymentIntent); renaming them is a later migration.
- Secrets on boot-pay and boot-portal: `STRIPE_SECRET_KEY` (a restricted key is better), `STRIPE_WEBHOOK_SECRET`.
- Not built yet: card at the car (Stripe Terminal), Connect payouts.

