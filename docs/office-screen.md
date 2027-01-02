# The leasing-office screen

**Read this before changing what a property manager sees in `/app`.** It says
who the office screen is for, which code decides it, and why it looks the way
it does. Last changed 2027-01-02 (a strip mall's office gets Cameras | Boots). The same write-up, with comments,
is at <https://claude.ai/artifact/TcavLLM82kDvUqWJfpe7qm>.

## Who sees it

A leasing office signs in as an owner (`lot_owners`) who is **not** a platform
admin. Two flags decide what they get:

| Flag | Where | True when |
|---|---|---|
| `managerOnly` | `src/pages/ALPRPropertyDetailPage.jsx` | owner, not platform admin, and this property is not classic |
| `officeMode` | `src/App.jsx` | owner, not platform admin, not "View as Partner", and **every** property on the account is non-classic |
| `officeSingle` | `src/App.jsx` | `officeMode` and exactly one property |

The same Today | On Property also serves one other login since 2026-11-30:

| Login | Where | Gets |
|---|---|---|
| LotLogic platform admin (Gabe, Victor), not in "View as Partner", at an apartment that is not classic | `pageModeFor` → `'lotlogic'` (`src/lib/propertyPage.js`), rendered by `ALPRPropertyDetailPage.jsx` | **LotLogic's screen**: this Today and On Property (`audience="lotlogic"`), with LotLogic's places behind a More menu beside the switch. `managerOnly` and `officeMode` stay false, so the admin header, nav and bottom bar stay. Details in [`property-page.md`](./property-page.md) |

"Classic" means the property is in `CLASSIC_OFFICE_PROPERTY_IDS`
(`src/lib/features.js`). Today that is Stevenson's only, which keeps the page
as it was before 2026-11-11 (Gabe: "change Stevensons back to how it was, this
was for Memorial and future properties"). Tow-company accounts (and an admin in "View as Partner")
never get the office screen: they get the simplified property page (header, one "Needs attention"
list, three tabs). Platform admins got that page for a few hours on 2026-11-30 and now get LotLogic's
screen above (Gabe: "I want the office redesign for our side as well"). The full role table is in
[`property-page.md`](./property-page.md). The office's own screen did not change with either.

## A strip mall's office: Cameras | Boots (2027-01-02)

A strip mall (`properties.is_strip_mall`, set by a LotLogic admin in Admin → Properties) takes no parking
passes, so its office does not get Today | On Property. It gets `src/pages/office/StripMallPage.jsx`
(owner, 2027-01-02: "a management page for strip mall owners where they can see their cameras and the
recordings of the cameras that record, they should also be able to see boots placed on those properties").
`ALPRPropertiesPage` opens it when the login is an office (`officeMode`) and `/auth/me` says the property is a
strip mall (`stripMallOffice`, `src/lib/stripMall.js`). LotLogic's admins and the tow company keep their own
property pages.

- **Cameras**: the live view and pan/tilt of each of the property's cameras (`LiveCameras` on a pass that
  opens only this property's cameras), then **Recordings** (`CameraMotion`): the one-minute clips of the
  cameras the runner records (today the ones named Dumpster), by day, 60 at a time with "Show earlier
  recordings", each saying which camera it came from when more than one records. Kept 30 days.
- **Boots**: every boot LotLogic placed on the lot, newest first, by day: the plate, the vehicle, when it
  was booted, the boot number if the agent typed one, the agent's two photos, and whether it is *On the car*,
  *Cleared to come off* (released, waiting for the agent) or *Removed* with its time. The switch counts the
  boots still on cars. Cancelled placements are not shown. **No fee, no amount, and not how a boot was
  released**: the function never reads a money column (`supabase/functions/office-cameras/boots.ts`).
- Everything comes from the `office-cameras` edge function (`GET cameras | pass | motion | boots`), which
  checks the caller against the backend's `/auth/me`: an active member of that property's office, any role, or
  a LotLogic admin. It is **deployed by hand** (`supabase functions deploy office-cameras`).
- A strip mall's owner gets a login the way any office does: a LotLogic admin invites them to the
  property's team (Account → the property's Team, `POST /properties/{id}/members/invite`).

## What the office gets

At an apartment, the property's header shows its name, one line with its address and "Towing by"
and its tow company (`towPartnerName`, e.g. "4912 Daybreak Dr · Towing by NMLD Towing"; no "Towing by"
when the name is not known), on Today the **enforcement status** (*Enforcement on*, green;
*Enforcement paused until Wed 6:00 PM*, solid blue, from a running pause; *Enforcement starts
Jan 1, 2027* before the property's go-live; nothing until the pauses have been read, so a pause is
never hidden behind a guessed "on"), **More**, and a **Today | On Property** switch (On Property
shows how many cars are here). Truck plazas keep their page as it was. Since 2026-12-02 the look
follows the R5 mockup the owner approved (spec
`docs/superpowers/specs/2026-12-02-office-day-timeline-design.md`).

- On these two screens every car says **Resident** or **Visitor** with a glyph (a house, a ticket
  for a visitor with a parking pass, a red triangle for one without): "Resident · Unit 4916",
  "Visitor · Parking pass from Unit 4930 · until 9:12 PM", "Visitor · No parking pass". What a
  visitor holds is still only a *parking pass* (CLAUDE.md, office-dashboard exception;
  `VISITOR_WORD` in `src/lib/carIdentity.js` turns every one into "Guest"). Visitors come first
  and loud; residents are quiet. No camera name, count or health and no money anywhere.
- Both tabs read the same data once (`src/pages/office/day/useOfficeDay.js`, held by
  `ALPRPropertyDetailPage`): `/apartment/passes/presence` every 30 s while visible (none at a
  property with no camera), `/boot-approvals` in every status, the open requests and
  `/apartment/passes/permits`. The picked car is shared: pick it on Today and it is still picked on
  On Property.
- **Today** is the home screen (`src/pages/office/OfficeToday.jsx` with
  `src/pages/office/day/OfficeTodayDay.jsx`; pure halves `src/lib/dayParts.js`,
  `src/lib/sunTimes.js`, `src/lib/carIdentity.js`, `src/lib/dayTimeline.js`,
  `src/lib/carStory.js`), top to bottom:
  - the pause banners (see "Enforcement pause").
  - the date and part of the day ("Tuesday, December 1 · Evening · 6:37 PM"), the headline
    ("3 visitors have no parking pass." / "Every visitor has a parking pass."), the boot request
    waiting ("Boot request · JHV6706 is waiting for your answer by 6:03 PM · See it", or "No boot
    request is waiting for your answer."), and "6 visitors came in · 35 residents".
  - **The day**: 24 hour blocks from 12 AM to 12 AM over the real daylight (sunrise and sunset from
    the property's `lat` / `lng`; no shading without them), the parts of the day above their
    hours, Now, visitors as pins and residents as small grey dots, "Last night" for cars still here
    from yesterday, the picked car's stay as a bar. Hover or focus an hour (press and drag on a
    phone) for the readout; pick an hour or a part of the day to jump to it; Back to now.
  - Filters (*Visitors* by default, *No parking pass*, *Everyone*) and a plate or unit search.
  - **The day in periods**: Yesterday (cars still here), Overnight, Morning, Afternoon, Evening,
    each with its icon, hours and counts; visitors as photo cards with their status in words,
    residents folded into one line per period ("12 residents came in · 9 left · Show").
  - The **car panel** (below), inline under the picked car's period; a full-screen sheet on a phone.
  - **Registrations and tools**: *Needs your answer* (the registrations, Approve / Deny on the row,
    and any boot request whose car is not on the property's list), **Hold a car**, **Request a
    tow** (admin and manager), **Check a plate**, **Pause enforcement** (admins), and "2 open
    requests · See all". The old tiles and the "On the property now" grid are gone.
- **On Property** (`src/pages/office/day/OfficeOnProperty.jsx`, pure half `src/lib/onProperty.js`;
  replaces Vehicles; every other role keeps the Passes screen, `src/pages/lot/PassesTab.jsx`):
  "20 cars on the property", "5 visitors · 15 residents", the same filters and search, then the
  visitors on **one clock from yesterday 6 PM to now**: each row says when the car came in (with
  its part of the day), the plate, who it is and what is happening, a bar from its arrival to Now
  and the boxed time here ("19 h 21 m"; past 72 hours "Over 3 days"; a car here since before the
  clock starts gets a notch). *Longest here* (default) or *Newest first*. Residents follow, quiet
  and grey, the first 5 then "Show all". "As of … · Refresh" under the list. At a property with
  no camera: "Cars on the property show here once LotLogic finishes setup." over the registered
  vehicles. The section id is still `passes`, so old links open it.
- **The car panel** (`src/pages/office/day/CarPanel.jsx`, the same on both tabs): Previous / Next,
  the entry photo (opens the photo viewer), the plate, who it is, the car ("Black Nissan
  Altima"), one sentence on where it stands, the boot request when one waits (**Enforce** /
  **Do not enforce**, each asked once with an optional note; the server makes the answer final,
  so there is no Undo), **What happened** (newest first, each row with its part of the day and
  time; plate checks and camera names never shown) with the earlier visits, and **What you can
  do**: only actions that exist today. Ask for a photo, Hold this car and Request a tow open the
  Requests composer with the plate (the tow's legal statement stays there); Extend and End the
  parking pass, and Remove from the unit, open the registrations' own sheets; See registration
  shows the contact, documents and the unit's history. Since 2026-12-03 the panel also has the
  office's full control over a pass (below): Give a parking pass on a car without one, Edit the
  parking pass, Add another vehicle (a Resident's unit) and Restore the parking pass.
- **The photo viewer** (`src/ui/PhotoViewer.jsx`, pure half `src/lib/photoViewer.js`): every
  office photo is a button (`PhotoFrame` with `onOpen`) that opens it full screen: the plate, its
  status, the camera and the time across the top, ‹ › and Left / Right, a swipe on a phone, zoom,
  Download, "Photo 2 of 4", and a strip of the others. Esc or ✕ closes it and focus goes back to
  the photo that opened it. Backend photos load with the session's Bearer header
  (`usePhotoSrc`, shared with `Photo.jsx`). Today's cards open it over the cards shown; a boot
  request over its photos (ours, then the camera's); the details panel over the car's photos.
- The office opens on Today. Where it last was is remembered for the browser
  tab only (`sessionStorage`), so a refresh keeps its place and a new visit
  lands on Today.
- **Account** shows the badge "Leasing office", the team, Dark mode, Change
  password and Sign out.
- Bottom nav: **Home** (one property) or **Properties**, **Parking problems** (since 2026-12-09, only
  where a property takes reports, see below), and **Account**. The
  header has no "View as Partner" and, with one property, no account name
  (the property card names it).
- No fee or amount appears anywhere on these screens.

## Boot requests

lotlogic-backend spec `docs/superpowers/specs/2026-11-30-boot-requests-design.md`. Our boot team
(a LotLogic platform admin or boot agent) sends the office a request about one car: photos, a
reason, optional notes. The office answers by email or on Today. **No answer by the deadline
means the car is not booted.**

- Today reads `GET /boot-approvals?property_id=&status=pending` on open and every minute while
  visible. The route may not be deployed yet: any error on the first read (404, 500) hides the
  boot requests quietly and the *Waiting for you* tile counts registrations only; a later failure
  keeps the last list. Today itself never breaks over it.
- A card (the orange wash): the first photo large ("3 photos · tap to enlarge", the viewer over
  `/boot-approvals/{id}/photos/0…` and `…/camera`, Bearer-fetched), the *Boot request* tag,
  "Expires 6:12 PM if you do nothing · the car will not be booted", the plate, the reason (the
  backend's nine, `reason_label`), the notes, "Sent 2:58 PM by Victor · last seen 3:41 PM", and
  **See every sighting** (the plate's visits, `PlateTimeline`). Soonest deadline first.
- **Approve boot** / **Deny** only where the server says `can_decide` (an admin or manager of the
  property, while pending); a viewer reads "An admin or manager of the property answers this."
  Each asks once in a sheet ("Approve the boot for PNX4821?", "Your answer is final"), with an
  optional note for our boot team, then posts `POST /boot-approvals/{id}/decide`. Nothing is sent
  before the sheet's button.
- The answer comes back as the request now stands, and the line under the title says what is
  true: "Approved. Our boot team may boot PNX4821.", "Already denied by email. …" (answered first
  by email; never flips), "Not booted: PNX4821 has a parking pass now or has left, so the request
  was closed." (a moot approval), "This request had already expired." A 404 / 409 / 410 reads
  "This request was already answered or has expired." and the list is read again.
- A card whose deadline passes on the device shows "Expired · the car will not be booted" without
  its buttons until the next read removes it. The car's card under *On the property now* says
  "boot request waiting for you".
- Copy: "parking pass", "the car", "our boot team"; never a fee or an amount.

## Changes on 2026-11-12, and why

| # | Change | Why |
|---|---|---|
| 1 | `.ls-panel` splits into two columns by its own width (`@container (min-width: 560px)`), not the screen's. | In the Passes columns on a laptop, the screen-width rule made two ~120 px groups whose 110 px label column left every value 0 px wide. The panel showed labels only. |
| 2 | Office: no **Archive** or **+ Add a property** on the Lots list; no **ALPR cameras / + Register** or read-only property type in Settings. No-camera copy now says LotLogic installs cameras. | Archiving and hardware are LotLogic's job. A mis-tap on Archive removed the property from the office's own screen. |
| 3 | Office Account page: badge, team, Dark mode, password, sign out. Owner role text, Add a property, refresh timing, the "new violation" chime and Database/Version are hidden. | It told the office it had "full access to lots, cameras, earnings, and zones". |
| 4 | Queue title is "Registrations" for the office (`ApartmentPermits` `title` prop). The "Feedback" button reads "Report a problem" for everyone. | The title said "Visitor passes" but the queue holds long-term passes too, and it is reached from a "Registrations" button. "Feedback" did not say what it opens. |
| 5 | QR codes show only under Settings for the office; the QR effect redraws when Settings opens. The headerless approved-plates list is hidden for the office. | The same QR codes showed in Registrations and Settings, and the plate list repeated the queue's Approved tab. |
| 6 | No "Updated …" line above the page for the office. | Passes already says "As of … · Refresh". |
| 7 | No "Apartment" tag for the office. The header's theme switch is hidden for the office and lives on Account as "Dark mode". | The tag means nothing to the office; the bare switch had no label. |
| 8 | One property: no "Back to Lots", the nav tab reads "Home", and a late-arriving `initialSelectedId` now opens the property. | "Back to Lots" led to a list of one. `/auth/me` can answer after the list mounts, which sometimes showed the list first. |
| 9 | `.page-content--office` is up to 1040 px wide at ≥ 1024 px. | At 640 px, names wrapped ("Angela / Brooks") and the details panel had no room. Phones are unchanged. |

Commit: "Office screen: fix the details panel and trim owner-only controls for
the leasing office" on branch `office-screen-cleanup`.

## Changes on 2026-11-17 (Passes and the car details), and why

Gabe, 2026-11-16, on the live Passes page: "that presentation is brutal … impossible to even see it so small", and on a car's details: "clean up this presentation, not easy to look at".

| # | Change | Why |
|---|---|---|
| 1 | While Passes is showing, the page is up to 1200 px wide at 1024 px and wider (`.page-content:has(.ls-passes)`); every other tab keeps its width. The two columns are decided by the section's own width (860 px), not the window's. | An admin's Passes was a 640 px column: two 296 px lists with 99 px of text beside each photo. |
| 2 | Row photos 136 × 85 (104 × 65 on a phone); a row titled by its plate is set in DM Mono; the status chip never wraps. | 72 × 54 night frames were unreadable; "Not registered" wrapped onto two lines. |
| 3 | A car's history (`PlateTimeline` with `blue`) is one line per visit: the camera's in and out joined by their session id ("Mon Nov 16 · 9:56 AM – 11:17 AM", then "1 h 21 m · camera"), "– now" for the visit in progress, "– exit not seen" otherwise. Session ids are never shown (also not on Lookup); a human number (H-0012) shows only when the line does not already say it. `src/lib/visitHistory.js`. | Each visit showed a raw UUID and said "seen entering" three times, as two unrelated items. |
| 4 | Light theme: `--ll-surface-2`, `--ll-line`, `--ll-text-3` now resolve (they named variables that exist nowhere); tag inks on the blue surfaces reach 5.5:1; dark-theme Passes columns are cards, not white. | The missing hairlines made borders fall back to ink (the heavy outlines); tags were 2.9–4.5:1. |

## Changes on 2026-11-17 (Today at a glance), and why

Gabe, 2026-11-16: "make it cleaner, simpler, and with less clutter and more straightforward easy to view and interpret". He picked the "Today at a glance" layout. Spec: `docs/superpowers/specs/2026-11-16-office-today-admin-table-pause-design.md` Part 1.

| # | Change | Why |
|---|---|---|
| 1 | The office opens on **Today**: three tiles, the registrations to approve with Approve / Deny on the row, Hold a car · Request a tow · Check a plate, and the open requests. | The office had to find Requests, Registrations and Settings behind "More" to see what needed it. |
| 2 | The header shows "Towing by" its tow company and a Today \| Vehicles switch; "More" moves to Vehicles. The nav tab for one property reads **Today** (was Home). | One switch between "what needs me" and "who is here", in the same place on both. |
| 3 | A property with no camera says *Registered vehicles*, never "Cars on the property now: 0"; a number that failed to load is "—". | A 0 that is a guess reads as a fact (spec anti-goal). |
| 4 | The remembered section lasts one browser tab for the office. | Every office had "passes" remembered from before Today, which would have hidden Today for good. |
| 5 | While Today shows, the page is up to 1200 px wide at ≥ 1024 px (as Passes). | The header and its switch stay in the same place between Today and Vehicles. |
| 6 | Room is left for Part 3: the pause banner becomes Today's first child and "Pause enforcement" the fourth action. | Part 3 (enforcement pause) is a separate change. |

## Enforcement pause

Spec Part 3; backend contract in lotlogic-backend `routers/enforcement_pauses.py`. Decided
by Gabe: a pause is at most 72 hours, and when it ends enforcement resumes right away
(no fresh grace). The pure half is `src/lib/pause.js`; the sheet is
`src/pages/office/PauseSheet.jsx`.

- **The sheet** (Today → Pause enforcement): first line "No new tows or boots at <property>
  while it is paused. A pause can be at most 72 hours." Then **When**: *Tonight* (6 PM to
  7 AM; after 6 PM or before 7 AM, now to 7 AM), *Next 24 hours* (from now), *This
  weekend* (Fri 6 PM to Sun 11:59 PM; during the weekend from now; gone from Sunday
  6 PM), *Pick a time* (a start and an end). All in Charlotte time, either side of a DST
  change. Then an optional reason (120 characters), then one box with the window, its
  length and "Enforcement resumes Sun Nov 22, 11:59 PM, right away. No grace period."
  Nothing is sent until that box is filled; a rule it breaks (over 72 hours, an end
  before the start, a start in the past or over 30 days out) is said beside the
  buttons. When the property already has a pause, the first line adds "pauses need a
  full day (24 hours) between them", a quick window within a day of it is not
  choosable ("Too close to the pause on Fri Nov 20"), and a custom one says so before
  Save. The server's own refusals come back in the same words (an overlap: "There is
  already a pause then. You can pause again from Mon Nov 23, 11:59 PM."); after one,
  the pauses are read again and Save stays off until the window changes. A retry whose
  pause turns out to exist (the first answer was lost) closes onto its banner with
  "That pause is already set." The box's tag says *Paused* for a window that starts now
  and *Scheduled* for a later one. When something at the property is already in motion
  (`open_before_pause_count` on the pauses read), the box adds "2 open tow requests and
  tow notices from before will still go ahead." before Save. The banners do not change.
- A start of "now" is sent as `starts_at: null`, so the server's clock decides it.
- **End now** and **Cancel** ask once ("End the pause now?" / "Cancel this pause?")
  with what happens next, then post `…/end` or `…/cancel`.
- Whether a pause is running, scheduled or over is the server's `status`, never the
  device clock; the page reads the pauses on open and every minute while visible, and a
  pause that ended goes at the next read. A running pause says "until Wed 6:00 PM"
  (the date when it is a week or more out); a scheduled one always says its start with
  the date. Every pause time is said this way, without "ET", on every screen.
- Custom times are typed as Charlotte time whatever the device's zone (every office is
  in Eastern time today).
- **Elsewhere:** the admin Properties table shows *Paused until Wed 6:00 PM* (blue, after
  the red and waiting statuses, before *Starts*); the property's panel (and its card on
  a phone) shows the same banners as Today, with **End now** and **Cancel**, and a
  **Pause enforcement** button, so a platform admin sets, ends and cancels pauses there
  (the pill steps aside in the panel head and the opened card, so the time is said
  once). The tow company's Requests tab shows the pause at the top of that property's
  list, even with no open request, and under each open tow request there that it
  stands: "Requested by the office during the pause", or "Placed before the pause —
  still stands" (what the curb check says). Lookup answers **DO NOT TOW — PAUSED**
  ("Enforcement paused by <property> until <time> · <reason>", then "After the pause:
  …") for everything not already in motion; an office tow request reads its normal
  TOW REQUESTED card ("Requested by the office during the pause", or the usual card
  plus "Placed before the pause — still stands"), and a camera flag whose tow notice
  or boot text went out before the pause reads its normal ELIGIBLE TO TOW card plus
  "Tow notice sent before the pause (<time>) — still stands". A company-wide check
  from another lot never reads DO NOT TOW for that lot: it is the grouped card, the
  paused property's line and the driver's own lot's line. The Lot status tab leads
  with "DO NOT TOW — enforcement paused until …" (and says it in place of the empty
  towable list); when something was in motion before the pause it reads "Enforcement
  paused until … — requests placed before the pause still stand" and lists only those
  cars, each with its note. When the only car listed is one the office asked to tow
  during the pause (which the count leaves out, as it is new), it reads "Enforcement
  paused until … — tow requests from the office still stand".
- **What a pause holds (Gabe, 2026-11-17, binding).** A pause holds only *new*
  enforcement. Anything already in motion before the pause's start still goes ahead
  during it: an office tow request placed before the pause (one placed during it goes
  ahead too), a camera flag whose tow notice went out before the pause, and a boot
  dispatch already texted to a driver. At the curb those read their normal tow or boot
  answer with a short note that they were placed or sent before the pause, never "DO
  NOT TOW — paused", and no screen tells anyone to wait for the pause to end. Everything
  not yet sent waits, and goes out once, the moment the pause ends.

## Changes on 2026-11-17 (enforcement pause), and why

| # | Change | Why |
|---|---|---|
| 1 | Today gets the pause banner as its first child and **Pause enforcement** as the fourth action (the room item 6 above left). | Spec Part 3: the office can stop enforcement for an event, for at most 72 hours. |
| 2 | Three quick windows plus a custom one, and the exact window in words before Save; the 72-hour limit is in the sheet's first sentence. | Gabe: "cleaner, simpler, less clutter, easy to interpret". Nobody should meet the limit as an error first. |
| 3 | A running pause is solid blue with white words; a scheduled one is the blue wash. No amber. | A running pause changes what happens to every car, so it is the loudest thing on the page; blue is the one accent. |
| 4 | End now and Cancel ask once before posting. | Ending a pause makes every car without a parking pass towable at once and tells the tow company. |
| 5 | Only an admin of the property sees Pause, End now and Cancel on Today; platform admins have them in the Properties panel (and, since 2026-11-30, on Today on LotLogic's screen). | The backend allows only office admins and platform admins; a button that always fails is clutter. (This row once said "a platform admin never sees Today"; LotLogic's screen changed that.) |
| 6 | The admin table's status column is 200 px (was 176 px) and the tow partner column 114 px (was 132 px). | "Paused until Wed 6:00 PM" was cut off; the property names keep their room. |

## Changes on 2026-11-17 (a pause holds only new enforcement), and why

| # | Change | Why |
|---|---|---|
| 1 | A tow request placed before a pause reads "Placed before the pause — still stands" on the tow company's Requests tab and under its normal TOW REQUESTED card in Lookup (was "Wait until the pause ends to tow"); one placed during it reads "Requested by the office during the pause". | Gabe's decision: what was in motion before the pause still goes ahead. |
| 2 | A camera flag whose tow notice or boot text went out before the pause keeps its normal Lookup card, with "Tow notice (Boot text) sent before the pause (<time>) — still stands"; grouped lines gain "· placed before the pause" and the like. | The same decision, for what the cameras had already sent. |
| 3 | The pause sheet's first line says "No new tows or boots", and the box says how many open tow requests and tow notices from before will still go ahead. | The office should know, before Save, that a pause does not call back what is already out. |
| 4 | The Lot status tab's pause line and towable list follow `open_before_pause_count` and each car's `pause_note`. | During a pause the list holds only the cars already in motion; a blanket DO NOT TOW above them would contradict the list. |
| 5 | Review: a car listed only for a tow request placed during the pause no longer sits under "DO NOT TOW — enforcement paused"; and a company-wide Lookup from another lot that finds only a tow notice sent before a pause elsewhere is the grouped card ("no parking pass or hold · tow notice sent before the pause" there, and the driver's own lot's line), not "On file at …: Pass or hold is for …". | The backend's `open_before_pause_count` leaves out requests placed during the pause, though they go ahead; and that plate has no parking pass or hold anywhere. |

## Changes on 2026-11-17 (review of the pause screens), and why

| # | Change | Why |
|---|---|---|
| 1 | A company-wide Lookup from another lot shows a pause elsewhere as a line on the grouped card, with the driver's own lot's line, never a single DO NOT TOW — PAUSED. | One property's pause made every unknown plate read DO NOT TOW at every other lot. |
| 2 | Platform admins set, end and cancel pauses from the Properties panel. | The spec allows it, and Today (the only place with the buttons) never shows for a platform admin. |
| 3 | Open tow requests at a paused property say whether they stand. | The pause line sat above a TOW card with Towed ✓ and no word on which instruction wins. |
| 4 | The sheet knows the property's pauses: the gap rule up front, clashing windows not offered, a re-read and Save off after an overlap, a lost answer retried as the same Save. | A manager met the 24-hour rule only as a red error, and a retry after a lost answer read as someone else's pause. |
| 5 | A custom start more than 5 minutes back says "That start has already passed" instead of quietly starting now; the picker steps by quarter hours. | The plan's rule; the step base moved with every tick. |
| 6 | Pause times read the same everywhere (no "ET"), scheduled ones with their date, and "You can pause again **from** …". | Two formats for the one fact the pause is about; a weekday alone can be next week's; that time is itself allowed. |
| 7 | Banners follow the server's status, not the device clock. | A phone hours fast hid a running pause. |
| 8 | "Tonight" in the last half hour before 7 AM is this evening's. | It offered a pause of a few minutes. |
| 9 | Native radios follow the theme. | In dark mode the unchecked ones were white discs. |

## Changes on 2026-11-17 (review of Today and the admin table), and why

| # | Change | Why |
|---|---|---|
| 1 | Vehicles at a property with no camera lists the registered vehicles under the camera line; Today's *Registered vehicles* tile opens it. | Today said "Registered vehicles 8" and the tab called Vehicles showed none. |
| 2 | No "View as Partner" for the office; for owners and admins it is the token button (`.pq-btn--small`), not purple. | Acting as the tow company is not an office task, and purple was a second accent. |
| 3 | The bottom tab for one property reads **Home** again (it read Today, see the table above). | On Vehicles the bottom tab said "Today" and stayed lit while the switch said Vehicles. |
| 4 | Inactive nav labels and icons use `--text-muted` in both themes (was `--text-ghost`, 2.2:1 on the dark nav). Every nav icon sits in a 20 px box. | Contrast, and the shield and target icons sat 2 px lower. |
| 5 | Five nav tabs at 480 px or narrower (any role): 10 px sentence-case labels, was 9 px capitals. With "View as Partner" in the header at 480 px or narrower (any owner with partners, Stevenson's included), the account name and "Live" are hidden. | 9 px capitals were unreadable; the header ran off the screen. Accepted for every role rather than scoped to the new screens. |
| 6 | A plate check that matches a long-term pass reads "Registered · Unit 102 · …", without "Resident". "Request a tow" beside Not registered is a 44 px target. | "Registered" and "Resident" said the same thing. |

## Changes on 2026-11-30 (office dashboard redesign), and why

Gabe approved the mockup (Today, Vehicles, the photo viewer) on 2026-11-29: "the dashboard looks
good". The redesign ships with the boot requests (lotlogic-backend spec 2026-11-30).

| # | Change | Why |
|---|---|---|
| 1 | Header: address · Towing by, and on Today the enforcement status (on / paused until / starts). | The first thing the office needs to know is whether cars are being enforced. |
| 2 | Tiles: Cars here now (with and without a parking pass), Waiting for you (boot requests + registrations), Booted or towed this week. No cameras tile and no camera names anywhere: photo captions say when the car was seen (Gabe, 2026-11-30: "dont show cameras"). The rules stay: "—" for a number that did not load, Registered vehicles with no camera, no fees. | The mockup's tiles minus Cameras; camera health stays LotLogic-internal. |
| 3 | "Needs your answer": boot requests first, then the registrations (the old "Approve these registrations" card, same rows and actions, each tagged Registration). | One place for everything waiting on the office; a boot request has a deadline. |
| 4 | Today lists the cars on the property as photo cards with status tags, filters and a plate / unit search. | "Who is here" was only on Vehicles, in two text columns. |
| 5 | Vehicles is grouped by what needs action (no parking pass, ends within 2 hours, waiting, parking pass) with a details panel beside the list; Cards or List. Every Passes action stays. Other roles keep Passes. | The two columns sorted by kind of pass, not by what the office should do. |
| 6 | A full-screen photo viewer for every office photo; photo frames are real buttons; card photos are 170 px (Today), 150 px (Vehicles), 220 px (panel), boot request 280 × 190, registration 120 × 84. | Gabe, 2026-11-16: "impossible to even see it so small". |
| 7 | Office copy says "parking pass" only: Cars here now "with a parking pass · without", the plate check's "Parking pass" (was "Visitor pass", "Visiting unit"). The naming guard (`scripts/portalNaming.test.mjs`) now covers `src/pages/office` and the new modules. | CLAUDE.md naming rule; the second open question below. |
| 8 | Status colours (red, amber, green, blue, the boot orange) are `--oc-*` tokens with light and dark values; on a photo a tag is always the solid light chip. | The mockup's chips, readable in both themes and on any picture. |

Tests: `tests/e2e/office-today.spec.ts` (Today, boot requests with a 404 and a 500 backend, the
viewer with keys, arrows and a swipe, Vehicles and its panel, 390 px, axe in both themes) with
`world.bootRequests` / `world.bootRoute` in `tests/fixtures/dashboardWorld.ts`;
`tests/e2e/passes-screens.spec.ts` checks the Passes actions on the office's Vehicles;
`scripts/officeCars.test.mjs`, `scripts/bootRequests.test.mjs`, `scripts/photoViewer.test.mjs`.

## Changes on 2026-11-30 (LotLogic's screen), and why

Gabe, 2026-11-30: "I want the office redesign for our side as well" → "Office screen is our page"; and
"dont want cameras on there". The office's own screen does not change: every difference below is
behind `audience="lotlogic"` / `cameraFree` (defaults `'office'` / `false`).

| # | Change | Why |
|---|---|---|
| 1 | A platform admin at an apartment lands on Today (Today \| Vehicles), not the simplified page. | Gabe chose the office screen as LotLogic's page. |
| 2 | Copy for LotLogic: *Waiting for an answer* (tile), *Needs an answer*, *Waiting for approval* (car tag, filter chip, Vehicles group, viewer), "boot request waiting on the office", "Expires … if the office does not answer", "Waiting on the office to answer." | The office answers; "you" / "your" would be wrong for LotLogic. |
| 3 | **Pause enforcement** (and End now / Cancel on the banners) shows for LotLogic. | The backend allows platform admins (`min_role` is ignored for them), as the Properties panel already does. |
| 4 | **Hold a car** / **Request a tow** stay hidden for LotLogic. | They open the Requests composer, which is for the property's admin and manager only; the button would open nothing. |
| 5 | A boot request has no Approve boot / Deny for LotLogic. | Only the property office decides (`can_decide` is false for a platform admin; the decide route answers 404). |
| 6 | A More menu beside the switch: Settings, Requests, Parking passes, History, Request enforcement. | LotLogic's tools, one tap away, without stacking them on Today. |
| 7 | No cameras anywhere: no camera tile, count, name or status, no Cameras item, no camera setup in Settings; the no-camera lines say "once LotLogic finishes setup" and "The next car to drive in appears here". | Gabe: "dont want cameras on there". Camera setup remains only on the classic page (Stevenson's, truck plazas); see `property-page.md`. |
| 8 | Vehicles' foot button reads **Parking passes** for LotLogic (office: Registrations); it and **Open pass** move the focus to the Parking passes place's title. Request enforcement's car cards name their photo button without "camera", and opening that place leaves the Enforcement tab's remembered property alone. | The button names the place it opens; a tapped button that unmounts must not drop the focus to the page; "no cameras" covers screen-reader names too. |

Tests: `tests/e2e/property-office-admin.spec.ts`; `office-today.spec.ts` and `office-pause.spec.ts`
unchanged for the office.

## Changes on 2026-12-02 (office day timeline), and why

The owner approved the R5 mockups (desktop and phone) and asked to build them with real data.

| # | Change | Why |
|---|---|---|
| 1 | Today's tiles and photo grid became the day ribbon and the day in periods. | "I like the day ribbon, and the day in periods." A reader sees at a glance what happened at night, in the morning, the afternoon or the evening. |
| 2 | Every car says Resident or Visitor with a glyph; visitors first, residents quiet. | "I want it to say resident if it was a resident, and if it was a guest … prioritize visitors." |
| 3 | Vehicles became On Property: one shared clock from yesterday 6 PM to now, Longest here / Newest first. | "I like 03 because it shows their time, and I like 01 because of the timeline." |
| 4 | One car panel on both tabs, the picked car kept across them, a sheet on a phone. | "The car panel is identical on both tabs." |
| 5 | Boot answers read Enforce / Do not enforce, both asked once, no Undo. | The owner's words; the server makes an answer final. |
| 6 | More sits beside the switch on both tabs. | Registrations, Requests and Settings stay one tap away now that Vehicles' foot button is gone. |

## Changes on 2026-12-03 (full control over a pass), and why

The owner: "the office should have complete control over a pass adding removing anything else,
adding another vehicle to a resident pass". The backend routes are
`lotlogic-backend/routers/office_passes.py` (branch `feat/office-pass-control`); the sheets are
`src/pages/office/passes/PassSheets.jsx`, their pure half `src/lib/officePasses.js`.

| Where | What the office can do |
|---|---|
| The car panel (Today and On Property) | A car with no parking pass: **Give a parking pass** (Resident or Visitor, the plate filled in; a car whose pass ended gets its old details). A Resident: **Edit**, **Add another vehicle**, **Remove from the unit**. A Visitor: **Extend**, **Edit**, **End**. A car whose pass was removed: **Restore**. |
| Registrations (More → Registrations; LotLogic: More → Parking passes) | **Give a parking pass** at the top. Search finds any pass by **plate, unit or name**, on the lot or not. Each pass's ⋯ menu: **Edit…**, **Add another vehicle…** (Resident), **Extend…** (Visitor), **Remove…** (asked once, says it can be restored), and in Denied / History **Restore…**. |

- A Visitor's pass ends when the office says: 4 hours to 30 days, or any date up to 365 days.
  Edit makes it longer or shorter, not capped at 72 hours.
- Over a unit's limit the server refuses first; the sheet then says "Unit 214 already has 1 of 1
  vehicle. Add this one anyway?" and sends again with the override only on yes. Add another vehicle
  shows the unit's count before the office starts.
- Only an admin or manager of the property, and LotLogic's screen, get these controls. A viewer and
  the tow company's screen do not.

## Open questions

- The office can no longer add a property itself. Confirm LotLogic adds
  properties for offices.
- `CLAUDE.md`'s naming rule allows only "parking pass" in the UI, but the
  Passes screen says Resident and Visitor (Gabe, 2026-11-11). Since 2026-11-30 the office's own
  screens followed the naming rule; since 2026-12-02 Today and On Property say Resident / Visitor
  on the owner's word (the office-dashboard exception). The Passes screen, which only platform
  admins see now and only at Stevenson's, still uses its old words.
  Decide whether it changes too.
- The day timeline's open questions (Undo for boot answers, the hold / tow / photo hand-off,
  durations of long stays, where Today's tools sit, properties without
  coordinates) are in the spec's §9, each with the default that shipped.
- `/apartment/passes/presence` returns at most 20 cars that left in the last 24 hours. When it
  returns 20, Today hides every count of cars that left ("· 9 left", "18 here at 3 PM") rather
  than show it too low. A backend `day` read or a higher cap would fix it.

## Checking a change without logging in

Build the dashboard (`npm run build`), then load `dist/dashboard.html` with a
fake `lotlogic_session` in `localStorage` and answer the backend and Supabase
calls in the page (Playwright `page.route`, or a `fetch` override). Return
`/auth/me` with one apartment property whose `role` is `admin`, and
`is_platform_admin: false`. That reproduces the office exactly, with sample
data and nothing touching production. Check a laptop (1280 px) and a phone
(390 px) for each section: Today, On Property, an opened car, the photo viewer,
Requests, Registrations, Settings, Account.

`tests/fixtures/dashboardWorld.ts` does all of this for six accounts (one
property with no camera, one with cameras, two properties, Stevenson's, a
platform admin, a LotLogic agent); `tests/e2e/office-today.spec.ts` and
`tests/e2e/office-day.spec.ts` (the day timeline and On Property) use it and
saves light and dark screenshots to `tests/test-results/dash-screens/`.
`world.pauses` and the pause routes in the same fixture follow the backend contract;
`tests/e2e/office-pause.spec.ts` covers the sheet, the banners, the admin pill, the tow
company's Requests and Lookup, and saves its screenshots to
`tests/test-results/pause-screens/`.

## 2026-12-08: Registrations and tools at the top, one search

Owner: "Registrations and tools should be at the top", and the day's "Find a plate or unit" goes with it.
Today now reads top to bottom: pause banners, **Registrations and tools** (the search, Needs your answer,
the actions, open requests), then the day. The one search, "Find a plate, unit or name"
(`src/pages/office/FindBar.jsx`), filters the day below, lists every matching parking pass in any state
(each opens in Registrations with **Manage**), and answers for a plate (it replaced "Check a plate", with
Request a tow and Give a parking pass beside "Not registered"). On Property keeps its own search.

## 2026-12-09: Parking problems

People at an apartment can report a parking problem from the property's QR page ("someone is parked
in my spot"). The backend (`/service-requests`) stores each report and decides who reads it: the
property's office, LotLogic's platform admins, and the enforcement company and LotLogic's agents
covering the property. Nobody is dispatched by a report; a person reads it and decides.

- Reports are switched on per property (`properties.service_requests_enabled`, first Norman Lofts).
  A login gets a **Parking problems** bottom-nav tab (tab id `problems`, deep link `/app?tab=problems`)
  only when the list route says `enabled` (it covers such a property) or there are open reports; every
  other office and tow company sees no tab. The open count is its badge, read every minute and when
  the window regains focus. The tow company's phone bar on a property page carries it too.
- The page (`src/pages/ServiceRequestsPage.jsx`, pure half `src/lib/serviceRequests.js`): Open |
  Handled, newest first, each report as a card: its property (when the list spans several), "Unit 204
  · name", the phone (tap to call) and email, the description with its line breaks, how long ago and
  when, the reference, and **Mark handled** / **Reopen**; a handled one says who handled it and when.
- The route may not be deployed yet: a failed read is an empty inbox, with no toast, and a later
  failure keeps the last list.
