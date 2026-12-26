# boot-release: the motorist pay page

`https://boot-release.vercel.app` is the motorist's pay page. No sticker goes on boots any more (2026-12-24): the agent shows
a pay QR that opens it at one placement (`?d=<id>`). A motorist who comes here directly types the plate and the page finds
the open placement.

- One static file, `index.html`, with no build step. Its API is the `boot-pay` edge function
  (`supabase/functions/boot-pay/index.ts`).
- Flow: enter the plate → read the **Terms and Services** (`_shared/release.ts` `cardTermsText`) and tick "I agree to
  the Terms and Services" (no name, no signature) → **Pay now** (Square checkout) → back here: "An agent is on the way" →
  "The boot has been removed". The tick goes with the checkout request (`agree: true`); boot-pay records it and refuses
  checkout without it.
- It is its own Vercel project, `boot-release` (team `gabebs1-2452s-projects`), not part of the dashboard's `lotlogic`
  project, so the URL stays short. It is **not** deployed by merging to `main`: deploy this folder to that
  project after each change (Vercel CLI from the repo root, `vercel deploy --prod`, linked to `boot-release`: the
  project's Root Directory setting is `boot-release`).
- `boot-pay`'s `BOOT_PAY_PAGE_URL` secret must be `https://boot-release.vercel.app`: Square sends the payer back to
  `<that>?d=<placement id>&paid=1`, and the page polls with `?d=` too.
- Public page: keep notes in this README, not in comments inside `index.html`.
