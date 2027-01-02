import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase, applySupabaseAuth } from './lib/supabase.js';
import { apiFetch } from './lib/api.js';
import { db } from './lib/db.js';
import { useTheme, useOnlineStatus } from './hooks.js';
import { haptic, NotifyManager } from './lib/notify.js';
import { useToast } from './ui/Toast.jsx';
import { SkeletonCards } from './ui/Skeletons.jsx';
import { NavIconJobs, NavIconLots, NavIconEarnings, NavIconAccount, NavIconActivity, NavIconOverview, NavIconRequests } from './ui/icons.jsx';
import { lazyPage } from './lib/lazyPage.js';
import { readDeepLink, cleanDeepLink, readPublicRoute, readJoinSlug, emptyDeepLink, readJoinReturnTo } from './lib/deepLink.js';
import { NATIVE, nativeSession, nativeSignedOut, onNativeOpen, nativeDeepLink } from './lib/native.js';
import { readActionToken, hideActionToken } from './lib/requestAction.js';
import { navTabsFor, partnerRequestsReady, isKnownTab, homeTabFor, isClassicOffice, TOW_ONLY_PARTNER_IDS } from './lib/features.js';
import { canSeeEnforcement, isLotLogicAgent } from './lib/enforcement.js';
import { verifyState, secondsUntilResend, cooldownRetryAfter, sentAtForRetryAfter } from './lib/verifyState.js';
import { requestsApi } from './lib/requestsApi.js';
import { VerifyBanner } from './ui/VerifyBanner.jsx';
import { VerifyEmailSheet } from './pages/property/VerifyEmailSheet.jsx';
import { pendingMembershipState } from './lib/membership.js';
import { badgeCount, countActionable, pendingPropertiesFrom } from './lib/partnerRequests.js';
import { listPath, openCountFrom, problemsEnabledFrom } from './lib/serviceRequests.js';
import { parseSlackRedirect, cleanSlackRedirectUrl } from './pages/account/slackSection.js';
import { EarningsPage } from './pages/EarningsPage.jsx';
import { InvoicesPage } from './pages/InvoicesPage.jsx';
import { ALPRPropertiesPage } from './pages/ALPRPropertiesPage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { PendingMembershipPage } from './pages/PendingMembershipPage.jsx';
import { RequestActionPage } from './pages/RequestActionPage.jsx';
import { OperatorActivityPage } from './pages/OperatorActivityPage.jsx';
import { OverviewPage } from './pages/OverviewPage.jsx';
import { AccountPage } from './pages/AccountPage.jsx';
import { PlateLookupPage } from './pages/PlateLookupPage.jsx';
import BootTowsPage from './pages/BootTowsPage.jsx';
import TowCamerasPage from './pages/TowCamerasPage.jsx';
import { SignupPage } from './pages/SignupPage.jsx';
import { headerName, partnerFieldsFromMe, isTruck, askAdminSentence } from './lib/partnerTeam.js';
import { SQUARE_RETURN_KEY } from './agent/logic.js';

// Square Point of Sale sends the agent's phone back here after a card charge
// (agent/logic.js squareChargeUrl). Keep what it sent for the Enforcement tab
// and show that tab, before the deep link below reads the address bar.
if (typeof window !== 'undefined' && window.location.pathname === '/app/square-return') {
  try { localStorage.setItem(SQUARE_RETURN_KEY, window.location.search || '?status=none'); } catch { /* private mode: the payment list covers it */ }
  window.history.replaceState(null, '', '/app?tab=enforcement');
}

// Heavy tabs — lazy so a phone loads a login form, not a billing console.
// Each of these eight modules also carries `export default` for this.
const JobsPage         = lazyPage(() => import('./pages/JobsPage.jsx'));
const AnalyticsPage    = lazyPage(() => import('./pages/AnalyticsPage.jsx'));
const TowActivityPage  = lazyPage(() => import('./pages/TowActivityPage.jsx'));
const AdminConsolePage = lazyPage(() => import('./pages/AdminConsolePage.jsx'));
// The platform admin's Properties table and Money tab (spec 2026-11-16 Part 2).
const AdminPropertiesPage = lazyPage(() => import('./pages/admin/AdminPropertiesPage.jsx'));
const MoneyPage        = lazyPage(() => import('./pages/MoneyPage.jsx'));
const EnforcementPage  = lazyPage(() => import('./pages/EnforcementPage.jsx'));
const PartnerRequestsPage = lazyPage(() => import('./pages/PartnerRequestsPage.jsx'));
const ServiceRequestsPage = lazyPage(() => import('./pages/ServiceRequestsPage.jsx'));

// The public (no-session) routes `vercel.json` rewrites into this bundle, and
// the page each one renders. `join` is Task 25's SignupPage; `request-action`
// is Task 29's `/r/<token>` page (spec §5.8) — it works signed out *and*
// signed in (the token carries its own authority, not a property-member
// login), so the same component is registered in both tables below. An
// unregistered route falls through to the sign-in form, whose "New property?
// Create your account" link is the door, so no portal link is a dead end.
const PUBLIC_ROUTE_PAGES = { join: SignupPage, 'request-action': RequestActionPage };
// Same table for a session that already exists: `join` differs there — spec
// §3.2, a signed-in manager opening someone else's link gets the
// add-property form (`mode="add-property"`), never a second sign-up;
// `request-action` renders identically whether or not the tapper is signed in.
const PUBLIC_ROUTE_PAGES_SIGNED_IN = { join: SignupPage, 'request-action': RequestActionPage };


