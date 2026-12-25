// ── Per-property feature flags and the bottom-nav rule ───────
//
// `GET /auth/me` returns, for every non-archived property on the account,
// `{id, name, address, role, member_status, verification_status,
//   property_type, features:{passes, qr, cameras}}` (spec §8.3). Nothing is a
// new column: `passes`, `qr` and `cameras` are derived server-side.
//
// Spec §5 layout rules: a leasing office that runs the portal and nothing else
// must not stare at three empty camera surfaces. When EVERY property on the
// account has `features.cameras=false` the owner nav is Properties · Account
// (the tab id stays `lots`); when any property has a camera, the full four
// tabs show. Analytics / Tow truck are never shown locked — the
// upsell lives inside the property page (§5.6), once.

// Task 27 shipped `pages/PartnerRequestsPage.jsx`, so the partner nav lists
// the tab. The page itself degrades to its empty state against a backend that
// has not deployed `/apartment/requests` yet.
export const partnerRequestsReady = true;

/**
 * A property that runs the portal only — no plate cameras.
 * Deliberately requires an EXPLICIT `cameras: false`: a legacy PostgREST row
 * (the `/auth/me` fallback in db.getProperties) carries no `features` at all,
 * and treating "unknown" as portal-only would hide Analytics/Tow
 * truck from an owner who does have cameras.
 */
export function isPortalOnly(property) {
  return property?.features?.cameras === false;
}

// Every tab id the dashboard knows. A `?tab=` deep link is only honoured for
// one of these; whether this particular account may SEE it is then settled by
// the coercion effect in App.jsx against the nav it actually gets.
export const KNOWN_TAB_IDS = [
  'overview', 'lots', 'requests', 'analytics', 'towactivity',
  'earnings', 'invoices', 'admin', 'lookup', 'activity', 'account', 'money',
  'problems', // Parking problems (App.jsx adds it to the nav)
  'boottows', // a tow company's boot tow requests (owner, 2026-12-24)
  'towcameras', // a tow-only account's camera feeds (owner, 2026-12-24)
];

// Tow-only accounts (owner, 2026-12-24): Advance Towing CLT (Marcus) "should only be able to see the tow requests and
// the camera feeds for the properties". Its logins get Boot tows · Cameras · Account and nothing else. Every page they
// could reach reads only the properties whose tow_company_id is theirs.
export const TOW_ONLY_PARTNER_IDS = ['512fb7f5-7789-44ea-96c9-c37ea24e58ca'];
export const TOW_ONLY_TABS = [
  { id: 'boottows', label: 'Boot tows' },
  { id: 'towcameras', label: 'Cameras' },
  { id: 'account', label: 'Account' },
];

export function isKnownTab(id) {
  return typeof id === 'string' && KNOWN_TAB_IDS.includes(id);
}

const OWNER_TABS = [
  // Jobs tab hidden until cameras read 100% — everything surfaces on the pass.
  { id: 'lots', label: 'Lots' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'towactivity', label: 'Tow truck' },
  { id: 'account', label: 'Account' },
];

// Properties that keep the classic office page (Gabe, 2026-11-11: "CHANGE
// STEVENSONS BACK TO HOW IT WAS THIS WAS FOR MEMORIAL AND FUTURE
// PROPERTIES"). Everything else — Mayfield Memorial and every property added
// after it — gets the Passes screen, the More menu and the trimmed nav.
export const CLASSIC_OFFICE_PROPERTY_IDS = new Set([
  'af974dbe-5836-4a10-9dc8-d5f12e5cb9cc', // Stevensons Apartments
]);

/** True for a property (row or id) that keeps the page as it was before 2026-11-11. */
export function isClassicOffice(property) {
  const id = typeof property === 'string' ? property : property?.id;
  return !!id && CLASSIC_OFFICE_PROPERTY_IDS.has(String(id).toLowerCase());
}

// A platform admin (Gabe, Victor): the portfolio table, the money, the console
// (spec 2026-11-16 Part 2). Analytics and Tow truck leave the bottom nav and
// are reached from links at the top of Properties; Earnings and Billing are the
// two sections of Money. App.jsx adds Enforcement before Account for the
// logins that see it.
const ADMIN_TABS = [
  { id: 'lots', label: 'Properties' },
  { id: 'money', label: 'Money' },
  { id: 'admin', label: 'Admin' },
  { id: 'account', label: 'Account' },
];

