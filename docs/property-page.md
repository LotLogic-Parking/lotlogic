# The property page

**Read this before changing what someone sees when they open a property in `/app`.** It says
which page each kind of login gets, and, for the simplified page LotLogic and the tow companies
get, where every section of the old page went. The leasing office's own screen (Today and
Vehicles) is in [`office-screen.md`](./office-screen.md).

Gabe, 2026-11-30: "on the mobile app it slides you down all the way, the dashboard is disorganized
with how it displays everything, we need some mockups to simplify and reduce clutter". He approved
the two mockups ("go"): the property page on a laptop and the same page on a phone (the "Simplify"
mockups, `Property.dc.html` and `PropertyPhone.dc.html`). Before this, an admin's page stacked about
nine sections one under another, so on a phone you scrolled for a long time.

## Who gets which page

One component renders every property, `src/pages/ALPRPropertyDetailPage.jsx`. Which page it draws is
decided by `pageModeFor` in `src/lib/propertyPage.js`, from the login and the property:

| Login | Apartment | Stevenson's (classic) | Truck plaza |
|---|---|---|---|
| Leasing office (owner, not a platform admin) | **Office**: Today / Vehicles (`managerOnly`, `office-screen.md`) | **Classic** page, as before 2026-11-11 | Truck-plaza page |
| Platform admin (Gabe, Victor: owner with `is_platform_admin`) | **Simplified page** (this document) | **Classic** page, unchanged | Truck-plaza page |
| Tow company (partner), and an admin in "View as Partner" | **Simplified page** | **Simplified page** | Truck-plaza page |
| LotLogic boot agent | never opens a property (Enforcement and Account only) | | |
| A Truck (tow-company driver login) | never opens a property (Lookup · Requests · Account) | | |

- "Classic" is `CLASSIC_OFFICE_PROPERTY_IDS` in `src/lib/features.js` (Stevenson's only). Every
  owner session there, the platform admin's included, keeps the page exactly as it was; the classic
  sections (In Lot Now, 24-Hour Holds, Plate Detections) are owner-only, so a tow company there gets
  the simplified page.
- A truck plaza keeps its page for everyone (Parking Log, the evidence packages, History). The
  mockup is an apartment page; the plaza screens were not part of it.
- The platform admin reaches a property from Properties (the table's "Open property", or an
  `/app?property=<id>` link); a tow company from Lots ("View property").

## The simplified page

Pure half `src/lib/propertyPage.js` (tests `scripts/propertyPage.test.mjs`); the parts
`src/pages/property/SimpleProperty.jsx`; styles `.pp-*` in `dashboard.html`. It reuses the office
redesign's pieces instead of copies: `CarCard`, `usePhotoViewer` / `PhotoViewer` (photos load with
the session's Bearer header), `PlateCheck` (Today's plate check, in its header form), and every
section the page already had (Requests, the approval queue, Passes, Live, Lot status, Traffic,
Settings), moved, not rewritten.

Top to bottom:

