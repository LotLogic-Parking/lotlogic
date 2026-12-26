# Office day timeline: Today ribbon + Day in periods, On Property with a shared time axis

Date: 2026-12-02. Branch `feat/day-timeline`. Frontend only: no backend change in this run.

## 0. Source of truth

- Approved mockups (Design Component prototypes, **fake data**): `R5-Final.dc.html` (desktop,
  1360 px) and `R5-Phone.dc.html` (390 px), in the session scratchpad
  `…/scratchpad/timeline/canvas/project/`. Briefs: `brief5.md` (final, wins), `brief4.md`,
  `brief3.md` (same folder). The owner said "LET'S GET THIS FINISHED" about R5.
- The job: build that design into the real office screens with **real data**. Anything the
  mockup shows that the real data cannot back is listed as **GAP** below with its fallback
  (hide, or derive client-side). Nothing is invented to fill a gap.
- Owner rules that override older repo rules (2026-12-02):
  1. On the office dashboard every car says **Resident** or **Visitor** with a glyph (house /
     ticket / triangle). What a visitor holds is still a **parking pass**. See §6.
  2. Visitors first, residents quiet. Boot answers are **Enforce** / **Do not enforce**.
  3. The office never sees camera information (no camera names, health, "offline", gaps) and
     never sees money.
  4. **On Property** replaces Vehicles (tab label "On Property").

Who gets it: both renderings that today show Today | Vehicles: the leasing office
(`officeHome`, `ALPRPropertyDetailPage.jsx` ~L1937–1972, tab switch ~L1821) and LotLogic's own
screen (`lotlogic`, ~L1552–1610, `audience="lotlogic"`, `cameraFree`). Stevenson's (classic) and
truck plazas are untouched. Tow-company screens are untouched.

## 1. Data sources (all already called by the frontend)

| Read | Helper (`src/lib/requestsApi.js`) | Route (backend `routers/apartment_passes.py` unless noted) | What the design uses |
|---|---|---|---|
| Presence | `getPresence(pid)` | `GET /apartment/passes/presence` | `on_property[]` (open sessions, cap 200) and `recent_exits[]` (left in the last 24 h, **cap 20**): `session_id`, `plate`, `vehicle`, `entered_at`, `exited_at` (exits), `minutes_here`, `minutes_stayed` (exits), `state`, `entry_photo_url`, `pass` {`kind` short_term/long_term, `id`, `status`, `until`, `minutes_left`, `unit`, `name`, `vehicle`, `vehicle_make/model/color`, `valid_from`, `created_at`, `approved_at`}, `has_cameras`, `as_of`. `camera_name` is present in the payload and **must never be rendered**. |
| Plate timeline | `getPlateTimeline(pid, plate)` | `GET /apartment/passes/timeline` | Picked car only: `events[]` newest first (cap 50) `{at, kind, detail, ref, surface, photo_url}`, kinds `pass_filed / pass_approved / pass_rejected / pass_expired / pass_cancelled / pass_exited / check / hold_opened / hold_ended / request_opened / request_resolved / towed / entered / exited`. Already consumed by `PlateTimeline` + `visitHistory()`. |
| Boot requests | `listBootRequests(pid, status)` | `GET /boot-approvals?property_id=&status=` (`routers/boot_approvals.py`, origin/main) | Pending (`status='pending'`) for the banner and the waiting state; **all statuses** (no `status`) for answered rows in a car's story. Fields used: `id`, `plate`, `status`, `expires_at`, `requested_at`, `reason`/`reason_label`, `can_decide`, `decided_at`, `decided_via`, `decision note`. A failed first read hides boot UI quietly (as today). |
| Open requests | `listRequests({property_id, …})` | `GET /apartment/requests` | Open holds / tow / photo requests per plate (`kind`, `status`, `normalized_plate`, `expires_at`, `created_at`) for status words ("On hold until …", "Photo asked for", "Tow requested"). Already read by `OfficeToday`. |
| Permits | `getPermits(pid)` | `GET /apartment/passes/permits` | The picked car's permits row (`findPermitsRow`) for registration details, documents, and the `VoidSheet` / `ExtendPassSheet` row shape. Already read by `OfficeVehicles`. |
| Property | `db.getProperty(id)` (`select('*')`) | Supabase `properties` | `name`, `address`, `towPartnerName`, `role`, **`lat` / `lng`** (nullable) for sun times. |
| Metrics | `getPassMetrics` | `GET /apartment/passes/metrics` | **Not used.** It is a 30-day aggregate, not today's arrivals. |
| Lot status | `getLotStatus` | `GET /apartment/passes/lot-status` | **Not used** by this design (the presence payload already carries pass cover per car). |

