# The property page

**Read this before changing what someone sees when they open a property in `/app`.** It says
which page each kind of login gets; for the simplified page the tow companies get, where every
section of the old page went; and for LotLogic's own screen (the office's Today | On Property with a
More menu), where each of those sections went for a platform admin. The leasing office's own
screen (Today and On Property) is in [`office-screen.md`](./office-screen.md).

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
| Leasing office (owner, not a platform admin) | **Office**: Today / On Property (`managerOnly`, `office-screen.md`) | **Classic** page, as before 2026-11-11 | Truck-plaza page |
| Platform admin (Gabe, Victor: owner with `is_platform_admin`) | **LotLogic's screen**: the office's Today / On Property + More (`pageModeFor` `'lotlogic'`, below) | **Classic** page, unchanged | Truck-plaza page |
| Tow company (partner), and an admin in "View as Partner" | **Simplified page** | **Simplified page** | Truck-plaza page |
| LotLogic boot agent | never opens a property (Enforcement and Account only) | | |
| A Truck (tow-company driver login) | never opens a property (Lookup · Requests · Account) | | |

- "Classic" is `CLASSIC_OFFICE_PROPERTY_IDS` in `src/lib/features.js` (Stevenson's only). Every
  owner session there, the platform admin's included, keeps the page exactly as it was; the classic
  sections (In Lot Now, 24-Hour Holds, Plate Detections) are owner-only, so a tow company there gets
  the simplified page.
- A truck plaza keeps its page for everyone (Parking Log, the evidence packages, History). The
  mockup is an apartment page; the plaza screens were not part of it.
- "View as Partner" runs on the tow company's session (`_role` `'partner'`), so an admin viewing as
  a partner gets the simplified page, exactly as the tow company does.
- The platform admin reaches a property from Properties (the table's "Open property", or an
  `/app?property=<id>` link); a tow company from Lots ("View property").

## LotLogic's screen (platform admins at an apartment, since 2026-11-30)

Gabe, 2026-11-30: "I want the office redesign for our side as well", chosen option "Office screen is
our page"; and "dont want cameras on there". A platform admin (not in View as Partner) who opens an
apartment lands on the same **Today | On Property** screen the leasing office sees (since 2026-12-02 the day ribbon and the day in periods, `office-screen.md`): *Needs an
answer*, the photo cards, the full-screen photo viewer, Check a plate and Pause enforcement
(`OfficeToday` / `OfficeOnProperty` with `audience="lotlogic"` and `cameraFree`). `data-testid=
"property-office-admin"`. App.jsx did not change: `officeMode` stays false for an admin, so the admin
header, the admin nav and the app's own bottom bar stay (no property bottom bar).

**More**, beside the Today | On Property switch (`moreItemsFor({ lotlogic: true })`, the same disclosure
as the simplified page's, `MoreMenu`), in this order:

| More item | What opens (a place with Back, its title takes the focus) |
|---|---|
| Settings | The parking rules form (with the read-only property type) and the two QR codes. **No camera setup.** |
| Plate reads to check | The old Needs Review, one row per plate, Dismiss (count per plate in the menu) |
| Tow notices not sent | The old Stuck Tows, one row per plate (count per plate in the menu) |
| Requests | This property's requests, read-only (the composer is the office's) (count in the menu) |
| Parking passes | The approval queue (titled "Approval queue") and, under it, the Plate list (+ Add, Approve, Remove). At a property without parking passes (`features.passes === false`) the upsell card, titled "Parking passes" (`UpsellPanel title`; elsewhere it keeps the chip's label) |
| History | Activity, and Visits and busy hours |
| Send a boot request | The Enforcement tab's sending side for this property alone (`BootRequestsSection properties={[property]} cameraFree remember={false}`: it picks the one property, no picker; a car card's photo button reads "Open the photo of PLATE full screen") |

Why the boot request place reuses `BootRequestsSection` rather than a link to Enforcement: a
one-property list is picked for you and shown by name, it keeps the admin on the property, and a link
would need new App.jsx deep-link plumbing, would write Enforcement's remembered property by hand, and
would not exist for an admin without the Enforcement tab. It takes two optional props, the Enforcement
tab's defaults unchanged: `cameraFree` (no camera word in the car cards' names) and `remember={false}`
(it neither reads nor writes `lotlogic_boot_request_property`, so opening it leaves the property the
Enforcement tab last had picked).

