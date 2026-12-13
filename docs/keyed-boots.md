# Keyed boots and the evidence trail

A keyed boot (`boots.model = 'keyed'`) is an ordinary wheel boot with a number on it and a key to match:
no motor, no sensor puck, no LTE. It is what LotLogic fields today. The portal does not move it; it
records what the agent did, so every boot has an evidence trail if it is ever disputed.

Schema: `lotlogic-backend/migrations/20261211150000_keyed_boots.sql`.
Code: `supabase/functions/boot-portal/{index,puck,cash}.ts`, `boot-pay/index.ts`,
`frontend/src/agent/logic.js`, `frontend/src/pages/EnforcementPage.jsx`.

It is handled like a boot_00 with no combination (`byHand` in `_shared/boot.ts`): placed active at once,
released with no command, taken off by an agent who marks it removed. Open / store / setup Wi-Fi are refused.

## Lifecycle

| Step | Who | What is recorded |
|---|---|---|
| Add | LotLogic admin | Enforcement tab → **Add boot**, kind *Regular boot (key lock)*, named by the number on the boot. It gets a QR code (`boots.qr_code`) for the sticker; there is no setup line. |
| Place | Agent | The four steps. Step 3 needs **three photos**: plate close-up (`plate_photo_path`), boot on the wheel (`lock_photo_url`), the car where it is parked (`scene_photo_path`). Step 4: the agent's name, signature and attestation. Phone GPS and time are stored with it. |
| Pay by card | Motorist | Scans the QR code and pays (Square), as for any boot. The pay page then says an agent is on the way (`lock: "key"`, `agent_removes: true`). |
| Pay in cash | Agent + motorist | Boot page → **Take cash** (`POST /boot-portal/cash`). The agent enters the amount (at least the fee; less is a waiver, dispatch only). The motorist reads the release of liability (`cash.ts motoristReleaseText`), prints their name and signs on the agent's phone. Stored: `paid_amount_cents`, `paid_at`, `cash_received_by`, `cash_lat/lon`, `motorist_release_{name,signature_path,text,at}`, `motorist_release_via = 'agent'`; `release_reason = 'cash'`; a `paid_cash` boot event. Shares are split as for a card payment. |
| Waive / emergency | Dispatch / any agent | As for other boots; no command is sent. |
| Removed | Agent | **Mark removed**: time, agent and phone GPS on the `removed` event. |

The payments log lists cash rows as *Cash to …*, not as "not found in Square". If a card checkout the
motorist had started is also paid, the row says *Paid in cash and by card: refund one*.

## Open items

- **Release wording is a draft** (`RELEASE_VERSION = draft-2026-12-11` in `boot-portal/cash.ts`, mirrored in
  `frontend/src/agent/logic.js`). Get it reviewed by counsel; change the text and the version together.
- **Phase 2:** the motorist signs the same release on the QR pay page before paying by card
  (`motorist_release_via = 'pay_page'`). The pay page is not in this repo.
- **Phase 3:** Zelle through the QR page, confirmed by dispatch (Zelle has no API to confirm payment).