Polling: as today, presence / boots / requests every 30–60 s while the tab is visible
(`REFRESH_MS`), one shared loader for both tabs (§5) so switching tabs never re-fetches.

Time: every clock, period and day boundary is in `America/New_York` (`LOT_TIMEZONE`,
`src/lib/lotdate.js`; `fmtETClock` from `holdTime.js`). "Now" is `useNowTick()`.

## 2. Classification: Resident / Visitor and the glyph (pure, `src/lib/carIdentity.js`)

| Real row | Kind | Glyph | Words (W = `visitorWord`, default "Visitor") |
|---|---|---|---|
| `pass.kind === 'long_term'`, status approved/active | `res` | house, grey | `Resident · Unit {pass.unit}` |
| `pass.kind === 'long_term'`, status `pending` | `res` | house, grey | `Resident · Unit {unit} · registration waiting for you` (LotLogic audience: "waiting for approval") |
| `pass.kind === 'short_term'`, covered (`carKind` = pass / soon) | `pass` | ticket, blue | `{W} · Parking pass from Unit {pass.unit} · until {fmtETClock(pass.until)}` (no "from Unit" when unit is empty, e.g. LotLogic audience never gets less; partner never sees this screen) |
| `pass.kind === 'short_term'`, status `pending` | `pass` | ticket, blue | `{W} · Parking pass waiting for you` |
| no pass, or pass ended / voided / rejected, or dispatched (`carKind` = none) | `nopass` | triangle, red | `{W} · No parking pass` |

- Reuse `carKind()` / `passMinutesLeft()` from `officeCars.js` for covered / ended; do not
  duplicate the rules.
- A car with no pass inside its 15-minute register window is still `nopass` (as today), and its
  status sentence says "{n} m to register" (`registerMinutesLeft`).
- **GAP** "Resident who also had a visitor's parking pass today" (`whoExtra`, MBK5002 case):
  presence returns only the best cover. Fallback: rows never show it; the picked car's story
  shows it when `/timeline` has a `pass_filed` / `pass_expired` short-term event today (§4.4).
- `visitorWord` (mockup tweak): ship as a constant `VISITOR_WORD = 'Visitor'` in
  `carIdentity.js`, every visible non-resident word built from it (singular, plural, lower) so
  one edit flips to "Guest". No user-facing toggle.

## 3. Today tab (replaces the "On the property now" photo grid and the tiles)

### 3.1 The day's cars (pure, `src/lib/dayTimeline.js`)

`dayCars(presence, now)` = `on_property` ∪ `recent_exits`, each normalised to
`{key, plate, row, enteredMin, leftMin|null, here, kind, who, resident}` where `enteredMin` is
minutes after today's ET midnight (negative = yesterday; `etMinutes(iso, now)` in
`src/lib/dayParts.js`). Today = cars that came in today (`enteredMin >= 0`) plus cars still here
from before midnight (`here && enteredMin < 0`), as brief3 §6.

**GAP** completeness of cars that already left: `recent_exits` is capped at 20 and 24 h. Fallback:
show what is there; when `recent_exits.length === 20` (cap hit), every "left" count, the readout's
"N here at {hour}" and the ribbon's per-hour resident counts are hidden rather than shown low
(a number that could be wrong is not shown: same rule as `DASH`). Backend follow-up (not this
run): a `day` read or a higher cap.

### 3.2 Element map