const OWNER_PORTAL_ONLY_TABS = [
  { id: 'lots', label: 'Properties' },
  { id: 'account', label: 'Account' },
];

/**
 * The base bottom-nav for a role. App.jsx splices its own extras (Earnings /
 * Billing when there is a money flow, the platform-admin console) in before Account and attaches badges.
 *
 * @param {'owner'|'partner'} role
 * @param {Array<object>|null|undefined} properties `/auth/me.properties`
 * @param {{partnerRequestsReady?: boolean, memberRole?: string|null, managerOnly?: boolean, platformAdmin?: boolean}} [opts]
 *   `memberRole` is the partner member's role (`admin` | `dispatcher` |
 *   `driver`); `driver` is a Truck. Ignored for an owner. `platformAdmin`
 *   (an owner signed in as a platform admin, not in View as Partner) gets the
 *   admin nav; ignored for a partner.
 * @returns {Array<{id: string, label: string}>}
 */
export function navTabsFor(role, properties, opts = {}) {
  if (role === 'partner' && opts.towOnly) return TOW_ONLY_TABS.map(t => ({ ...t }));
  if (role === 'partner' && opts.memberRole === 'driver') {
    // A Truck (tow-company team spec §2.3, P2). Their token carries no
    // `partner_id`, so Lots and Activity (PostgREST reads) would be empty
    // for them by construction; Lookup and Requests go through the API,
    // which scopes them to their assigned properties. Whatever those
    // properties are — the truck-plaza rule below is for everyone else.
    const requestsReady = opts.partnerRequestsReady ?? partnerRequestsReady;
    return [
      { id: 'lookup', label: 'Lookup' },
      ...(requestsReady ? [{ id: 'requests', label: 'Requests' }] : []),
      { id: 'account', label: 'Account' },
    ];
  }
  if (role === 'partner') {
    // Requests and Lookup are the communication portal's surfaces. A partner
    // whose only properties are truck plazas (NMLD) is not on the portal —
    // their nav stays Lots · Activity · Account, as before the portal shipped
    // (Gabe, 2026-10-09: "plate lookup is only for the communication portal").
    const list = Array.isArray(properties) ? properties : [];
    const onPortal = list.some(p => p && p.property_type !== 'truck_plaza');
    const requestsReady = (opts.partnerRequestsReady ?? partnerRequestsReady) && onPortal;
    // Earnings + Billing/Invoices are owner-only surfaces — partners must
    // NEVER see revenue_share, fee schedules, or QuickBooks state. Removed
    // 2026-04-28 per Gabe, and this list is why.
    return [
      { id: 'lots', label: 'Lots' },
      ...(requestsReady ? [{ id: 'requests', label: 'Requests' }] : []),
      // LotLogic's agents text the property's tow company to tow a booted car; the company answers here (owner,
      // 2026-12-24). Apartment / portal properties only, like Requests.
      ...(onPortal ? [{ id: 'boottows', label: 'Boot tows' }] : []),
      // Plate lookup — portal partners only (see onPortal above).
      ...(onPortal ? [{ id: 'lookup', label: 'Lookup' }] : []),
      { id: 'activity', label: 'Activity' },
      { id: 'account', label: 'Account' },
    ];
  }
  // A property manager (an owner who is not a platform admin) sees their
  // property and their account, nothing else: no Analytics, no Tow truck
  // (Gabe, 2026-11-11: "Managers see only their property"). Money surfaces
  // are App.jsx's extras and still follow showMoney.
  if (opts.platformAdmin) return ADMIN_TABS.map(t => ({ ...t }));
  if (opts.managerOnly) return OWNER_PORTAL_ONLY_TABS.map(t => ({ ...t }));
  const list = Array.isArray(properties) ? properties : [];
  const portalOnly = list.length > 0 && list.every(isPortalOnly);
  return (portalOnly ? OWNER_PORTAL_ONLY_TABS : OWNER_TABS).map(t => ({ ...t }));
}

/**
 * Where a session lands when its tab is not one it may see: a Truck on
 * Requests (spec §2.3 — Lots and Activity do not exist for them), everyone
 * else on Lots, as before.
 */
export function homeTabFor(memberRole, towOnly = false) {
  if (towOnly) return 'boottows';
  return memberRole === 'driver' ? 'requests' : 'lots';
}