1. **Header**: the property's name; one line with the address, the tow company and the unit count
   (`headerLine`; what is not known is left out); the **enforcement status** (Enforcement on /
   paused until … / starts …, from the property's pauses for an admin and the company-wide pause
   list for a tow company; nothing until they have been read); **Settings**; **+ Parking pass**; and
   **Check a plate** (the answer in words: Registered, Parking pass, Waiting for approval, On hold,
   Not registered, with Request a tow beside Not registered for those who may request).
   - "+ Parking pass" opens the forms that already exist: for a tow company the partner
     registration form (`RegisterPassModal`, auto-approved, as on the Lots card; not in "View as
     Partner", whose token that route refuses); for a platform admin the plate list's add form under
     Parking passes, with the plate field focused.
2. **Needs attention**: one list of everything that needs a person (`buildAttention`), most urgent
   first. Each row is a coloured dot, the plate in bold, one short phrase and a button to the thing.
   The first four show (two on a phone), then "See all N".

   | Dot | Row | From (already read by the page) | Opens |
   |---|---|---|---|
   | orange | boot request waiting · expires 6:12 PM (platform admins) | `GET /boot-approvals?status=pending` | the Boots tab (Enforcement), else the car |
   | red | no parking pass · 9 m to register · here 6 m; parking pass ended; our boot team was sent | presence `on_property` | Now, filtered to that car |
   | red | tow notice not sent to the tow company (platform admins) | `alpr_violations` `dispatch_failed` | Tow notices not sent |
   | red | tow requested 9:12 AM · T-2052 | `GET /apartment/requests?view=active` | Requests, that request |
   | blue | waiting for approval · Unit 214 | the approval queue (`/apartment/passes/permits`) | Parking passes › Needs review, searched for the plate |
   | amber | pass ends 4:30 PM | presence | Now, filtered to that car |
   | blue | unclear read · seen 2:20 PM (platform admins) | the page's recent plate events | Plate reads to check |
   | gray | on hold until 6:00 PM · H-2051; photo requested | open requests | Requests, that request |

   A car with a boot request is listed once, as the boot request. A car on an active hold (no end
   time, or one still ahead) is listed once, as its gray hold row, never as a red "no parking pass"
   row: a hold covers the car, as it does on Lot status and in the plate check. A source that failed to load adds
   nothing (never a guessed row). No backend route was added.
3. **Three tabs**: *On the property now*, *Parking passes*, *History*, and **More**.
   - *On the property now*: **Cards** (photo cards with the status on the photo, the plate, when it
     came in and one line; filters All / No pass / Ends soon / Waiting for approval / Parking pass;
     every photo opens the full-screen viewer) and **List** (the old Passes screen for an admin, the
     old Live screen for a tow company: the rows, the details panel, Request tow, Open pass). A tow
     company also has **Lot status** here (Towable / Do not tow / Ending soon, the CSV). A property
     with no camera says "Cars on the property show here once LotLogic finishes setup." (List adds
     the registered vehicles below for an admin). The List's columns read "Long-term parking passes
     here" and "Other cars here", with a "Long-term parking pass" tag (they said Residents /
     Visitors / Resident before, everywhere, against the naming rule).
   - *Parking passes*: the approval queue (Needs review / Approved / Denied / History, search,
     documents, Approve, Deny, Extend, Void, Request tow). For a platform admin, under it, the
     **Plate list** (every long-term plate on file with Approve, Remove and + Add).
   - *History*: **Activity**, one line per thing that happened (`buildHistory`: cars coming in and
     leaving, parking passes sent, approved, denied and ended, requests placed), newest first; for a
     platform admin also **Visits and busy hours** (the old Traffic tab).
   - **More**: Requests (the hold / tow / photo composer and the open requests); for a platform admin
     also *Plate reads to check* (the old Needs Review, with Dismiss) and *Tow notices not sent* (the
     old Stuck Tows). A place opens in the tabs' panel with "Back", without Needs attention above it.
     Both count plates, one row per plate and every plate (`reviewPlates`, `stuckPlates`): the More
     count, the Needs attention rows and the place's list are the same set, so a row never opens a
     list without its plate. More is a disclosure (`aria-expanded`, `aria-controls`; Escape closes it
     and returns the focus); a place puts the focus on its title, Back on the tab it returns to, and
     the tabs take the arrows, Home and End.
   - **Settings**: the parking rules form; for an owner session the two QR codes and, for platform
     admins only, camera setup (register / remove, the API key); the locked-feature cards.