| Element (mockup) | Real field / source | Notes / GAP |
|---|---|---|
| Header: property name, address, "Towing by …", "Enforcement on" pill, More | existing `officeHeadEl` + `enforcementStatus()` | Unchanged. |
| Tabs "Today" / "On Property 20" | parent switch (§5.3); count = `on_property.length` | Count hidden until presence loads. |
| Date line "Tuesday, December 1 · Evening · 6:37 PM" | `now` in ET + `periodOf(now)` | — |
| Headline "3 visitors have no parking pass." / "Every visitor has a parking pass." | count of `kind==='nopass' && here` | — |
| Boot banner "Boot request · JHV6706 is waiting for your answer by 6:03 PM · See it" / "Nothing is waiting for your answer." | `pendingBootRequests()` soonest; `expires_at` | "See it" picks that car (if on today's list) and scrolls to its period; if the car is not in presence, it opens the existing `BootRequestCard` sheet. Shown only after the first boot read succeeded. |
| Counts "6 visitors came in · 35 residents" | `dayCars` today, visitors first | Resident count hidden under the §3.1 cap rule only for "left"; "came in" uses the same list. |
| **Day ribbon**: 24 hour blocks 12 AM–12 AM | static | — |
| Daylight shading (slate night, twilight fade, white day), "Sunrise 7:14 AM / Sunset 5:12 PM" marks | `sunTimes(property.lat, property.lng, todayYMD)` (`src/lib/sunTimes.js`, NOAA simplified formula, ±2 min) | No sun times exist in the code today. If `lat`/`lng` is null: **omit** shading and the two marks (all white). |
| Period names with stroke icons (moon / sunrise / sun / moon) over their hours, counts per period | `PERIODS` in `dayParts.js` (Overnight 0–6, Morning 6–12, Afternoon 12–17, Evening 17–24; Yesterday < 0) | Evening icon is a moon; the sunrise icon is fixed to Morning (not dependent on sun data). |
| "Now · 6:37 PM" red pill + line; later hours hatched | `now` | — |
| Visitor pins per hour (red triangle = no pass, blue ticket = pass, grey = visitor who left) | `dayCars` by `floor(enteredMin/60)` | Dimmed (opacity) when filtered/searched out; picked car ringed. |
| Resident tiny grey dots per hour | same | Dots are always drawn from the list we have (exact for cars still here, as complete as `recent_exits` for cars that left); only numeric counts follow the §3.1 cap rule. |
| "Last night" stub (cars still here from yesterday) | `here && enteredMin < 0` | — |
| Picked car's stay bar on the ribbon | `max(enteredMin,0)` → `leftMin ?? nowMin` | — |
| Hover / press-drag readout "Afternoon · 2:40 PM · 18 here" + visitor lines + "N residents came in" | derived: cars with `entered ≤ t` and (`here` or `exited > t`) | "N here" hidden under the §3.1 cap rule. |
| Click hour / period → scroll to period, outline hour | client state | `scrollIntoView`, `prefers-reduced-motion` respected. |
| "Back to now" (solid at now, outlined after moving) | client state | — |
| Filters "Visitors 7" (default), "No parking pass 3", "Everyone"; search "Find a plate or unit" | `dayCars`; search reuses `matchesCar()` (plate, unit, name, car) | Search also matches the visitor's host unit (`pass.unit`, already). |
| First-visit tip + "Got it" | `localStorage` key `od.tip.today` (try/catch) | Per-viewer convenience only. |
| "No car matches “…”." + "Clear the search" | client | — |
| **Day in periods**: Yesterday / Overnight / Morning / Afternoon / Evening (Now) headings with icon, hours, "{n} visitors came in · {m} residents" | `dayCars` grouped by `periodOf(enteredMin)` | Night periods on slate only when sun data exists; otherwise by fixed period (Overnight, Evening = slate). |
| Visitor cards (photo, "Evening · 5:16 PM", plate, who, status) | `entry_photo_url` via `PhotoFrame` (Bearer for API paths); status = §4.2 | Mockup's drawn night/day car is placeholder art: real photo, or the existing `PhotoFrame` empty state. Photo opens the existing `PhotoViewer`. |
| "Still to come tonight: at 9:12 PM the parking pass for MEX9047 ends." | soonest `pass.until` today after now among cars here | Hidden when none. |
| Quiet resident line per period "12 residents came in · 9 left · Show" → compact rows (time, plate, "Resident · Unit", Here 4 h 2 m / Left 3:10 PM) | `dayCars` residents in period | "· 9 left" hidden under cap rule. Rows pickable. |
| Empty period line ("No visitors came in this morning.") | — | — |
| Shared car panel, inline under the picked card's period (desktop) | §4 | — |

## 4. The shared car panel (identical on both tabs; `src/lib/carStory.js` + `CarPanel.jsx`)

### 4.1 Head

| Element | Source | Notes |
|---|---|---|
| Counter "Evening · car 3 of 7" (Today) / "Visitor 2 of 5 · longest here first" (On Property) | the tab's flat order | — |
| Previous / Next | the tab's flat order (visitors then shown residents) | Disabled at the ends. |
| Big photo + caption "Coming in · Evening · 5:16 PM" | `entry_photo_url`; then every `/timeline` event `photo_url` (as `OfficeVehicles.CarPanel` does) | Opens `PhotoViewer`. Viewer caption must not show a camera name (`PhotoViewer` already hides it with `cameraFree`; pass it on both audiences). |
| Plate (DM Mono, large) | `row.plate` | — |
| Who + glyph | §2 | — |
| Description "Silver Toyota Camry" | `row.vehicle`, else `pass.vehicle_color + vehicle_make + vehicle_model`, else permits `vehicleLine()` | Hidden when empty. |
| Sentence "Came in at 5:16 PM and has been here 1 h 21 m without a parking pass. You asked LotLogic for a photo." | `entered_at`, `minutes_here`, kind, + tails from open requests / boot / pass end | Built in `carStory.sentence()`. |

### 4.2 Status words (one line, used on cards and rows; `carStory.statusOf()`), first match wins

1. Open tow request for the plate → "Tow requested at {created_at}".
2. Pending boot request → "Boot request · answer by {expires_at}" (orange pill).
3. Boot request answered today → "You answered: Enforce" / "You answered: Do not enforce" (LotLogic audience: "The office answered: …").
4. Open hold → "On hold until {expires_at}".
5. Resident → "" on On Property rows (quiet); "Here {dur}" on Today rows.
6. Pass `pending` → "Waiting for you" (LotLogic: "Waiting for approval").
7. Open photo request → "Photo asked for · here {dur}" / On Property "Waiting for the photo you asked for".
8. Short-term pass ending ≤ 2 h (`carKind==='soon'`) → "Parking pass ends in {2 h 35 m}" (amber pill).
9. No pass, inside register window → "{n} m to register"; no pass, dispatched → "Our boot team was sent"; no pass otherwise → "No boot request yet".
10. Else "Here {dur}" (Today) / "Nothing to do" (On Property visitors).

Status is always words. **No dot steppers anywhere** (rows, cards, under the photo).

### 4.3 Boot request block (only when a pending request exists for this plate)

| Element | Source | Notes |
|---|---|---|
| "Boot request · LotLogic sent it in the afternoon, at 4:03 PM", quoted reason | `requested_at`, `reason_label`, `note` | — |
| Two equal buttons **Enforce** ("LotLogic boots this car.") / **Do not enforce** ("The car is left alone.") | `decideBootRequest(id, {decision})` with `decision: 'approve'` for Enforce, `'deny'` for Do not enforce | Words change only; the API values stay. |
| "If you do nothing by 6:03 PM, the car is not booted." | `expires_at` | Past deadline: "Expired · the car will not be booted", no buttons. |
| Enforce asks once "Enforce on JHV6706?" Cancel / Enforce | client | — |
| **Do not enforce records at once + Undo** | **GAP**: the decide route is final (`decisionCopy`: "Your answer is final"), no undo endpoint. | Fallback: **Do not enforce also asks once** ("Do not enforce on JHV6706? The car is left alone. Your answer is final.") and there is **no Undo** on either answer. The result line uses `decisionOutcome()` reworded (Approved → "You answered: Enforce. LotLogic boots this car."; Denied → "You answered: Do not enforce. The car is left alone."; email-first / expired / moot lines kept). Only where `can_decide`; otherwise "An admin or manager of the property answers this." |
| Optional note field | existing `BootDecisionSheet` note | Keep (inline, collapsed "Add a note"). |

### 4.4 "What happened" (story, newest first; `carStory.storyRows()`)

Each row: period chip with icon + time column (168 px desktop), title, optional detail, hairlines.

| Row | Source | Title / detail |
|---|---|---|
| "Later tonight · 9:12 PM · Still to come: the parking pass ends" | `pass.until` after now, today | Only for a short-term pass. |
| "Now · Still here · 1 h 21 m" | `minutes_here`, + now-detail (boot waiting / pass end / photo open) | Only while here. |
| Office actions | `/timeline` `hold_opened`, `hold_ended`, `request_opened` (tow / photo, from `detail`/`ref` prefix H-/T-/P-), `request_resolved`, `towed` | "You placed a hold" (detail "Until {…}"), "You requested a tow", "You asked LotLogic for a photo", "LotLogic sent the photo", "Towed". LotLogic audience says "The office …". Human refs (H-0012) shown only per `isHumanRef`. |
| Boot rows | `listBootRequests` all statuses, this plate, since `entered_at` | "LotLogic sent a boot request" (detail = reason, deadline), "You answered: Do not enforce" (detail = decision note). Not in `/timeline` today. |
| Pass rows | `pass_filed`, `pass_approved`, `pass_expired`, `pass_cancelled`, `pass_rejected` | Short-term: "Unit 4930 created a parking pass" (detail "Until 9:12 PM today"); long-term approved: "You approved this car's registration"; ended / voided: "The parking pass ended" / "The parking pass was ended". Unit comes from `pass.unit` (presence), never from free-text `detail` names. |
| "Came in · {who}" | `entered` event for this session (`ref === session_id`), else `entered_at` | Glyph of the arrival kind. |
| "Left" | `exited` (cars from `recent_exits`) | "Here {dur}." |
| `check` events | — | **Hidden** (plate checks are LotLogic/tow-company noise for the office). |
| Camera names in `detail` of `entered`/`exited` | — | **Never shown** (use `visitHistory()`/`cameraOf()` logic: title from kind, not `detail`). |
| "Show N earlier visits" → "Yesterday · Evening · 4:55 PM · Earlier visit · Visitor · Left 7:20 PM" | `visitHistory(events)` visits with `at < entered_at` | "No earlier visits. First time at this property." when none. **GAP** the 50-event cap can cut old visits: fallback shows what is there, no "first time" claim when the response has 50 events. |

### 4.5 "What you can do": actions that exist today (§7 has the full audit)

| Car | Shown actions (in order) |
|---|---|
| Visitor, no parking pass, here | Ask for a photo · Hold this car · Request a tow |
| Visitor with a short-term parking pass, here | Extend the parking pass · End the parking pass · Hold this car · Request a tow |
| Visitor, pass pending | Hold this car · Request a tow (+ the existing Approve / Deny lives in Registrations; link "Open in Registrations") |
| Resident, here | See registration · Hold this car · Request a tow · Remove from the unit |
| Any car that left | none → "This {visitor} left at 3:10 PM. There is nothing to do." |

Each action: label + one line (mockup copy). Hold / tow / photo require `canRequestTow` (admin or
manager); extend / end / remove follow the permits queue's own role gate (same as
`ApartmentPermits`). Viewer roles see no action buttons, only the panel.