// ── Main App ──────────────────────────────────────────────────
export function App() {
  const { addToast } = useToast();
  const { theme, toggle: toggleTheme } = useTheme();
  const { online, reconnected } = useOnlineStatus();
  const [owner, setOwner] = useState(() => {
    try {
      const s = localStorage.getItem('lotlogic_session');
      if (!s) return null;
      const parsed = JSON.parse(s);
      // Session expires after 7 days locally, or sooner if the JWT is missing.
      // Inside the iPhone app the shell put it there, so it drops its copy too.
      if (!parsed._token) {
        localStorage.removeItem('lotlogic_session');
        nativeSignedOut();
        return null;
      }
      if (parsed._ts && Date.now() - parsed._ts > 7 * 86400000) {
        localStorage.removeItem('lotlogic_session');
        nativeSignedOut();
        return null;
      }
      return parsed;
    } catch { return null; }
  });

  useEffect(() => {
    function onAuthExpired() {
      setOwner(null);
      // The server refused the token: inside the iPhone app the shell drops
      // its copy too, or it would keep the dead token behind Face ID.
      nativeSignedOut();
    }
    window.addEventListener('lotlogic:auth-expired', onAuthExpired);
    return () => window.removeEventListener('lotlogic:auth-expired', onAuthExpired);
  }, []);

  // Inside the iPhone app (lib/native.js) the shell keeps the session behind
  // Face ID and registers the phone for push with it, so it is handed the
  // session on load when one was restored, after every sign-in, and again
  // whenever the token or the account's email changes (a code-confirm
  // renewal, "Change email"). Every way the page drops its session posts
  // `signed_out`: `logout` below, a 401 (`lotlogic:auth-expired` above) and
  // a stored session refused at load. In a browser this never posts.
  useEffect(() => {
    if (!NATIVE) return;
    nativeSession(owner);
  }, [owner?._token, owner?.email, owner?._role]); // eslint-disable-line react-hooks/exhaustive-deps

  // Self-heal stale sessions: always re-fetch admin flags from /auth/me
  // on mount, so a user who was elevated to admin after their cached
  // session was stamped (even with explicit `false`) gets the upgrade
  // without having to log out + log in. The /auth/me lookup is cheap
  // (one row) and only runs once per token change.
  useEffect(() => {
    if (!owner?._token) return;
    apiFetch('/auth/me').then(me => {
      // A partner's /auth/me carries the COMPANY's email, and LotLogic's company row has none: requiring an email
      // dropped the whole answer, so a LotLogic agent never got `company_name` and was shown a tow company's
      // driver screen (Jeremiah, 2026-12-28: "Its still not scoped correctly"). Any typed answer is used.
      if (!me || !(me.email || me.type)) return;
      // The property list with its `features` flags. Absent on a backend that
      // has not deployed the portal shape yet — leave the state alone then, so
      // the nav keeps every tab rather than collapsing on a missing key.
      if (Array.isArray(me.properties)) { setProperties(me.properties); setPropertiesKnown(true); }
      setOwner(prev => {
        if (!prev) return prev;
        // email_verified / signup_source / created_at / email_verify_sent_at
        // drive verifyState() (Task 23, spec §3.5) — the banner/wall above
        // the page content and the "Resend in Ns" countdown in
        // VerifyEmailSheet. Compared explicitly (not just is_admin) so the
        // banner unmounts the moment this self-heal re-runs after a verify.
        const next = {
          is_admin: !!me.is_admin,
          is_platform_admin: !!me.is_platform_admin,
          email_verified: !!me.email_verified,
          signup_source: me.signup_source,
          created_at: me.created_at,
          email_verify_sent_at: me.email_verify_sent_at ?? null,
          // A partner: the company's name and, for a team login, the member
          // (spec 2026-10-18-tow-company-team §1.2). `{}` for an owner.
          ...partnerFieldsFromMe(me),
        };
        const unchanged = Object.keys(next).every(k => prev[k] === next[k]);
        if (unchanged) return prev; // no change — avoid state churn / re-renders
        const merged = { ...prev, ...next };
        try { localStorage.setItem('lotlogic_session', JSON.stringify(merged)); } catch {}
        return merged;
      });
    }).catch(() => { /* ignore — gate falls back to JWT decode */ });
  }, [owner?._token]);
  // Parse deep link from SMS: /violations/{id} → open jobs tab and highlight
  const [deepLinkViolationId] = useState(() => {
    const path = window.location.pathname || '';
    const match = path.match(/\/violations\/([0-9a-f-]{36})/i);
    return match ? match[1] : null;
  });
  // The two paths `vercel.json` rewrites into this bundle without a session:
  // `/join…` (Task 25's SignupPage) and `/r/…` (Task 29's request-action
  // page). Read once — this never changes without a navigation.
  // Settable, not a constant: a signup that completes on `/join/<slug>` turns
  // this session into a signed-in one while the address bar still says
  // `/join`. Without clearing the route here, the signed-in branch below
  // would answer that pathname with the add-property form instead of the
  // dashboard the new account is supposed to land on.
  const [publicRoute, setPublicRoute] = useState(() => readPublicRoute(window.location.pathname));
  const [publicSlug, setPublicSlug] = useState(() => readJoinSlug(window.location.pathname));
  // The token in a `/r/<token>` link (spec §5.8) — path only, query ignored
  // (the two email buttons are two different tokens at the same exact path).
  const [requestActionToken] = useState(() => readActionToken(window.location.pathname));
  // Parking problems (see the badge poll below): its open count, and whether
  // the server says this login covers a property that takes reports.
  const [problemsBadge, setProblemsBadge] = useState(0);
  const [problemsEnabled, setProblemsEnabled] = useState(false);
  // Then take that 48 h bearer token out of the address bar (`/r/<token>` →
  // `/r`) so it is not left in history, screenshots or error reports; the
  // page POSTs from this state, never from the url.
  useEffect(() => { if (requestActionToken) hideActionToken(window); }, [requestActionToken]);
  // `/app?property=…&section=…&request=…&tab=…&firstrun=&verify=&upload=&plate=`
  // — the portal's email and Slack buttons. Captured on mount before anything
  // can rewrite the address bar, applied once the session exists, then cleaned
  // out of the url so a refresh does not replay `firstrun`.
  const [deepLink, setDeepLink] = useState(() => readDeepLink(window.location.search));
  const clearDeepLink = useCallback(() => setDeepLink(emptyDeepLink()), []);

  // ── VerifyEmailSheet (Task 23, spec §5.9) ──────────────────
  // Owned here, not by whichever page happens to open it, because the sheet
  // is reached from three independent places: the banner/wall below, the
  // `?verify=1` deep link, and (once Task 22 lands) a tow/photo/pending-hold
  // gate via `onNeedVerify(resume)`. `verifySheetMode` picks the sub-view
  // ('code' default, 'changeEmail' when opened via "Change email");
  // `verifyFromWall` is the no-✕/Sign-out variant; `verifyResumeRef` holds
  // the submit a gate was waiting on, fired once on success and then forgotten.
  const [verifySheetOpen, setVerifySheetOpen] = useState(false);
  const [verifySheetMode, setVerifySheetMode] = useState('code');
  const [verifyFromWall, setVerifyFromWall] = useState(false);
  const verifyResumeRef = useRef(null);
  const openVerifySheet = useCallback((opts) => {
    const { mode = 'code', fromWall = false, resume = null } = opts || {};
    verifyResumeRef.current = typeof resume === 'function' ? resume : null;
    setVerifySheetMode(mode);
    setVerifyFromWall(fromWall);
    setVerifySheetOpen(true);
  }, []);
  const closeVerifySheet = useCallback(() => {
    setVerifySheetOpen(false);
    verifyResumeRef.current = null;
  }, []);
  // The shape Task 22's composer expects: `onNeedVerify(resume)`, one arg.
  const onNeedVerify = useCallback((resume) => openVerifySheet({ mode: 'code', fromWall: false, resume }), [openVerifySheet]);
  const handleVerifySuccess = useCallback((resp) => {
    setOwner(prev => {
      if (!prev) return prev;
      const merged = { ...prev, email_verified: true };
      // SIGNUP_VERIFY_FIRST's verify-email response carries the login shape
      // (spec §5.9 success row) — pick up the fresh token so the session
      // that landed signed-in-via-code keeps working.
      if (resp && typeof resp.token === 'string') { merged._token = resp.token; merged._ts = Date.now(); }
      try { localStorage.setItem('lotlogic_session', JSON.stringify(merged)); } catch {}
      return merged;
    });
    setVerifySheetOpen(false);
    addToast('Email confirmed', 'success');
    const resume = verifyResumeRef.current;
    verifyResumeRef.current = null;
    if (resume) resume();
  }, [addToast]);
  // VerifyEmailSheet's "Change email" success only updates its own local
  // `currentEmail` — this is what keeps `owner.email` (what the banner
  // actually renders) in sync, the same persist-to-session pattern
  // `handleVerifySuccess` above uses.
  const handleEmailChanged = useCallback((newEmail) => {
    setOwner(prev => {
      if (!prev) return prev;
      const merged = { ...prev, email: newEmail };
      try { localStorage.setItem('lotlogic_session', JSON.stringify(merged)); } catch {}
      return merged;
    });
  }, []);
  // A bare "Resend" tap from the banner/wall (not through the sheet) — the
  // cooldown gate is enforced by disabling the button (see bannerResendDisabled
  // below), but a raced double-tap (e.g. right after signup auto-sends the
  // first code) can still reach the server inside the 60s window and get
  // back the spec's documented 429 `resend_cooldown {retry_after}`. That is
  // not the same failure as a genuine offline/network error and must not
  // show the same "can't reach" toast — mirrors VerifyEmailSheet's own
  // resend() handling.
  const handleBannerResend = useCallback(() => {
    requestsApi.resendVerification({}).then(() => {
      setOwner(prev => (prev ? { ...prev, email_verify_sent_at: new Date().toISOString() } : prev));
      addToast('Sent. Check your email — and the spam folder.', 'success');
    }).catch((e) => {
      const retryAfter = cooldownRetryAfter(e);
      if (retryAfter !== null) {
        // Rebase email_verify_sent_at so secondsUntilResend() (driving
        // bannerResendDisabled) agrees with the server's retry_after,
        // instead of trusting a client clock that raced ahead of it.
        setOwner(prev => (prev ? { ...prev, email_verify_sent_at: sentAtForRetryAfter(retryAfter) } : prev));
        addToast(`Already sent — try again in ${retryAfter}s.`, 'error');
        return;
      }
      addToast("Can't reach LotLogic — try again.", 'error');
    });
  }, [addToast]);
  // `/auth/me.properties` — the per-property `features` flags behind the
  // bottom-nav rule (spec §5) and the §5.6 upsell chips.
  const [properties, setProperties] = useState([]);
  // True once `/auth/me` has answered with a list — until then an empty
  // `properties` means "not known yet", not "none" (a Truck's empty state
  // must not flash on load).
  const [propertiesKnown, setPropertiesKnown] = useState(false);
  // id → name, for the partner Requests tab's property group headers: the
  // request shape carries `property_id`, not the name.
  const propertyNames = useMemo(() => {
    const map = {};
    for (const p of (Array.isArray(properties) ? properties : [])) if (p?.id) map[p.id] = p.name || p.id;
    return map;
  }, [properties]);
  const [tab, setTab] = useState(() => {
    // Jobs tab is hidden (camera-driven; unreliable until cameras read 100% of
    // cars). Land on Lots and coerce any persisted 'jobs' so nobody opens it.
    try { const t = localStorage.getItem('lotlogic_tab'); return (!t || t === 'jobs') ? 'lots' : t; } catch { return 'lots'; }
  });
  const [lots, setLots] = useState([]);
  // True after the first successful lots fetch — tab coercion must not run
  // before this or a persisted Earnings/Billing tab gets bounced (and
  // re-persisted as 'lots') while `lots` is still the initial [].
  const [lotsLoaded, setLotsLoaded] = useState(false);
  const [lotStates, setLotStates] = useState({});
  const [violations, setViolations] = useState([]);
  const [alprViolations, setAlprViolations] = useState([]);
  const [partners, setPartners] = useState([]);
  const [viewAs, setViewAs] = useState(null); // null = owner view, partner object = partner-portal impersonation
  const [partnerSwitcherOpen, setPartnerSwitcherOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(() => {
    try { const v = localStorage.getItem('lotlogic_autorefresh'); return v !== 'false'; } catch { return true; }
  });
  const [refreshInterval, setRefreshInterval] = useState(() => {
    try { return parseInt(localStorage.getItem('lotlogic_refresh_interval')) || 30000; } catch { return 30000; }
  });
  const timerRef = useRef(null);

  // Persist settings across refresh
  useEffect(() => {
    try { localStorage.setItem('lotlogic_tab', tab); } catch {}
  }, [tab]);
  useEffect(() => {
    try { localStorage.setItem('lotlogic_autorefresh', String(autoRefresh)); } catch {}
  }, [autoRefresh]);
  useEffect(() => {
    try { localStorage.setItem('lotlogic_refresh_interval', String(refreshInterval)); } catch {}
  }, [refreshInterval]);

  const isOwner = owner?._role === 'owner' && !viewAs;
  const isOperator = owner?._role === 'partner' || !!viewAs;
  // Who is gated (spec §3.5): only a self-serve owner account that hasn't
  // confirmed. `viewAs` / partner sessions never carry signup_source, so
  // verifyState() falls through to 'verified' for them on its own.
  const emailVerifyState = isOwner ? verifyState(owner) : 'verified';
  // The banner/wall "Resend" button's client-side cooldown gate. `resendTick`
  // itself is unused — it only exists to force a re-render once a second so
  // `secondsUntilResend` (evaluated fresh against the real clock every
  // render) counts down and the button re-enables on its own, the same way
  // VerifyEmailSheet's own countdown does.
  const [, setResendTick] = useState(0);
  useEffect(() => {
    if (emailVerifyState === 'verified') return undefined;
    const id = setInterval(() => setResendTick(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [emailVerifyState]);
  const bannerResendDisabled = emailVerifyState !== 'verified'
    && secondsUntilResend(owner?.email_verify_sent_at) > 0;
  // Platform-admin (Gabe / Victor / Standard Vending) — gets admin-only surfaces.
  // Sourced from the JWT claim issued by /auth/login. Never set this from
  // partner-controlled state.
  // The signed-in account itself, whether or not it is viewing as a partner.
  const signedInAdmin = (() => {
    // Prefer the in-memory owner object (server-fresh from /auth/login or
    // the /auth/me self-heal above). Fall back to JWT-decode for the
    // first render before the owner state is hydrated.
    if (owner?.is_platform_admin === true) return true;
    if (owner?.is_platform_admin === false) return false;
    try {
      const tok = JSON.parse(localStorage.getItem('lotlogic_session') || '{}')._token;
      if (!tok) return false;
      const p = JSON.parse(atob(tok.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
      return !!p.is_platform_admin;
    } catch { return false; }
  })();
  const isPlatformAdmin = !viewAs && signedInAdmin;

  // The leasing office (Victor, 2026-11-12): an owner who is not a platform
  // admin and whose every property uses the office screen (not Stevenson's
  // classic page). Owner-only controls (Archive, Add a property, camera
  // registration, refresh/system settings) are hidden for it, and with one
  // property there is no list to go back to. Platform admins and classic
  // properties keep the page exactly as it was.
  const officeMode = isOwner && !isPlatformAdmin && !viewAs && propertiesKnown
    && (properties || []).length > 0 && !(properties || []).some(isClassicOffice);
  const officeSingle = officeMode && properties.length === 1;
  // When viewing as a partner, filter lots/violations to that partner's lots
  // `_platformAdmin` rides on the user object so the property page can tell
  // Gabe's account (keeps the owner "All" surfaces) from a manager's.
  const effectiveUser = useMemo(
    () => (viewAs ? { ...viewAs, _role: 'partner' } : (owner ? { ...owner, _platformAdmin: isPlatformAdmin } : owner)),
    [viewAs, owner, isPlatformAdmin],
  );
  // A Truck signed in (tow-company team spec §2.3, P2). Their token carries
  // no `partner_id`, so every PostgREST read is empty for them: they get
  // Lookup · Requests · Account, and no page that reads `supabase.from(...)`
  // renders for them — the tab guards below, not just the hidden nav. View
  // as Partner is the company's own view, never a Truck's.
  const truck = !viewAs && isTruck(owner);
  // A tow-only company's login (features.js TOW_ONLY_PARTNER_IDS): Boot tows · Cameras · Account only.
  const towOnly = !viewAs && owner?._role === 'partner' && TOW_ONLY_PARTNER_IDS.includes(owner?.id);
  // "Ask {Admin name} to assign you a property." once `/auth/me` says a
  // Truck has none.
  const noPropertyNote = truck && propertiesKnown && properties.length === 0
    ? askAdminSentence(owner?.member_admin_name)
    : null;

  const viewAsLotIdsEarly = viewAs ? lots.filter(l => l.partner_id === viewAs.id).map(l => l.id) : null;
  // SaaS accounts (all-apartment, e.g. N Style + the apartment owners) have no
  // per-tow money flow: no legacy `lots` rows → no Earnings/Billing tabs, no
  // fee-schedule editor. Platform admins always see money surfaces; in
  // View-as-Partner the check runs against the impersonated partner's lots so
  // the admin sees exactly what that partner sees. No new flag anywhere —
  // "has zero legacy lots" IS the SaaS derivation (spec 2026-08-12).
  const showMoney = (isPlatformAdmin && !viewAs)
    || (viewAsLotIdsEarly ? viewAsLotIdsEarly.length > 0 : (lots || []).length > 0);

  // ── Bottom nav ─────────────────────────────────────────────
  // Base nav from the role + `/auth/me.properties` (spec §5: an account whose
  // every property has `features.cameras=false` gets Properties · Account,
  // tab id `lots`; any camera brings back the five). The account-specific
  // extras — money surfaces, the platform-admin console
  // — splice in ahead of Account, which stays last.
  const enforcementAllowed = canSeeEnforcement(owner, viewAs);
  // A LotLogic boot agent (a team member of the "LotLogic" company): their
  // work is the Enforcement tab, so it is their whole nav with Account
  // (Gabe, 2026-11-16: "merge the lotlogic agent into the enforcement tab").
  // LotLogic is no property's tow company, so Lookup and Requests would be
  // empty for them; the properties they cover are listed in the tab instead.
  const agentMode = !viewAs && isLotLogicAgent(owner);
  // A LotLogic driver (a bootman): Cameras · Boots, nothing else (owner, 2026-12-27: Jeremiah "needs to see the
  // cameras from 3720 and 5015 and he needs to see his boots two tabs for him, cameras and boots ... nothing else").
  const bootman = agentMode && owner?.member_role === 'driver';
  // A platform admin, signed in as themselves (isPlatformAdmin is false in
  // View as Partner): Properties · Money · Admin (+ Enforcement) · Account,
  // the Properties tab is the portfolio table, and Money is Earnings + Billing
  // (spec 2026-11-16 Part 2). The base nav (features.js ADMIN_TABS) carries
  // Money and Admin, so the extras below add only Enforcement for them.
  const adminTable = isOwner && isPlatformAdmin;
  const navExtras = isOwner
    ? [
      // SaaS (all-apartment) owners have no per-tow money flow — see showMoney.
      ...(showMoney && !adminTable ? [
        { id: 'earnings', label: 'Earnings' },
        { id: 'invoices', label: 'Billing' },
      ] : []),
      // The Smart Boot fleet: gabriel@ and victor@lotlogicparking.com only
      // (lib/enforcement.js). The boot-portal function checks the email
      // again on every call; this only decides whether the tab shows.
      ...(enforcementAllowed ? [
        { id: 'enforcement', label: 'Enforcement' },
      ] : []),
    ]
    : [];
  // Parking problems: the reports sent from an apartment's QR page. The
  // office, a platform admin, the enforcement company and LotLogic's agents
  // read them; the backend scopes the list. The tab shows only when the
  // server says the login covers a property that takes reports (or has open
  // ones): properties.service_requests_enabled is per property, so every
  // other office and tow company sees no empty tab.
  const problemsAllowed = problemsEnabled;
  const problemsTab = problemsAllowed ? [{ id: 'problems', label: 'Parking problems' }] : [];
  const navTabs = (() => {
    if (bootman) return [{ id: 'towcameras', label: 'Cameras' }, { id: 'enforcement', label: 'Boots' }];
    if (agentMode) return [{ id: 'enforcement', label: 'Enforcement' }, ...problemsTab, { id: 'account', label: 'Account' }];
    if (towOnly) return navTabsFor('partner', properties, { towOnly: true });
    const base = navTabsFor(isOwner ? 'owner' : 'partner', properties, { partnerRequestsReady, memberRole: truck ? 'driver' : null, managerOnly: isOwner && !isPlatformAdmin && !(properties || []).some(isClassicOffice), platformAdmin: adminTable });
    const account = base.filter(t => t.id === 'account');
    // One property: the tab opens it on Today (spec 2026-11-16 Part 1), so
    // "Properties" (a list of one) reads "Home". Not "Today": the page's own
    // Today | Vehicles switch says which of the two is showing, and a bottom
    // tab reading "Today" stayed lit on Vehicles (review 2026-11-17).
    const rest = base.filter(t => t.id !== 'account')
      .map(t => (officeSingle && t.id === 'lots' ? { ...t, label: 'Home' } : t));
    return [...rest, ...navExtras, ...problemsTab, ...account];
  })();
  // Overview has no nav button (it is reached from the cards) but is a real
  // owner tab, so it stays valid. Not for a platform admin: the Properties
  // table replaced it, and a remembered 'overview' lands on the table.
  // A platform admin also reaches Analytics and Tow truck from the links at
  // the top of Properties; they left the bottom nav, not the app.
  const validTabs = isOwner
    ? [...(adminTable ? ['analytics', 'towactivity'] : ['overview']), ...navTabs.map(t => t.id)]
    : navTabs.map(t => t.id);

  useEffect(() => {
    if (!owner) return;
    // Don't coerce until lots have actually loaded once — showMoney is false
    // until then, and coercing a persisted 'earnings' tab away during that
    // window would bounce a legitimate legacy owner to Lots (and the
    // tab-persistence effect would write the bounce back to localStorage).
    // The transient `loading` flag is NOT a safe guard here: on mount this
    // effect fires before the loadData effect ever sets loading=true.
    // A Truck's nav never depends on lots, so it is settled at once: a Truck
    // landing on Lots or Activity (the default tab, a remembered one, a
    // `?property=` link) goes to Requests.
    if (!lotsLoaded && !truck && !towOnly) return;
    if (!validTabs.includes(tab)) {
      // An admin's remembered Earnings or Billing tab is now a section of Money.
      const home = agentMode ? 'enforcement'
        : (adminTable && (tab === 'earnings' || tab === 'invoices')) ? 'money'
        : homeTabFor(truck ? 'driver' : null, towOnly);
      setTab(validTabs.includes(home) ? home : (validTabs[0] || 'account'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, viewAs, isOwner, isPlatformAdmin, tab, showMoney, lotsLoaded, truck, towOnly, agentMode, adminTable, validTabs.join(',')]);

  // Apply the deep link, once, as soon as there is a session. Deliberately not
  // while signed out: the query has to survive the sign-in (LoginPage replays
  // it), and cleaning it then would throw away the request the email named.
  // `tab` wins when it names a real tab; otherwise a `property` link means
  // Lots, because that is where the property page lives. `verify` (the code
  // email's `/app?verify=1`, spec §5.9) opens VerifyEmailSheet directly — the
  // rest (`section`, `request`, `firstrun`, `upload`) travel down to the
  // Lots page as props.
  const deepLinkAppliedRef = useRef(false);
  useEffect(() => {
    if (!owner || deepLinkAppliedRef.current) return;
    deepLinkAppliedRef.current = true;
    if (deepLink.tab && isKnownTab(deepLink.tab)) setTab(deepLink.tab);
    else if (deepLink.property) setTab('lots');
    if (deepLink.verify) openVerifySheet({ mode: 'code', fromWall: false });
    cleanDeepLink();
  }, [owner, deepLink, openVerifySheet]);

  // `window.LOTLOGIC_NATIVE_OPEN(url)` — the iPhone app's push tap, on a page
  // that is already loaded (lib/native.js accepts only the dashboard's own
  // `/app` links). The url becomes the deep link exactly as if the page had
  // been opened on it: the address bar takes it, the apply-once effect above
  // runs again, and `navNonce` remounts the open tab so the Lots page, the
  // property page and its Requests section read their deep-link props afresh
  // instead of keeping the ones they mounted with. Signed out, the link waits
  // in `deepLink` for the sign-in, like a cold start's. Never in a browser.
  const [navNonce, setNavNonce] = useState(0);
  useEffect(() => {
    if (!NATIVE) return undefined;
    return onNativeOpen((target) => {
      try { window.history.replaceState(null, '', target); } catch { /* blocked */ }
      setPublicRoute(null);
      setViewAs(null);
      setDeepLink(nativeDeepLink(target));
      deepLinkAppliedRef.current = false;
      setNavNonce(n => n + 1);
    });
  }, []);

  // `/slack/oauth_redirect` lands the partner back on
  // `/app?tab=account&slack=connected` (or `…&slack=error`) — a key
  // deepLink.js deliberately leaves alone ("for whoever owns it"). Read it
  // once on mount, toast the spec's verbatim copy, then strip just that key
  // so a refresh of the Account tab does not replay the toast.
  const slackRedirectHandledRef = useRef(false);
  useEffect(() => {
    if (slackRedirectHandledRef.current) return;
    slackRedirectHandledRef.current = true;
    const outcome = parseSlackRedirect(window.location.search);
    if (!outcome) return;
    if (outcome === 'connected') {
      addToast("Connected to your Slack. Now invite @LotLogic to the channel your crew uses.", 'success');
    } else {
      addToast("Slack didn't connect — try again from Account.", 'error');
    }
    try {
      window.history.replaceState(null, '', cleanSlackRedirectUrl(window.location.pathname, window.location.search));
    } catch { /* non-browser / blocked */ }
  }, [addToast]);
  const viewAsLotIds = viewAsLotIdsEarly;
  const effectiveLots = viewAsLotIds ? lots.filter(l => viewAsLotIds.includes(l.id)) : lots;
  const effectiveViolations = viewAsLotIds ? violations.filter(v => viewAsLotIds.includes(v.lot_id)) : violations;
  const effectiveLotStates = viewAsLotIds
    ? Object.fromEntries(Object.entries(lotStates).filter(([id]) => viewAsLotIds.includes(id)))
    : lotStates;

  const realtimeRef = useRef(null);
  const loadIdRef = useRef(0); // Guard against race conditions in concurrent loadData calls

  const loadData = useCallback(async (o, silent = false) => {
    if (!o) return;
    const myId = ++loadIdRef.current; // Each call gets a unique ID
    // A Truck: every read below is PostgREST, which answers nothing for a
    // token without `partner_id` — so ask nothing, and settle on empty.
    if (isTruck(o)) {
      setLots([]); setLotsLoaded(true); setLotStates({}); setViolations([]); setAlprViolations([]);
      setLastRefresh(new Date());
      return;
    }
    if (!silent) setLoading(true);
    try {
      const filter = o._role === 'partner'
        ? { partner_id: o.id }
        : { owner_id: o.id };
      const lotsData = await db.getLots(filter);
      if (loadIdRef.current !== myId) return; // Stale call, discard
      setLots(lotsData);
      setLotsLoaded(true);

      // Fetch enforcement partners across both lots.partner_id and
      // properties.tow_company_id so ALPR-only properties (no lots row)
      // still surface their tow operator in the partner switcher.
      if (o._role === 'owner') {
        // Platform admins see every property, including apartment lots owned by
        // leasing offices — so pull partners across ALL properties (getAllPartnersForAdmin)
        // to surface e.g. N Style Towing in "View as Partner". Regular owners
        // stay scoped to their own properties' partners.
        (o.is_platform_admin ? db.getAllPartnersForAdmin() : db.getPartnersForOwner(o.id))
          .then(p => setPartners(p)).catch(() => {});
      }

      const [states, violsArrays] = await Promise.all([
        Promise.all(lotsData.map(l => db.getLotState(l.id).then(s => [l.id, s]).catch(() => [l.id, null]))),
        Promise.all(lotsData.map(l => db.getViolations(l.id).catch(() => []))),
      ]);
      if (loadIdRef.current !== myId) return; // Stale call, discard

      setLotStates(Object.fromEntries(states));

      const flat = [];
      lotsData.forEach((lot, i) => {
        const data = violsArrays[i];
        const items = Array.isArray(data) ? data : (data?.items || []);
        items.forEach(v => flat.push({ ...v, lot_id: v.lot_id || lot.id }));
      });
      setViolations(flat);

      // Load ALPR violations (all statuses for Jobs page + Passes tab)
      db.getAllALPRViolations(o.id, null, o._role).then(v => setAlprViolations(v)).catch(() => {});

      setLastRefresh(new Date());
    } catch (e) {
      console.error(e);
      if (!silent) addToast('Failed to load data. Check your connection.', 'error');
    }
    finally { if (!silent) setLoading(false); }
  }, [addToast]);

  // `?return_to=` (spec §3.4a door (c)): the "You already have an account"
  // card on `/join/<slug>` sends the visitor to `/app?return_to=%2Fjoin%2F…`
  // to sign in. Once signed in they belong back on that `/join` link, which
  // the signed-in branch below answers with the add-property form, prefilled
  // from the sessionStorage draft. Only `/join` or `/join/<slug>` is
  // honoured (`readJoinReturnTo`); the key is stripped from the address
  // either way so a refresh cannot replay it.
  function applyJoinReturnTo() {
    const r = readJoinReturnTo(window.location.search);
    if (!r.present) return;
    const url = r.path || `${window.location.pathname}${r.rest}${window.location.hash || ''}`;
    try { window.history.replaceState(null, '', url); } catch { /* blocked */ }
    if (r.path) {
      setPublicSlug(r.slug);
      setPublicRoute('join');
    }
  }
  // Already signed in when the link was opened (another tab signed in first).
  useEffect(() => { if (owner) applyJoinReturnTo(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function login(o) {
    applyJoinReturnTo();
    const session = { ...o, _ts: Date.now() };
    setOwner(session);
    try { localStorage.setItem('lotlogic_session', JSON.stringify(session)); } catch {}
    applySupabaseAuth(session._token);
    loadData(session);

    // Partners: enrich the in-memory user with their fee + plate fields so the
    // PartnerFeeEditor and the "add tow-truck plates" nudge render against
    // real data instead of placeholders. Backend's GET /partners/me strips
    // these fields by design (PartnerSelfResponse), so go straight to
    // Supabase — column-level RLS allows the partner to SELECT their own row.
    if (session._role === 'partner' && !isTruck(session) && supabase && session.id) {
      supabase
        .from('enforcement_partners')
        .select('tow_fee, boot_fee, tow_truck_plates')
        .eq('id', session.id)
        .maybeSingle()
        .then(({ data, error }) => {
          if (error || !data) return;
          // Onto the CURRENT session, not the login-time one: the /auth/me
          // self-heal may have landed first, and a team member's company
          // name comes only from there.
          setOwner(prev => {
            // Gone, or a different account signed in meanwhile: leave it alone.
            if (!prev || prev.id !== session.id) return prev;
            const merged = { ...prev, ...data, _ts: Date.now() };
            try { localStorage.setItem('lotlogic_session', JSON.stringify(merged)); } catch {}
            return merged;
          });
        });
    }
  }

  // `SignupPage`'s `onDone` (spec §3.4 step 5 / §3.6). Three things the plain
  // `login` cannot do on its own, and all three have to happen in the same
  // commit or the new account lands on the wrong screen:
  //   1. leave `/join` — `publicRoute` was read from the pathname on mount
  //      and the address bar still says `/join/<slug>`;
  //   2. replace the address with the url the response names
  //      (`/app?property=…&section=requests&firstrun=1`, or a bare `/app`
  //      for the pending-membership path);
  //   3. re-read the deep link from THAT url, because `deepLink` was parsed
  //      at mount from a query that did not exist yet — the apply-once effect
  //      below would otherwise fire against an empty one and `firstrun`,
  //      `property` and `section` would all be lost.
  function handleJoinDone(session, nav) {
    const url = (nav && nav.url) || '/app';
    try { window.history.replaceState(null, '', url); } catch { /* blocked */ }
    const q = url.indexOf('?');
    setDeepLink(readDeepLink(q === -1 ? '' : url.slice(q)));
    deepLinkAppliedRef.current = false;
    setPublicRoute(null);
    login(session);
  }

  // Re-pulls `/auth/me.properties` after AddPropertyForm (inside Account)
  // adds a property or sends a join request — the nav, the pending-
  // membership gate above and AccountPage's Team list all key off this
  // state, and none of them refetch it on their own.
  function refreshProperties() {
    apiFetch('/auth/me').then(me => {
      if (me && Array.isArray(me.properties)) { setProperties(me.properties); setPropertiesKnown(true); }
    }).catch(() => {});
  }

  function logout() {
    loadIdRef.current++; // Invalidate any in-flight loadData calls
    clearInterval(timerRef.current);
    if (realtimeRef.current) { supabase?.removeChannel(realtimeRef.current); realtimeRef.current = null; }
    if (alprRealtimeRef.current) { supabase?.removeChannel(alprRealtimeRef.current); alprRealtimeRef.current = null; }
    setOwner(null); setLots([]); setLotsLoaded(false); setLotStates({}); setViolations([]); setAlprViolations([]); setPartners([]); setViewAs(null);
    // The next account's property list is its own: a Truck signing in after
    // an Admin on this device must not inherit the Admin's.
    setProperties([]); setPropertiesKnown(false);
    setTab('lots');
    try { localStorage.removeItem('lotlogic_session'); localStorage.removeItem('lotlogic_email'); } catch {}
    nativeSignedOut();
  }

  // Pull-to-refresh handler
  async function handlePullRefresh() {
    if (refreshing || !owner) return;
    setRefreshing(true);
    haptic('medium');
    await loadData(owner, true);
    setRefreshing(false);
    haptic('light');
  }

  // Pull-to-refresh gesture
  const touchStartY = useRef(0);
  const pullDistance = useRef(0);
  const [showPTR, setShowPTR] = useState(false);
  useEffect(() => {
    if (!owner) return;
    const el = document.querySelector('.page-content');
    if (!el) return;
    // The window scrolls, not .page-content (whose scrollTop is always 0), so "at the top" is window.scrollY. A drag
    // that starts on a signature pad, a field or a form is signing or typing, never a refresh (iPhone, 2026-12-30).
    const atTop = () => (window.scrollY || document.documentElement.scrollTop || 0) <= 0;
    const ignored = (t) => !!(t && t.closest && t.closest('canvas, input, textarea, select, form, .enf-form'));
    function onTouchStart(e) { touchStartY.current = atTop() && !ignored(e.target) ? e.touches[0].clientY : 0; }
    function onTouchMove(e) {
      if (!touchStartY.current) return;
      pullDistance.current = e.touches[0].clientY - touchStartY.current;
      if (pullDistance.current > 60 && atTop()) setShowPTR(true);
    }
    function onTouchEnd() {
      if (showPTR || pullDistance.current > 80) handlePullRefresh();
      touchStartY.current = 0; pullDistance.current = 0; setShowPTR(false);
    }
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }); // eslint-disable-line -- intentionally re-runs to capture latest handlePullRefresh/showPTR

  // Bumped by the Requests page after any write, so the badge drops the moment
  // Austin clears something instead of up to a minute later. The callback is
  // stable so the page's own effects do not re-run on every App render.
  const [badgeNonce, setBadgeNonce] = useState(0);
  const bumpRequestsBadge = useCallback(() => setBadgeNonce(n => n + 1), []);

  // Partner Requests badge (spec §5.4). **Active tows + active photo requests
  // + unconfirmed properties + pending join requests** — what N Style must act
  // on. Holds are deliberately NOT counted: they are the steady-state volume,
  // and "a badge of 14 that never clears is a badge he stops reading".
  //
  // Three reads, polled every 60 s:
  //   `/apartment/requests?view=active`  — the tows and photos (the route
  //        already excludes archived and rejected properties, so the badge and
  //        the list agree by construction);
  //   `/partner/properties?verification_status=pending` — the confirm cards;
  //   `/auth/me.pending_joins`           — the membership requests, taken from
  //        the count the server emits, never derived from a members listing.
  // Every one of them tolerates a 404 so the tab survives a backend that has
  // not deployed the portal routers yet.
  const [requestsBadge, setRequestsBadge] = useState(0);
  const [pendingJoins, setPendingJoins] = useState(0);
  useEffect(() => {
    if (!owner || !isOperator) { setRequestsBadge(0); setPendingJoins(0); return; }
    let cancelled = false;
    async function refreshRequestsBadge() {
      const [active, pendingProps, me] = await Promise.all([
        apiFetch('/apartment/requests?view=active&limit=200').catch(() => null),
        apiFetch('/partner/properties?verification_status=pending').catch(() => null),
        apiFetch('/auth/me').catch(() => null),
      ]);
      if (cancelled) return;
      const items = Array.isArray(active?.items) ? active.items : [];
      const { tows, photos } = countActionable(items);
      // routers/partner_properties.py answers `{properties: [...]}`; `{items}` and a bare array too.
      const pendingList = pendingPropertiesFrom(pendingProps);
      const joins = Number(me?.pending_joins) || 0;
      setPendingJoins(joins);
      setRequestsBadge(badgeCount({ tows, photos, pendingProps: pendingList.length, pendingJoins: joins }));
    }
    refreshRequestsBadge();
    const t = setInterval(refreshRequestsBadge, 60_000);
    return () => { cancelled = true; clearInterval(t); };
  }, [owner, isOperator, badgeNonce]);

  // Parking problems badge: the server's `open_count`, read every 60 s and
  // when the window regains focus. The Parking problems page hands its own
  // count back after every read and write. A failed read (the route not
  // deployed yet) keeps the badge at what it was, 0 at first, with no toast.
  useEffect(() => {
    if (!owner) { setProblemsBadge(0); setProblemsEnabled(false); return undefined; }
    let cancelled = false;
    async function refreshProblemsBadge() {
      if (document.visibilityState === 'hidden') return;
      const body = await apiFetch(listPath('open')).catch(() => undefined);
      if (!cancelled && body !== undefined) {
        setProblemsBadge(openCountFrom(body));
        setProblemsEnabled(problemsEnabledFrom(body));
      }
    }
    refreshProblemsBadge();
    const t = setInterval(refreshProblemsBadge, 60_000);
    window.addEventListener('focus', refreshProblemsBadge);
    return () => { cancelled = true; clearInterval(t); window.removeEventListener('focus', refreshProblemsBadge); };
  }, [owner, viewAs]);

  // Load data on mount if session was restored
  useEffect(() => { if (owner) loadData(owner); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Retry on reconnect
  useEffect(() => { if (reconnected && owner) loadData(owner, true); }, [reconnected]);

  // Auto-refresh + session expiration check
  useEffect(() => {
    if (!owner) return;
    if (!autoRefresh) { clearInterval(timerRef.current); return; }
    timerRef.current = setInterval(() => {
      // Check session expiration (7 days)
      if (owner._ts && Date.now() - owner._ts > 7 * 86400000) {
        addToast('Session expired. Please log in again.', 'error');
        logout();
        return;
      }
      if (navigator.onLine) loadData(owner, true);
    }, refreshInterval);
    return () => clearInterval(timerRef.current);
  }, [owner, loadData, autoRefresh, refreshInterval]);

  // Fast snapshot poll (every 10s) — refreshes latest_snapshot for cameras with active violations
  // so departure banners on cards update without waiting for the full 30s loadData cycle.
  // `violations` is read through a ref, NOT the dependency array: it's a new array
  // on every load, so depending on it tore the interval down and re-ran an
  // immediate all-camera poll on every refresh/realtime event — a request
  // amplifier stacked on top of the 30s loadData cycle. The ref keeps one
  // stable 10s cadence while activeCamIds() always sees current violations.
  const violationsRef = React.useRef(violations);
  violationsRef.current = violations;
  useEffect(() => {
    if (!supabase || !owner || isTruck(owner)) return;
    const activeCamIds = () => {
      const pending = violationsRef.current.filter(v => ['pending', 'alerted', 'acknowledged'].includes(v.status));
      return [...new Set(pending.map(v => v.camera_id).filter(Boolean))];
    };
    const pollSnapshots = async () => {
      const camIds = activeCamIds();
      if (camIds.length === 0) return;
      try {
        const results = await Promise.all(camIds.map(cid =>
          supabase.from('snapshots')
            .select('camera_id, storage_url, url, raw_detections, captured_at, vehicles_detected')
            .eq('camera_id', cid)
            .order('captured_at', { ascending: false })
            .limit(1)
            .then(r => r.data?.[0] || null)
        ));
        setLotStates(prev => {
          const next = { ...prev };
          let changed = false;
          for (const [lotId, state] of Object.entries(next)) {
            if (!state?.cameras) continue;
            const updatedCams = state.cameras.map(cam => {
              const snap = results.find(r => r && r.camera_id === cam.camera_id);
              if (!snap) return cam;
              const base = snap.storage_url || snap.url;
              const newCaptured = snap.captured_at;
              // Only update if we have a newer snapshot
              if (cam.latest_snapshot?.captured_at && newCaptured && new Date(newCaptured) <= new Date(cam.latest_snapshot.captured_at)) return cam;
              changed = true;
              return {
                ...cam,
                latest_snapshot: {
                  url: base ? base + (base.includes('?') ? '&' : '?') + '_t=' + Date.now() : null,
                  captured_at: newCaptured,
                  vehicles_detected: snap.vehicles_detected || 0,
                  people_detected: 0,
                  plates_read: 0,
                  plate_readings: [],
                  detections: snap.raw_detections?.detections?.map((d, i) => ({
                    id: `det_${i}`,
                    type: d.class === 'person' ? 'person' : 'vehicle',
                    bbox: d.bbox ? { x: d.bbox[0] * 100, y: d.bbox[1] * 100, w: (d.bbox[2] - d.bbox[0]) * 100, h: (d.bbox[3] - d.bbox[1]) * 100 } : null,
                    confidence: d.conf,
                    label: d.class,
                  })) || [],
                },
              };
            });
            if (changed) next[lotId] = { ...state, cameras: updatedCams };
          }
          return changed ? next : prev;
        });
      } catch (e) { console.warn('Fast snapshot poll error:', e); }
    };
    pollSnapshots(); // run immediately on mount, don't wait 10s
    const iv = setInterval(pollSnapshots, 10000);
    return () => clearInterval(iv);
  }, [owner]);

  // Subscribe to realtime violation changes
  useEffect(() => {
    if (!owner || lots.length === 0) return;
    const lotIds = lots.map(l => l.id);
    // Debounce burst events (e.g. zone-guardian bulk updates) — collapse any
    // payloads that arrive within 800ms into a single loadData call. Previously
    // every event fired a full lots + properties(id) refetch, which showed up
    // as a 15+ query storm during zone re-evaluation.
    let refreshTimer = null;
    const channel = db.subscribeViolations(lotIds, (payload) => {
      if (payload.eventType === 'INSERT' && payload.new?.status === 'alerted') {
        NotifyManager.notifyNewViolation(payload.new);
      }
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { loadData(owner, true); }, 800);
    }, (errStatus) => {
      addToast('Live updates disconnected. Data refreshes every 30s.', 'error');
    });
    realtimeRef.current = channel;
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (channel) supabase?.removeChannel(channel);
    };
  }, [owner, lots.length, loadData, addToast]);

  // Subscribe to ALPR violation changes
  const alprRealtimeRef = useRef(null);
  useEffect(() => {
    if (!owner || isTruck(owner)) return;
    let active = true;
    let refreshTimer = null;
    db.getProperties(owner.id, owner._role).then(props => {
      if (!active || !props || props.length === 0) return;
      const propIds = props.map(p => p.id);
      if (alprRealtimeRef.current) supabase?.removeChannel(alprRealtimeRef.current);
      const ch = db.subscribeALPRViolations(propIds, () => {
        if (!active) return;
        // Debounce bursts — collapse rapid plate-event / violation updates into
        // one refetch so we don't hammer /alpr_violations + /properties(id).
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => {
          if (!active) return;
          db.getAllALPRViolations(owner.id, null, owner._role).then(v => { if (active) setAlprViolations(v); }).catch(() => {});
        }, 800);
      });
      alprRealtimeRef.current = ch;
    }).catch(() => {});
    return () => {
      active = false;
      if (refreshTimer) clearTimeout(refreshTimer);
      if (alprRealtimeRef.current) supabase?.removeChannel(alprRealtimeRef.current);
    };
  }, [owner]);

  // Same theme root the rest of the app renders under (see the `.app` div
  // below) — without it, `.theme-light .login-page` etc. never match and
  // the login page ignores the operator's theme choice.
  if (!owner) {
    // `publicRoute` is the no-session switch for the two paths `vercel.json`
    // rewrites into this bundle. Both render the sign-in form today:
    //   'join'           → SignupPage (spec §3.1–§3.4): `/join/<slug>` or a
    //                      bare `/join` that asks who tows the property
    //                      first.
    //   'request-action' → Task 29 swaps in the /r/<token> page; the spec's
    //                      own fallback copy for a token this page cannot use
    //                      is "Sign in to manage the hold", which is exactly
    //                      what the form offers.
    const PublicPage = publicRoute ? PUBLIC_ROUTE_PAGES[publicRoute] : null;
    return (
      <div className={`app ${theme === 'dark' ? '' : 'theme-light'}`}>
        {PublicPage
          ? <PublicPage route={publicRoute} slug={publicSlug} token={requestActionToken} onDone={handleJoinDone} onLogin={login}
              theme={theme} onToggleTheme={toggleTheme} />
          : <LoginPage onLogin={login} />}
      </div>
    );
  }

  // A signed-in manager opening someone else's `/join/<slug>` link gets the
  // add-property form, not a second sign-up (spec §3.2) — the property
  // section only, header "Add a property to your account", button
  // **Add property**.
  // `request-action` (spec §5.8) renders the same way signed in as signed
  // out — the token is its own authority.
  const SignedInPublicPage = (publicRoute === 'join' || publicRoute === 'request-action')
    ? PUBLIC_ROUTE_PAGES_SIGNED_IN[publicRoute]
    : null;
  if (SignedInPublicPage) {
    return (
      <div className={`app ${theme === 'dark' ? '' : 'theme-light'}`}>
        <SignedInPublicPage route={publicRoute} slug={publicSlug} token={requestActionToken} mode="add-property" user={owner}
          theme={theme} onToggleTheme={toggleTheme} />
      </div>
    );
  }

  // The "ask to join" outcome (spec §3.7 (b)): a signed-in owner with no
  // active membership anywhere and >= 1 pending one has nothing to do on
  // Lots/Earnings/etc. — PendingMembershipPage (sign out, resend, add a
  // different property) is the whole app for this account until someone
  // approves or declines. Rendered as its own full-screen gate, the same
  // shape as the `!owner` branch above, rather than threading a one-tab nav
  // through every tab/validTabs computation below — "nav = Account only"
  // the brief asks for is this: there is no other destination that does
  // anything until the membership resolves, and the page carries its own
  // Sign out. Never for a partner session or View-as-Partner — `properties`
  // here is always the signed-in owner's own list (never a partner's).
  const isPendingMembership = isOwner && pendingMembershipState({ properties });
  if (isPendingMembership) {
    return (
      <div className={`app ${theme === 'dark' ? '' : 'theme-light'}`}>
        <PendingMembershipPage
          me={{ properties }}
          user={owner}
          onLogout={logout}
          onAddProperty={() => { window.location.assign('/join'); }}
        />
      </div>
    );
  }

  const pending = effectiveViolations.filter(v => ['pending', 'alerted', 'acknowledged'].includes(v.status)).length;
  const alprPending = alprViolations.filter(v => v.status === 'pending').length;

  // Handle "View as Partner" — entry point from Overview cards or header switcher
  function handleViewAs(partner) {
    setViewAs(partner);
    setPartnerSwitcherOpen(false);
    setTab('lots');
    haptic('medium');
  }
  function exitViewAs() {
    setViewAs(null);
    setPartnerSwitcherOpen(false);
    // A platform admin goes back to the Properties table they left from.
    setTab(signedInAdmin ? 'lots' : 'overview');
    haptic('light');
  }

  // Owner-side partners list — `partners` is already scoped to this owner
  // by getPartnersForOwner (covers both lots.partner_id and
  // properties.tow_company_id assignments). Just gate on role. A leasing
  // office never gets the switcher: acting as its tow company is not an
  // office task (spec 2026-11-16 keeps an office preview out of scope).
  const ownPartners = isOwner && !officeMode ? partners : [];

  // Role-based navigation:
  // Owner:    Overview + Jobs + Lots + Earnings + Invoices + Account
  // Operator (or viewing-as): Jobs + Lots + Activity + Earnings + Account
  const NavIconInvoices = () => React.createElement('svg', {width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'}, React.createElement('path', {d:'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z'}), React.createElement('polyline', {points:'14 2 14 8 20 8'}), React.createElement('line', {x1:'8',y1:'13',x2:'16',y2:'13'}), React.createElement('line', {x1:'8',y1:'17',x2:'12',y2:'17'}));
  const NavIconAnalytics = () => React.createElement('svg', {width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'}, React.createElement('line', {x1:'18',y1:'20',x2:'18',y2:'10'}), React.createElement('line', {x1:'12',y1:'20',x2:'12',y2:'4'}), React.createElement('line', {x1:'6',y1:'20',x2:'6',y2:'14'}));
  const NavIconTow = () => React.createElement('svg', {width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'}, React.createElement('path', {d:'M10 17h4V5H2v12h3'}), React.createElement('path', {d:'M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5'}), React.createElement('circle', {cx:'7.5',cy:'17.5',r:'2.5'}), React.createElement('circle', {cx:'17.5',cy:'17.5',r:'2.5'}));
  const NavIconAdmin = () => React.createElement('svg', {width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'}, React.createElement('path', {d:'M12 2l7 4v6c0 4.4-3 7.5-7 9-4-1.5-7-4.6-7-9V6z'}));
  const NavIconLookup = () => React.createElement('svg', {width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'}, React.createElement('circle', {cx:'11',cy:'11',r:'7'}), React.createElement('line', {x1:'21',y1:'21',x2:'16.65',y2:'16.65'}));
  const NavIconEnforce = () => React.createElement('svg', {width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'}, React.createElement('circle', {cx:'12',cy:'12',r:'8'}), React.createElement('circle', {cx:'12',cy:'12',r:'3'}), React.createElement('path', {d:'M12 4v5M12 15v5M4 12h5M15 12h5'}));
  const NavIconProblems = () => React.createElement('svg', {width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'}, React.createElement('path', {d:'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'}), React.createElement('line', {x1:'12',y1:'7',x2:'12',y2:'11'}), React.createElement('line', {x1:'12',y1:'14',x2:'12.01',y2:'14'}));
  const navIcons = { enforcement: NavIconEnforce, overview: NavIconOverview, jobs: NavIconJobs, lots: NavIconLots, earnings: NavIconEarnings, money: NavIconEarnings, invoices: NavIconInvoices, activity: NavIconActivity, account: NavIconAccount, analytics: NavIconAnalytics, towactivity: NavIconTow, admin: NavIconAdmin, lookup: NavIconLookup, requests: NavIconRequests, problems: NavIconProblems };
  // Tab roles (kept intentionally narrow so each surface has one meaning):
  //   Jobs     → every violation needing action (enforcement + ALPR unified)
  //   Lots     → register + manage properties (plates, passes, cameras, plate detections)
  //   Analytics/Activity → summaries
  //   Earnings → $$
  // Badges hang off the base nav computed above: Requests for partners
  // (spec §5.4).
  const navTabsWithBadges = navTabs.map(t => ({
    ...t,
    badge: t.id === 'requests' ? requestsBadge : t.id === 'problems' ? problemsBadge : 0,
  }));

  const lastRefreshLabel = lastRefresh ? (
    Math.floor((Date.now() - lastRefresh) / 1000) < 10 ? 'just now' :
    Math.floor((Date.now() - lastRefresh) / 1000) < 60 ? `${Math.floor((Date.now() - lastRefresh) / 1000)}s ago` :
    `${Math.floor((Date.now() - lastRefresh) / 60000)}m ago`
  ) : null;

  return (
    <div className={`app ${theme === 'dark' ? '' : 'theme-light'}`}>
      {/* Offline / reconnected banners */}
      {!online && <div className="offline-banner" role="alert">You're offline — data may be stale</div>}
      {reconnected && online && <div className="reconnected-banner" role="status">Back online — refreshing data</div>}

      <header className="header" role="banner">
        <div className="header-left">
          <div className="header-shield" aria-hidden="true">LL</div>
          <div className="header-wordmark">Lot<span>Logic</span></div>
        </div>
        <div className="header-right">
          {/* The office gets "Dark mode" as a labelled row on Account instead
              of an unlabelled switch in the header. */}
          {!officeMode && (
          <button
            className={`theme-toggle-btn ${theme === 'light' ? 'light' : ''}`}
            onClick={() => { toggleTheme(); haptic('light'); }}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          />
          )}
          {lastRefresh && (
            <div className={`conn-indicator ${online ? 'online' : 'offline'}`} title={lastRefreshLabel ? `Updated ${lastRefreshLabel}` : ''}>
              <span className={`conn-dot ${online ? 'on' : 'off'}`} />
              <span>{online ? (supabase ? 'Live' : 'Online') : 'Offline'}</span>
            </div>
          )}
          {isOwner && ownPartners.length > 0 && (
            <div className="header-switch" style={{position:'relative'}}>
              <button
                type="button"
                className="pq-btn pq-btn--small header-switch-btn"
                onClick={() => setPartnerSwitcherOpen(o => !o)}
                aria-haspopup="menu"
                aria-expanded={partnerSwitcherOpen}
                title="Open one of your partners' portals"
              >
                View as Partner
                <span aria-hidden="true" className="header-switch-caret">▾</span>
              </button>
              {partnerSwitcherOpen && (
                <>
                  <div
                    onClick={() => setPartnerSwitcherOpen(false)}
                    style={{position:'fixed', inset:0, zIndex:90}}
                    aria-hidden="true"
                  />
                  <div
                    role="menu"
                    style={{
                      position:'absolute', top:'calc(100% + 6px)', right:0, zIndex:91,
                      background:'var(--bg-card)', border:'1px solid var(--border)',
                      borderRadius:10, minWidth:240, maxWidth:320,
                      boxShadow:'0 10px 30px rgba(0,0,0,.35)', padding:6,
                    }}
                  >
                    <div style={{
                      fontSize:10, fontWeight:700, color:'var(--text-faint)',
                      textTransform:'uppercase', letterSpacing:'.05em',
                      padding:'8px 10px 4px',
                    }}>
                      Open partner portal
                    </div>
                    {ownPartners.map(p => (
                      <button
                        key={p.id}
                        role="menuitem"
                        onClick={() => handleViewAs(p)}
                        style={{
                          display:'block', width:'100%', textAlign:'left',
                          background:'transparent', color:'var(--text-primary)',
                          border:'none', borderRadius:6, padding:'8px 10px',
                          fontSize:13, fontWeight:600, cursor:'pointer',
                        }}
                        onMouseEnter={(e) => e.currentTarget.style.background = 'rgba(255,255,255,.06)'}
                        onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                      >
                        <div>{p.company_name || p.contact_name}</div>
                        {p.email && <div style={{fontSize:11, color:'var(--text-faint)', marginTop:2}}>{p.email}</div>}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
          {/* A one-property office: the property card right below names it. */}
          {!officeSingle && <div className="header-name" title={headerName(owner)}>{headerName(owner)}</div>}
        </div>
      </header>

      {/* Confirm-your-email banner/wall (spec §3.5) — mounted above the page
          content, not inside it, so it stays put across tab switches and
          never scrolls away with the page it's gating. 'unverified' is the
          banner; 'walled' (day 7) is the wall — same three actions, heavier
          copy, no implicit dismiss either way. */}
      {emailVerifyState !== 'verified' && (
        <VerifyBanner
          variant={emailVerifyState === 'walled' ? 'wall' : 'banner'}
          email={owner.email}
          onEnterCode={() => openVerifySheet({ mode: 'code', fromWall: emailVerifyState === 'walled' })}
          onChangeEmail={() => openVerifySheet({ mode: 'changeEmail', fromWall: emailVerifyState === 'walled' })}
          onResend={handleBannerResend}
          resendDisabled={bannerResendDisabled}
        />
      )}

      <main id="main-content" className={`page-content${officeMode ? ' page-content--office' : ''}`} role="main">
        {/* "Viewing as Partner" banner */}
        {viewAs && (
          <div style={{
            background:'linear-gradient(90deg, rgba(167,139,250,.15), rgba(59,130,246,.1))',
            border:'1px solid rgba(167,139,250,.3)', borderRadius:10, margin:'0 0 12px',
            padding:'10px 14px', display:'flex', alignItems:'center', justifyContent:'space-between',
          }}>
            <div>
              <div style={{fontSize:12, fontWeight:700, color:'#a78bfa', textTransform:'uppercase', letterSpacing:'.05em'}}>Viewing as Partner</div>
              <div style={{fontSize:14, fontWeight:800, color:'var(--text-primary)', marginTop:2}}>{viewAs.company_name || viewAs.contact_name}</div>
            </div>
            <button onClick={exitViewAs} style={{
              background:'rgba(255,255,255,.1)', color:'var(--text-primary)', border:'1px solid var(--border)',
              borderRadius:8, padding:'6px 14px', fontSize:12, fontWeight:700, cursor:'pointer',
            }}>
              Exit
            </button>
          </div>
        )}

        {/* Pull to refresh indicator */}
        {(showPTR || refreshing) && (
          <div className="ptr-spinner" role="status" aria-label="Refreshing">
            <span className="spin" />{refreshing ? 'Refreshing…' : 'Release to refresh'}
          </div>
        )}
        {/* Last updated. The office's Passes screen carries its own
            "As of … · Refresh" line, so it does not get a second one. The
            admin's Properties and Money refresh on their own clock, which
            this line does not report. */}
        {lastRefresh && !loading && !officeMode && !(adminTable && (tab === 'lots' || tab === 'money')) && (
          <div className="last-updated" aria-live="polite">Updated {lastRefreshLabel}</div>
        )}

        <div key={tab + (viewAs?.id || '') + (navNonce ? `:${navNonce}` : '')} className="page-slide">
          <React.Suspense fallback={<SkeletonCards />}>
          {tab === 'overview' && isOwner && !viewAs && <OverviewPage violations={violations} lots={lots} partners={partners} lotStates={lotStates} onViewAs={handleViewAs} />}
          {tab === 'jobs' && !truck && <JobsPage lots={effectiveLots} violations={effectiveViolations} alprViolations={alprViolations} loading={loading} lotStates={effectiveLotStates} onAction={() => loadData(owner, true)} isOwner={isOwner} deepLinkViolationId={deepLinkViolationId} user={effectiveUser} onNavigate={setTab} />}
          {tab === 'lots' && adminTable && <AdminPropertiesPage
            user={effectiveUser}
            properties={properties}
            partners={partners}
            onViewAs={handleViewAs}
            onNavigate={setTab}
            appTabs={navTabs.map(t => t.id)}
            initialOpenId={deepLink.property || null}
            initialSection={deepLink.section}
            request={deepLink.request}
            upload={deepLink.upload}
            firstrun={deepLink.firstrun}
            verify={deepLink.verify}
            onNeedVerify={onNeedVerify}
          />}
          {tab === 'money' && adminTable && <MoneyPage
            earnings={{ violations: effectiveViolations, lots: effectiveLots, isOwner, user: effectiveUser }}
            invoices={{ lots, partners, user: owner, isOwner, isPlatformAdmin }}
            onNavigate={setTab}
          />}
          {tab === 'lots' && !truck && !adminTable && <ALPRPropertiesPage
            user={effectiveUser}
            impersonating={!!viewAs}
            appTabs={navTabs.map(t => t.id)}
            // The app's own Requests badge: a property page's phone bar hides
            // the app's bar, so it carries the same count on its Requests.
            requestsBadge={requestsBadge}
            problemsBadge={problemsBadge}
            onBadgeChange={bumpRequestsBadge}
            onNavigate={(id) => { clearDeepLink(); setTab(id); }}
            initialSelectedId={deepLink.property || ((isOwner && !isPlatformAdmin && (properties || []).length === 1 && !isClassicOffice(properties[0])) ? properties[0].id : undefined)}
            initialSection={deepLink.section}
            request={deepLink.request}
            upload={deepLink.upload}
            firstrun={deepLink.firstrun}
            verify={deepLink.verify}
            onNeedVerify={onNeedVerify}
            office={officeMode}
            singleProperty={officeSingle}
          />}
          {tab === 'towactivity' && isOwner && <TowActivityPage user={effectiveUser} />}
          {tab === 'earnings' && isOwner && showMoney && <EarningsPage violations={effectiveViolations} lots={effectiveLots} isOwner={isOwner} user={effectiveUser} onNavigate={setTab} />}
          {tab === 'analytics' && isOwner && <AnalyticsPage lots={lots} violations={violations} partners={partners} isOwner={isOwner} onNavigate={setTab} showOverview={!adminTable} />}
          {tab === 'invoices' && isOwner && showMoney && <InvoicesPage lots={lots} partners={partners} user={owner} isOwner={isOwner} isPlatformAdmin={isPlatformAdmin} />}
          {tab === 'admin' && isPlatformAdmin && <AdminConsolePage user={owner} />}
          {tab === 'enforcement' && enforcementAllowed && <EnforcementPage agent={agentMode} bootsOnly={bootman} onLogout={logout} />}
          {tab === 'requests' && isOperator && <PartnerRequestsPage
            pendingJoins={pendingJoins}
            propertyNames={propertyNames}
            onBadgeChange={bumpRequestsBadge}
            noPropertyNote={noPropertyNote}
          />}
          {tab === 'problems' && problemsAllowed && <ServiceRequestsPage onCountChange={setProblemsBadge} />}
          {tab === 'boottows' && isOperator && !truck && <BootTowsPage />}
          {tab === 'towcameras' && (towOnly || bootman) && <TowCamerasPage agent={bootman} />}
          {tab === 'lookup' && isOperator && <PlateLookupPage user={effectiveUser} plate={deepLink.plate} property={deepLink.property} noPropertyNote={noPropertyNote} />}
          {tab === 'activity' && isOperator && !truck && <OperatorActivityPage violations={effectiveViolations} lots={effectiveLots} />}
          {tab === 'account' && <AccountPage user={effectiveUser} isImpersonating={!!viewAs} onLogout={logout} autoRefresh={autoRefresh} setAutoRefresh={setAutoRefresh} refreshInterval={refreshInterval} setRefreshInterval={setRefreshInterval} showFees={showMoney} isPlatformAdmin={isPlatformAdmin} properties={isOwner ? properties : []} onPropertyAdded={refreshProperties} office={officeMode} theme={theme} onToggleTheme={toggleTheme} />}
          </React.Suspense>
        </div>
      </main>

      <nav className="bottom-nav" role="navigation" aria-label="Main navigation">
        {/* Each button carries role="tab"; axe's aria-required-parent rule needs
            that role contained by role="tablist". The outer <nav> keeps its
            navigation landmark, so the tablist role goes on this wrapper —
            display:contents keeps it out of the flex layout .bottom-nav relies
            on for its direct children. */}
        <div role="tablist" aria-label="Main navigation" style={{display: 'contents'}}>
          {navTabsWithBadges.map(t => {
            const Icon = navIcons[t.id];
            return (
              <button key={t.id}
                className={`nav-item ${tab === t.id ? 'active' : ''}`}
                // Tapping a tab by hand retires the deep link: coming back to
                // Lots should show the list, not re-open the property the
                // email named half an hour ago.
                onClick={() => { clearDeepLink(); setTab(t.id); haptic('light'); }}
                aria-label={`${t.label}${t.badge > 0 ? `, ${t.badge} pending` : ''}`}
                aria-current={tab === t.id ? 'page' : undefined}
                role="tab"
                aria-selected={tab === t.id}
              >
                {t.badge > 0 && <span className="nav-badge" aria-hidden="true">{t.badge}</span>}
                {Icon && <Icon />}
                <span className="nav-label">{t.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <VerifyEmailSheet
        open={verifySheetOpen}
        email={owner.email}
        sentAt={owner.email_verify_sent_at}
        mode={verifySheetMode}
        fromWall={verifyFromWall}
        onClose={closeVerifySheet}
        onSuccess={handleVerifySuccess}
        onEmailChanged={handleEmailChanged}
        onSignOut={logout}
      />
    </div>
  );
}