The car panel's "Open in Registrations" opens More › Parking passes, and the place's title takes the
focus as from More.

Copy (data-driven, the office's words unchanged): *Needs an answer* (office: *Needs your answer*),
*Waiting for approval* on a car's status and its Resident / Visitor line (office: *Waiting for you*),
"the office's answer" and "The office answered: Enforce" in the car panel, and on a boot request card "Expires 6:12 PM if the office does not answer · the car
will not be booted" and "Waiting on the office to answer." (office: "if you do nothing", "An admin or
manager of the property answers this.").

Who may do what, checked against the backend (lotlogic-backend `origin/main`; a platform admin is
`subject.is_unrestricted`, `assert_property_access` ignores `min_role` for it, `/auth/me` gives it
`role = 'platform_admin'` at every property):

| Action | Backend | LotLogic's screen |
|---|---|---|
| Registrations: read, Approve, Deny | `apartment_passes.py` (`_assert_property_scope`, `min_role` ignored) | Shown, as for the office |
| Cars here, On Property, a car's visits, documents, the week's summary | presence / timeline / history / `apartment_docs` / summary routes | Shown |
| Pause enforcement, End now, Cancel | `enforcement_pauses.py` `_scope(write=True)` → `min_role='admin'`, ignored | **Shown** (`canPause` is the property's admin or `audience="lotlogic"`), as on the Properties panel |
| Hold a car, Request a tow (Today, beside Not registered, the car panel) | `POST /apartment/requests` would accept it | **Hidden**: they open the Requests composer, which renders for the property's admin and manager only (`RequestsSection`), so the button would open nothing; same as the simplified page |
| Boot request: Approve boot / Deny | `boot_approvals.py`: `_is_office` is false for a platform admin, `can_decide` false, decide answers 404 | **Never shown**: the card says "Waiting on the office to answer." |
| Boot request photos | `assert_boot_sender` lets a platform admin through | Shown in the viewer ("Seen …") |
| Send a boot request | `/boot-approvals*` sender routes, a platform admin is a sender everywhere | More › Send a boot request |

Reads: Today and On Property read the cars and the boot requests through one loader the page holds (`useOfficeDay`), and Today the pauses itself, so the page's
own feeds do not (`pagePolls(pp, { lotlogic: true })`: the passes only on History, the open requests
for More's count except on Requests). The tab ('today' | 'vehicles') is remembered for the browser
tab in its own key, `lotlogic_pp_office_tab`. A deep link's `?section=` still works
(`viewForSection(…, { lotlogic: true })`): `passes` / `live` open On Property, `log` Parking passes,
`traffic` History › Visits, `all` / `qr` / `settings` / `cameras` open Settings.

### Where every simplified-page section went for a platform admin

| Simplified page (admin) | LotLogic's screen |
|---|---|
| Header, enforcement status, Check a plate | The office's header (name, address · Towing by, status on Today); Check a plate is a Today action |
| Needs attention | Today's *Needs an answer* (boot requests, registrations), the tiles, the open requests line; plate reads and tow notices are counted in More |
| On the property now › Cards | Today › On the property now |
| On the property now › List (the Passes rows) | On Property (the shared clock, the car panel). The Passes rows remain only at Stevenson's |
| Parking passes tab (queue + Plate list) | More › Parking passes |
| History tab | More › History |
| More › Requests / Plate reads to check / Tow notices not sent | More, same names |
| Settings (rules, QR codes, camera setup) | More › Settings, **without camera setup** |
| + Parking pass | More › Parking passes › Plate list › + Add |
| (Enforcement tab, any property) | More › Send a boot request, for this property |

### Camera setup: where it can still be reached

Camera setup (register, remove, the API key) is `camerasEl` in `ALPRPropertyDetailPage.jsx`; nothing
else calls `db.registerALPRCamera` / `removeALPRCamera`. Since 2026-11-30 it is **not reachable at any
apartment from the dashboard**: LotLogic's screen has no camera section (a `?section=cameras` link
opens Settings without it), and the simplified page's Settings no longer has the lines (only a tow
company or View as Partner opens that page now). An admin still reaches it on the classic page only:
**Stevenson's and every truck plaza**, under Settings or the All chip. Read-only camera health stays
for admins on Admin › Today ("camera gone quiet") and the admin Properties table. Installing or
re-keying a camera at an apartment now needs a new decision (or the backend / database).

## The simplified page

Since 2026-11-30 only the tow companies (and an admin in View as Partner) get this page. Where the
text below says "for a platform admin", it describes the page as it was for admins before LotLogic's
screen; those owner-only branches (+ Parking pass for an admin, the boot / tow-notice / plate-read
rows in Needs attention, review and stuck in its More) are no longer reached and are left for a
separate cleanup.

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

Gabe: "dont show cameras" (`~/gabe-brain/areas/code/decisions/2026-11-30-dashboard-no-cameras.md`),
and for LotLogic's screen, "dont want cameras on there".
The simplified page has no camera tile, chip, count or name: the cards say when the car came in,
the viewer says "Seen …", Needs attention says "seen 2:20 PM", the review list says "Seen …" and
"Held for review" (was "Camera suspended"), the tow-notice list drops the camera's name, the plate
list's hover text says when, and a car's visit lines say when and how long (`visitHistory.js`, which
also serves the office's car panel). Settings has no camera setup (see "Camera setup: where it
can still be reached" above).
The tabs' old screens take a `cameraFree` prop on this page: Now › List (Passes and the tow
company's Live) says "Cars on the property show here once LotLogic finishes setup." where it said
"Once LotLogic installs a camera here…" / "No camera is registered… under Cameras", and History ›
Visits says "From cars seen entering" / "From parking passes filed", "The chart fills in as cars
arrive" and "The next car to drive in appears here". The office's car panel and Stevenson's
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
| ALPR Cameras (register, remove) | Not on this page (see "Camera setup: where it can still be reached") |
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
- `frontend/scripts/propertyPage.test.mjs` also covers `pageModeFor`'s `'lotlogic'` (which login gets
  which page, View as Partner included), LotLogic's More (seven places, none a camera),
  `viewForSection` / `allowedView` / `pagePolls` with `lotlogic`; `officeCars`, `bootRequests` and
  `officeToday` tests cover the LotLogic words and that the office's are unchanged.
- `tests/e2e/property-office-admin.spec.ts` (LotLogic's screen): at Mayfield (cameras) and The Volaire
  (none) the admin lands on Today, On Property opens (a car's panel, or the registered vehicles), every
  More item opens its place, and no banned word, camera word or name, or fee shows anywhere; the boot
  request waits on the office with no Approve boot / Deny and no decide call; Pause shown, Hold / Tow
  hidden; Approve posts; plate reads and tow notices counted per plate; the keyboard; deep links
  (`?section=cameras` opens Settings without camera setup); one read a minute; axe in both themes;
  Stevenson's stays classic; View as Partner and the tow company keep the simplified page; 390 px and
  an iPhone case. Screenshots `admin-office-*` in `tests/test-results/dash-screens/`.
- `tests/e2e/property-page.spec.ts` (sample data, `tests/fixtures/dashboardWorld.ts`), as the tow
  company (N Style Towing, the `partner` login in `dashboardWorld.ts`): the simplified page at
  Mayfield (cameras) and Fort Mill (none) with no camera, fee or revenue on Now › Cards, Now › List,
  History and Requests; the keyboard (More, the focus, Home / End); Escape outside More; Settings
  without QR codes or an upsell; and on a phone the bar's Requests badge.
- `tests/e2e/passes-screens.spec.ts` opens the admin's Passes rows at Stevenson's (`?section=passes`,
  the only place an admin still has them) and `tests/e2e/dashboard-qr.spec.ts` the QR codes at
  `?section=all` (LotLogic's More › Settings).