4. **On a phone (≤ 640 px)**: the header is compact (name, the status as a line, a gear and a +), the
   tabs are a segmented row (Now / Passes / History) beside More, the cards are two across, and the
   page has its own bottom bar, **Properties · Requests · Boots · Account**, in place of the app's
   while it is open (`bottomNavItems`): Properties goes back to the list, Requests opens the app's
   Requests for a login that has that tab (the tow company) and this property's Requests otherwise,
   Boots opens Enforcement and shows only for the logins that have it (Gabe and Victor), Account
   opens Account. Requests carries the app's own Requests badge (App.jsx: a tow company's open tows
   and photos across every property, the confirm cards and join requests), since the app's bar,
   which shows it, is hidden; that is why it opens the app's Requests, the list the count is of
   (this property's Requests stays in More). When this property's Requests sees a change in what the
   badge counts, the app re-counts at once (`requestsBadgeKey`, App.jsx `bumpRequestsBadge`). The bar sits above the iPhone's home indicator
   (`env(safe-area-inset-bottom)`), in Safari and in the app's WebView alike.

Each thing is read once a minute, by one reader (`pagePolls`): the page polls the cars, the passes
and the open requests, and stops one of those while the open view polls it itself and hands each
answer up (Now › List the cars every 30 s, the queue on Parking passes the passes every minute,
Requests its list every 30 s). Check a plate answers from the passes the page holds, which the page
reads again right after it changes one itself (the "+ Parking pass" form closing, the plate list's
add, remove and approve).

The page remembers its tab for the browser tab only (`sessionStorage`), like the office's: a refresh
keeps its place, a new visit opens on *On the property now*. A deep link's `?section=` still works.

### No cameras (decision 2026-11-30)

Gabe: "dont show cameras" (`~/gabe-brain/areas/code/decisions/2026-11-30-dashboard-no-cameras.md`).
The simplified page has no camera tile, chip, count or name: the cards say when the car came in,
the viewer says "Seen …", Needs attention says "seen 2:20 PM", the review list says "Seen …" and
"Held for review" (was "Camera suspended"), the tow-notice list drops the camera's name, the plate
list's hover text says when, and a car's visit lines say when and how long (`visitHistory.js`, which
also serves the office's Vehicles panel). Camera setup stays in Settings, for platform admins only.
The tabs' old screens take a `cameraFree` prop on this page: Now › List (Passes and the tow
company's Live) says "Cars on the property show here once LotLogic finishes setup." where it said
"Once LotLogic installs a camera here…" / "No camera is registered… under Cameras", and History ›
Visits says "From cars seen entering" / "From parking passes filed", "The chart fills in as cars
arrive" and "The next car to drive in appears here". The office's Vehicles panel and Stevenson's
classic page keep their old lines.

### Where every old section went

| Old section (admin's chips / tow company's chips) | New place |
|---|---|
| Header (name, address, Apartment tag, Settings) | Header: name, address · tow company · units, enforcement status, Settings, + Parking pass, Check a plate. The type tag is gone (every page here is an apartment). |
| Passes (admin's default) | On the property now › List |
| Live (tow company) | On the property now › List |
| Lot status (tow company's default) | On the property now › Lot status |
| Traffic (admin) | History › Visits and busy hours |
| Requests | More › Requests (and every request row in Needs attention; Requests on the phone's bar) |
| Parking passes / Visitor passes queue (`log`) | Parking passes tab |
| "All" (admin): QR codes, cameras, the plate list, the queue, review, stuck tows, stacked | Each in its own place: Settings, Settings, Parking passes › Plate list, Parking passes, More, More |
| Approved Plates (+ Add, Approve, Remove, sightings) | Parking passes › Plate list (also "+ Parking pass") |
| Settings form (property type, parking rules) | Settings |
| QR codes (two tiles, Copy link) | Settings |
| ALPR Cameras (register, remove) | Settings, platform admins only |
| Locked feature chips (QR codes, Cameras, Parking passes) | Settings (QR, cameras), Parking passes tab (passes) |
| Needs Review (Dismiss) | More › Plate reads to check, and its rows in Needs attention |
| Stuck Tows | More › Tow notices not sent, and its rows in Needs attention |
| You're-in card (first run) | Above the header, as before |
| Remove-pass confirm | Unchanged |

Nothing was removed: every action, editor and admin-only section is one tap from the tabs, More or
Settings.

## Tests

- `frontend/scripts/propertyPage.test.mjs`: who gets which page, the tabs and places, old sections
  to new places, the header line, Needs attention (merge, order, dedupe, words), History, the phone
  bar. The naming guard (`scripts/portalNaming.test.mjs`) covers `src/lib/propertyPage.js` and
  `src/pages/property/`.
- `tests/e2e/property-page.spec.ts` (sample data, `tests/fixtures/dashboardWorld.ts`): an admin opens
  a property and sees Needs attention and the three tabs; every old section is reachable; a Needs
  attention row opens its thing; Check a plate and + Parking pass; a deep link; 390 px with the
  bottom bar and no sideways scroll; no camera text and only "parking pass" on Now › Cards, Now ›
  List, Parking passes, History › Activity and › Visits, and every More place, at Mayfield (cameras)
  and The Volaire (none); one read per thing (Check a plate, Now › List, Parking passes, Requests,
  on a fake clock); plate reads and tow notices counted in plates everywhere; the keyboard (More,
  the focus, Home / End). As the tow company (N Style Towing, the `partner` login in
  `dashboardWorld.ts`): the simplified page at Mayfield (cameras) and Fort Mill (none) with no camera,
  fee or revenue on Now › Cards, Now › List, History and Requests; Settings without QR codes or an
  upsell; and on a phone the bar's Requests badge. Screenshots in `tests/test-results/dash-screens/`
  (`property-simple-admin-*`).
- `tests/e2e/passes-screens.spec.ts` opens the admin's rows at `?section=passes` (Now › List) and
  `tests/e2e/dashboard-qr.spec.ts` the QR codes at `?section=all` (Settings).