## 5. On Property tab (replaces Vehicles; `src/lib/onProperty.js`)

### 5.1 Element map

| Element | Source | Notes |
|---|---|---|
| Headline "20 cars on the property", sub "5 visitors · 15 residents" | `on_property` split by §2 | — |
| Filters "Visitors 5" (default), "No parking pass 3", "Everyone 20"; search plate or unit | `on_property`; `matchesCar()` | No parking pass hides residents with the line "15 residents are hidden while you look at cars with no parking pass. Show everyone". |
| Visitors section title + "5 here now" | — | — |
| Explainer "One clock from yesterday 6 PM to now. Each bar starts when the car came in. Shaded hours are night: sunset 5:12 PM, sunrise 7:14 AM." | sun times | Without sun data: drop the second sentence. |
| Sort switch "Longest here | Newest first" (Longest default) | `entered_at` asc / desc | Real re-sort; applies to both sections. |
| Column header: Came in · Plate · Who, and what is happening · axis (6 PM · 12 AM · 6 AM · 12 PM · Now; phone: 6 PM · 12 AM · 6 AM · Now) · Here for | axis = yesterday 18:00 ET → now | Axis start = `lotDayBound(yesterday) + 18 h` in ET (DST-safe via `lotdate.js`). |
| Daylight shading behind all rows; red Now line through rows | sun times for yesterday and today | Omit shading without lat/lng; keep Now line. |
| Row: "Evening · 5:16 PM" / "Yesterday · 11:16 PM" | `entered_at` → `periodOf` (Yesterday when before today's midnight; date "Mon Nov 30" when older than yesterday, via `seenLabel`) | — |
| Row: plate (DM Mono), who + glyph, status line | §2, §4.2 | — |
| Bar from arrival to Now | `left% = (max(entered, axisStart) − axisStart) / (now − axisStart)` | Red no pass, blue pass, grey resident. |
| "earlier" notch for cars here since before yesterday 6 PM | `entered < axisStart` | Bar starts at the left edge, square left end. |
| Boxed duration "19 h 21 m" (DM Mono, tabular) | `spanPhrase(minutes_here)` (`presence.js`; "2 d 3 h" past a day) | **Risk** (owner rule 2026-11-30: "a missed exit read would show as a car here 3 days"): R5 explicitly asks for the duration, so it is shown; a session over 72 h shows "Over 3 days" instead of a precise number and its bar keeps the notch. Open question §9. |
| Residents section: quiet grey, compact, first 5 then "Show all 15 residents" / "Show the first 5 only" | `on_property` residents | All shown when Everyone or a search is on. |
| Tip "Visitors come first. The longer the bar, …" + Got it | localStorage `od.tip.here` | — |
| Car panel = §4, inline after the picked row's section (desktop) | — | Counter "Visitor 2 of 5 · longest here first". |
| As of line + 30 s refresh | `presence.as_of` | Keep the existing "As of … · Refresh" quietly under the list. |
| Property without a camera (`has_cameras === false`) | — | No axis, no rows: `EMPTY_COPY.not_set_up` + the existing `noCameraList` (`ApartmentPermits` approved list), never the word camera. |

### 5.2 Dropped from Vehicles (not in the design)

Cards | List switch, the four kind groups, the week's numbers tiles (`passesMetrics`), the
"Registrations" foot button and the detail groups grid. Registrations stay reachable from the
header **More** (office: add Registrations / Requests / Settings to More on both tabs; LotLogic
screen: already in More). Documents and unit history move inside "See registration" (§7).

### 5.3 Navigation and routes

- Label "Vehicles" → **"On Property"** in both switches: `ALPRPropertyDetailPage.jsx` L1568
  (`['vehicles', 'Vehicles']`) and L1821 (`['passes', 'Vehicles']`); the On Property count shows
  beside it when loaded.
- **Internal ids stay** (`'vehicles'` on LotLogic's screen, section `'passes'` for the office):
  deep links (`?section=passes|live`), `viewForSection`, `LOTLOGIC_TABS`, `allowedView`,
  sessionStorage memory and `ErrorBoundary label` keep working without a migration. Only labels,
  `aria-label`s and `data-testid` of the new component change (`office-on-property`).
- The picked car is shared across tabs: hold `picked` (`{plate, sessionId}`) in
  `ALPRPropertyDetailPage` state and pass `picked` / `onPick` to both tabs, so the car stays
  picked when switching if it is on both.
- `onOpenVehicles` props become `onOpenOnProperty` (Today's no-camera "Registered vehicles" path).
- `docs/office-screen.md` and `docs/property-page.md`: Today / On Property sections rewritten.

## 6. Naming (done in this commit)

`CLAUDE.md` "User-facing naming rule" and `.claude/skills/ui-naming-rule/SKILL.md` now carry
the office-dashboard exception (owner, 2026-12-02): Resident / Visitor labels on the office's
Today / On Property; "parking pass" for what a visitor holds; "Guest" only via `VISITOR_WORD`;
Permanent / Temporary / Driver still banned. **Build step required:**
`frontend/scripts/portalNaming.test.mjs` scans `src/pages/office/**` and `officeCars.js` etc.
and would fail on the new copy. Add a narrow exemption: a list `OFFICE_DASHBOARD_FILES` (the new
`src/pages/office/day/**` and the new libs in §8) for which only `resident|visitor|guest` are
allowed; `permanent|temporary|driver` stay banned there, and every other target keeps all six.
Add a test that "visitor pass" / "guest pass" / "resident pass" never appear in those files.

## 7. Actions: what exists today, and the wiring

| Mockup action | Exists today? | Existing call | Wiring in the panel |
|---|---|---|---|
| Give a parking pass | **No.** No office-side create-pass route (`apartment_passes.py` has approve / reject / extend / void only; `visitor_passes.py` only cancel). | — | **Hidden.** |
| Extend the parking pass | Yes (short-term, `active` only) | `ExtendPassSheet` → `POST /apartment/passes/guest/{id}/extend {hours: 1..72}` (`permits/sheets.jsx`, `actionPath`) | Opens `ExtendPassSheet` with the permits row (`findPermitsRow(permits, row.pass)`); on done, refresh presence; done line "Parking pass extended until {until}." No Undo (no route). Hidden when no permits row. |
| End the parking pass | Yes | `VoidSheet` → `POST /apartment/passes/guest/{id}/void` | Opens `VoidSheet` (asks once). Done line "Parking pass ended at {t}. The car must leave or register again." No Undo. |
| Hold this car | Yes, via the Requests composer | `onHold(plate)` → `composeFromToday('hold', plate)` → `RequestComposer` → `createRequest` | Hand-off as today (the composer's tap is the signature). No inline confirm / Undo; the story shows the hold after the next read. Undo-equivalent "Remove" stays in Requests (`removeRequest`). |
| Ask for a photo | Yes, via the composer (`KINDS` has `photo`) | `composeFromToday('photo', plate)` | New prop `onAskPhoto(plate)` passed from the parent (same `composeFromToday`). |
| Request a tow | Yes, via the composer | `requestTow(towRow(row))` | Hand-off; the composer carries the legal attestation, so the panel's "confirm once" is the composer itself. |
| Boot answer Enforce / Do not enforce | Yes | `decideBootRequest(id, {decision:'approve'|'deny', note?})` | §4.3 (inline, both ask once, no Undo). |
| See registration | Yes (read) | permits row + `detailSections`, `liveDocumentCards`/`EvidenceCard`, `UnitHistory`, `onOpenPass(plate)` | Expands inline: unit, contact, documents, unit history; "Open in Registrations" (`onOpenPass`). "Hide" collapses it. |
| Remove from the unit | Yes (void a long-term pass) | `VoidSheet` → `POST /apartment/passes/resident/{id}/void` | Opens `VoidSheet` with the resident row; copy "Remove {plate} from Unit {unit}?". No Undo. |

The mockup's "record + Undo" pattern is therefore **only** used where a real reversal exists;
none of the wired actions has one, so no Undo ships in this run (open question §9).

## 8. File plan

### Create (pure helpers, each with a `node --test` file in `frontend/scripts/`)

| File | Exports | Test |
|---|---|---|
| `src/lib/dayParts.js` | `PERIODS`, `etMinutes(iso, now)`, `periodOf(min)`, `periodLabel(iso, now)` ("Evening · 5:16 PM", "Yesterday · 11:16 PM", "Mon Nov 30 · 9:40 PM"), `hourLabel(h)`, `durText(min)` (wraps `spanPhrase`) | `dayParts.test.mjs` (DST days, midnight edges) |
| `src/lib/sunTimes.js` | `sunTimes(lat, lng, ymd) → {sunrise, sunset}` in ET minutes or `null`; `isNight(min, sun)` | `sunTimes.test.mjs` (Charlotte 2026-12-01 ≈ 7:14 / 5:12 ±3 min; null lat → null; polar guard) |
| `src/lib/carIdentity.js` | `VISITOR_WORD`, `words()`, `identityOf(row, now, {audience})` → `{kind, glyph, who, resident}` | `carIdentity.test.mjs` |
| `src/lib/dayTimeline.js` | `dayCars`, `periodGroups`, `ribbonHours`, `readout`, `headline`, `todayChips`, `todayFlat`, `capHit` | `dayTimeline.test.mjs` |
| `src/lib/onProperty.js` | `axis(now)`, `barOf(row, axis)`, `sortRows(rows, 'longest'|'newest')`, `sections(rows, {filter, q, resAll})`, `hereChips`, `flatOrder` | `onProperty.test.mjs` |
| `src/lib/carStory.js` | `statusOf`, `sentence`, `storyRows(row, {events, boots, requests, now, audience})`, `earlierVisits`, `actionsFor(row, caps)` | `carStory.test.mjs` (no camera name ever in output; `check` hidden; boot words) |

### Create (components, `src/pages/office/day/`)

`useOfficeDay.js` (one loader: presence, boots pending + all, requests, permits; polling;
visibility) · `Glyphs.jsx` (house / ticket / triangle, moon / sunrise / sun icons, inline SVG
stroke) · `FilterBar.jsx` (chips, search, tip) · `DayRibbon.jsx` (ribbon, readout, Back to now,
press-drag on touch) · `DayPeriods.jsx` (period sections, visitor cards, resident line) ·
`OfficeTodayDay.jsx` (Today body) · `AxisHeader.jsx` + `StayRow.jsx` · `OfficeOnProperty.jsx`
(On Property body) · `CarPanel.jsx` (head, photo, boot block, story, actions) · `CarSheet.jsx`
(phone: full-screen sheet with Close, built on `src/ui/Sheet.jsx` or a portal like
`OfficeVehicles`, focus returned to the row on close).

### Modify

- `src/pages/office/OfficeToday.jsx`: replace the tiles row and the "On the property now" grid
  with `<OfficeTodayDay>`; keep pause banners, `PauseSheet`, Check a plate, Hold a car / Request
  a tow / Pause enforcement, and the registrations in "Needs your answer" (boot cards there are
  replaced by the banner + panel). Open question §9 on their placement.
- `src/pages/ALPRPropertyDetailPage.jsx`: labels "On Property" (L1568, L1821); render
  `OfficeOnProperty` where `OfficeVehicles` renders (L1594, L1958); shared `picked` state;
  pass `onAskPhoto`, `onHold`, `onRequestTow`, `onOpenPass`, `property` (lat/lng), `audience`.
- `dashboard.html` style block: new `od-` classes (8-pt spacing, Manrope + DM Mono already
  loaded, tokens for light and dark, ≥ 14 px text, focus rings, `prefers-reduced-motion`).
- `scripts/portalNaming.test.mjs`: the §6 exemption.
- `docs/office-screen.md`, `docs/property-page.md`.

### Delete / keep

- Delete `src/pages/office/OfficeVehicles.jsx` once On Property renders in both places (its
  `CarPanel` pieces are reused by import where useful: `DetailGroup`, `EvidenceCard`,
  `UnitHistory`). Keep `CarCard.jsx` (still used by `property/SimpleProperty.jsx`), keep
  `BootRequests.jsx` (`BootDecisionSheet` reused), keep `officeCars.js` (`carKind`, `matchesCar`,
  `passMinutesLeft`, `seenLabel` reused; `groupCars` / `filterChips` stay for SimpleProperty if
  used, else trimmed with their tests).
- No backend change.

### Test and check commands (`frontend/package.json`)

```
cd frontend
npm ci
npm test              # node --test scripts/*.test.mjs
npm run build         # esbuild: syntax / import check
npm run check:naming  # marketing guard (src is out of its scope)
cd ../tests && BASE_URL=http://localhost:8000 npm run visual:check   # after npm run dev; regenerate baseline only for this intentional change
```

## 9. Open questions for the owner (do not block the build; defaults in bold)

1. Boot answers cannot be undone (server rule). **Both answers ask once; no Undo.**
2. Hold / tow / photo open the Requests composer (tow's attestation lives there). **Keep the
   hand-off; no inline Undo.**
3. "Give a parking pass" has no route. **Hidden** until a backend route exists.
4. Long stays from missed exit reads. **Show durations; "Over 3 days" past 72 h.**
5. Where Today's existing registrations queue and tools go. **Below the day, under one quiet
   heading "Registrations and tools".**
6. Properties without `lat`/`lng`. **No daylight shading** (could be filled in the DB once).
