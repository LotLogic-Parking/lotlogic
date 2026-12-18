import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import QRCode from 'qrcode';
import { makeDebounced } from '../lib/time.js';
import { fmtDateTime } from '../lib/format.js';
import { bundleVehicleEvents, filterEvidencePackages } from '../lib/bundle.js';
import { supabase } from '../lib/supabase.js';
import { API, apiFetch } from '../lib/api.js';
import { db } from '../lib/db.js';
import { ConfirmDialog } from '../ui/Dialog.jsx';
import { DEFAULT_TRUCK_PLAZA_POLICY } from '../shared/policy.js';
import { registrationLinks } from '../shared/aptEntry.js';
import { buildSettingsPatch, mergeSavedProperty, settingsSaveErrorMessage, NO_CHANGES_TOAST, PROPERTY_TYPE_READONLY_NOTE } from '../lib/propertySettings.js';
import { useIntervalFetch, useNowTick, usePropertyCameras } from '../hooks.js';
import { canSeeEnforcement } from '../lib/enforcement.js';
import { DoNotTowList } from './property/DoNotTowList.jsx';
import { ErrorBoundary } from '../ui/ErrorBoundary.jsx';
import { useToast } from '../ui/Toast.jsx';
import { FirstRunCard } from './property/FirstRunCard.jsx';
import { useUid } from '../ui/focusTrap.js';
import { SkeletonCards } from '../ui/Skeletons.jsx';
import { CrossCameraSightings } from '../ui/CrossCameraSightings.jsx';
import { ApartmentPermits } from './ApartmentPermits.jsx';
import { lazyPage } from '../lib/lazyPage.js';
// Eager, not lazy (spec §5.2: "Files, eager in the PD chunk"). Requests is the
// default section for an apartment, so a lazy chunk would put a spinner in
// front of the one surface a portal-only manager opened the app for.
import { RequestsSection } from './property/RequestsSection.jsx';
import { lockedChips } from '../lib/upsell.js';
import { UpsellPanel } from './property/UpsellPanel.jsx';
import { LotStatusTab } from './lot/LotStatusTab.jsx';
import { SOLO_SECTION_IDS, passTarget, withActivityChips, withLotStatusChip, rowTarget } from '../lib/lotStatus.js';
import { isClassicOffice } from '../lib/features.js';
import { plateText, writeQueueQuery } from '../lib/permitsQueue.js';
import { displayPartnerName, towPartnerName } from '../lib/towPartner.js';
import OfficeToday from './office/OfficeToday.jsx';
import { OfficeOnProperty } from './office/day/OfficeOnProperty.jsx';
import { useOfficeDay } from './office/day/useOfficeDay.js';
import { useSun } from './office/day/OfficeTodayDay.jsx';
import { hereTotal } from '../lib/dayTimeline.js';
import { RegisterPassModal } from '../ui/RegisterPassModal.jsx';
import {
  LOTLOGIC_PLACES, LOTLOGIC_TABS, PLACE_TITLES, TAB_IDS, allowedView, buildAttention, buildHistory, headerLine, historyViewsFor, moreItemsFor, nowViewsFor,
  pageModeFor, pagePolls, requestsBadgeKey, reviewLabel, reviewPlates, stuckPlates, viewForSection,
} from '../lib/propertyPage.js';
import {
  AttentionList, HistoryList, MoreMenu, NowCards, PlaceHead, PropertyBottomNav, PropertyHeader, PropertyTabs, SubSwitch,
  useEnforcementStatus, useSimpleFeeds,
} from './property/SimpleProperty.jsx';

// Heavy — lazy-loaded so opening a property doesn't pull in the full
// parking-log bundle before the operator ever scrolls to it.
const TruckParkingLog = lazyPage(() => import('./TruckParkingLog.jsx'));
// The manager's activity tabs (build plan F3–F5): loaded only when their chip
// is chosen, like every other heavy section.
const LiveTab = lazyPage(() => import('./lot/LiveTab.jsx'));
const TrafficTab = lazyPage(() => import('./lot/TrafficTab.jsx'));
const PassesTab = lazyPage(() => import('./lot/PassesTab.jsx'));
// LotLogic's screen, More › Request enforcement: the Enforcement tab's sending
// side, handed this one property (it picks it, with no property picker).
const BootRequestsSection = lazyPage(() => import('./enforcement/BootRequestsSection.jsx'));
// LotLogic's screen only, for its camera admins: the property's PTZ live view (More → Live cameras).
const LiveCameras = lazyPage(() => import('./LiveCameras.jsx'));
// The property's dumpster-camera motion recordings, under its live cameras (CameraMotion.jsx).
const CameraMotion = lazyPage(() => import('./CameraMotion.jsx').then(m => ({ default: m.CameraMotion })));

// Swipeable fullscreen carousel for the matched-vehicle snapshots on
// No Registration Evidence Package cards. On phones the inline 2-up grid
// is fine for triage, but verifying a plate read needs the full frame.
// Props:
//   snaps: [{ url, taken_at, confidence }, …]  in display order
//   startIndex: which thumbnail was tapped
//   plate: header text
//   onClose: () => void
// Draft the Settings form opens with; the diff on save is against this, so an
// untouched form is a no-op even when the property has no stored policy yet.
function settingsBaseline(property) {
  const cap = Number(property?.max_vehicles_per_unit);
  return {
    property_type: property?.property_type || 'apartment',
    policy_text: property?.policy_text || DEFAULT_TRUCK_PLAZA_POLICY,
    policy_phone: property?.policy_phone || '',
    // The parking rules (apartments). Same defaults the Passes queue reads
    // the property with: short-term passes reviewed by the office, the lease
    // required, the registration card and proof of insurance not, and no cap per unit.
    guest_auto_approve: property?.guest_auto_approve === true,
    require_lease: property?.require_lease !== false,
    require_vehicle_registration: property?.require_vehicle_registration === true,
    require_insurance: property?.require_insurance === true,
    max_vehicles_per_unit: Number.isInteger(cap) && cap >= 1 && cap <= 10 ? cap : null,
  };
}

function SnapsLightbox({ snaps, startIndex, plate, onClose }) {
  const [index, setIndex] = useState(startIndex || 0);
  const touchRef = useRef({ x: 0, y: 0, t: 0 });
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') setIndex(i => Math.max(0, i - 1));
      else if (e.key === 'ArrowRight') setIndex(i => Math.min(snaps.length - 1, i + 1));
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [snaps.length, onClose]);
  function onTouchStart(e) {
    const t = e.touches[0];
    touchRef.current = { x: t.clientX, y: t.clientY, t: Date.now() };
  }
  function onTouchEnd(e) {
    const t = e.changedTouches[0];
    const dx = t.clientX - touchRef.current.x;
    const dy = t.clientY - touchRef.current.y;
    const dt = Date.now() - touchRef.current.t;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) && dt < 600) {
      if (dx < 0) setIndex(i => Math.min(snaps.length - 1, i + 1));
      else setIndex(i => Math.max(0, i - 1));
    }
  }
  const snap = snaps[index];
  const taken = snap?.taken_at ? new Date(snap.taken_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '';
  const conf = snap?.confidence != null ? Math.round(snap.confidence * (snap.confidence <= 1 ? 100 : 1)) + '%' : null;
  return (
    <div
      onClick={onClose}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      role="dialog"
      aria-modal="true"
      aria-label="Vehicle snapshots"
      style={{position:'fixed',inset:0,background:'rgba(0,0,0,.92)',zIndex:1200,display:'flex',flexDirection:'column',padding:'env(safe-area-inset-top, 12px) 12px env(safe-area-inset-bottom, 12px)',gap:8}}
    >
      {/* Header */}
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',color:'#fff',padding:'4px 4px',gap:8}}>
        <div style={{display:'flex',flexDirection:'column',minWidth:0}}>
          <div style={{fontFamily:"'Courier New',monospace",fontWeight:800,fontSize:18,letterSpacing:'.04em'}}>{plate || 'Snapshot'}</div>
          <div style={{fontSize:11,color:'#cbd5e1'}}>{index + 1} of {snaps.length}{taken ? ` · ${taken}` : ''}{conf ? ` · ${conf} conf` : ''}</div>
        </div>
        <button
          onClick={(e) => { e.stopPropagation(); onClose(); }}
          aria-label="Close"
          style={{background:'rgba(255,255,255,.12)',color:'#fff',border:'1px solid rgba(255,255,255,.2)',borderRadius:999,width:36,height:36,fontSize:18,fontWeight:700,cursor:'pointer',lineHeight:1,display:'flex',alignItems:'center',justifyContent:'center'}}
        >×</button>
      </div>
      {/* Image */}
      <div
        onClick={(e) => e.stopPropagation()}
        style={{flex:1,display:'flex',alignItems:'center',justifyContent:'center',minHeight:0,position:'relative'}}
      >
        {snap?.url && (
          <img
            key={snap.url}
            src={snap.url}
            alt={`${plate || 'vehicle'} snapshot ${index + 1}`}
            style={{maxWidth:'100%',maxHeight:'100%',objectFit:'contain',borderRadius:6,background:'#000',animation:'snap-fade-in 200ms ease-out'}}
          />
        )}
        {snaps.length > 1 && (
          <>
            <button
              onClick={(e) => { e.stopPropagation(); setIndex(i => Math.max(0, i - 1)); }}
              disabled={index === 0}
              aria-label="Previous"
              style={{position:'absolute',left:8,top:'50%',transform:'translateY(-50%)',width:44,height:44,borderRadius:'50%',background:'rgba(0,0,0,.5)',color:'#fff',border:'1px solid rgba(255,255,255,.2)',fontSize:22,fontWeight:700,cursor:index===0?'default':'pointer',opacity:index===0?.3:1,display:'flex',alignItems:'center',justifyContent:'center'}}
            >‹</button>
            <button
              onClick={(e) => { e.stopPropagation(); setIndex(i => Math.min(snaps.length - 1, i + 1)); }}
              disabled={index === snaps.length - 1}
              aria-label="Next"
              style={{position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',width:44,height:44,borderRadius:'50%',background:'rgba(0,0,0,.5)',color:'#fff',border:'1px solid rgba(255,255,255,.2)',fontSize:22,fontWeight:700,cursor:index===snaps.length-1?'default':'pointer',opacity:index===snaps.length-1?.3:1,display:'flex',alignItems:'center',justifyContent:'center'}}
            >›</button>
          </>
        )}
      </div>
      {/* Dot indicators */}
      {snaps.length > 1 && (
        <div onClick={(e) => e.stopPropagation()} style={{display:'flex',justifyContent:'center',gap:6,padding:'4px 0'}}>
          {snaps.map((_, i) => (
            <button key={i} onClick={(e) => { e.stopPropagation(); setIndex(i); }} aria-label={`Snapshot ${i+1}`}
              style={{width:8,height:8,borderRadius:'50%',border:'none',background:i===index?'#fff':'rgba(255,255,255,.4)',cursor:'pointer',padding:0,transition:'background 160ms'}} />
          ))}
        </div>
      )}
    </div>
  );
}


// Shown under every plate / visitor-pass row: a compact strip of the most
// recent plate_events linked to that registration. Each thumbnail surfaces
// the match_status and rolling OCR confidence so an operator can glance
// at a pass and see whether anything looks wrong before it ever becomes a
// tow candidate.
// `noCameras` (the simplified page, decision 2026-11-30): the hover text says
// when, never which camera, and the empty line does not say ALPR.
function SightingStrip({ sightings, cameras, nowTick, noCameras = false }) {
  if (!sightings || sightings.length === 0) {
    return (
      <div style={{fontSize:11,color:'var(--text-faint)',fontStyle:'italic'}}>{noCameras ? 'Not seen on the property yet.' : 'No ALPR sightings yet.'}</div>
    );
  }
  const cameraById = Object.fromEntries((cameras || []).map(c => [c.id, c]));
  const sorted = [...sightings].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const lastSeenMs = nowTick - new Date(sorted[0].created_at).getTime();
  const lastSeenStr = lastSeenMs < 60000 ? 'just now'
    : lastSeenMs < 3600000 ? Math.floor(lastSeenMs / 60000) + 'm ago'
    : lastSeenMs < 86400000 ? Math.floor(lastSeenMs / 3600000) + 'h ago'
    : Math.floor(lastSeenMs / 86400000) + 'd ago';
  const lowConfCount = sorted.filter(s => s.match_status === 'low_confidence').length;
  return (
    <div style={{borderTop:'1px dashed var(--border-subtle)',paddingTop:8}}>
      <div style={{display:'flex',alignItems:'center',gap:10,fontSize:11,color:'var(--text-muted)',marginBottom:6}}>
        <span style={{fontWeight:700,color:'var(--text-secondary)',letterSpacing:'.04em',textTransform:'uppercase'}}>{sorted.length} sighting{sorted.length === 1 ? '' : 's'}</span>
        <span>· last seen {lastSeenStr}</span>
        {lowConfCount > 0 && (
          <span style={{fontSize:10,fontWeight:700,padding:'2px 6px',borderRadius:4,background:'var(--accent-tint)',color:'var(--accent-text)',border:'1px solid var(--accent-line)'}}>{lowConfCount} LOW CONFIDENCE</span>
        )}
      </div>
      <div style={{display:'flex',gap:6,overflowX:'auto',WebkitOverflowScrolling:'touch',paddingBottom:2}}>
        {sorted.slice(0, 10).map(ev => {
          const cam = cameraById[ev.camera_id];
          const conf = typeof ev.confidence === 'number' ? Math.round(ev.confidence * (ev.confidence <= 1 ? 100 : 1)) : null;
          const statusColor = ev.match_status === 'matched' ? '#4ade80'
            : ev.match_status === 'visitor_pass_fuzzy' ? '#4ade80'
            : ev.match_status === 'partner_truck' ? '#4ade80'
            : ev.match_status === 'low_confidence' ? 'var(--accent-text)'
            : ev.match_status === 'camera_suspended' ? '#f87171'
            : 'var(--text-faint)';
          const title = noCameras
            ? `Seen ${new Date(ev.created_at).toLocaleString()}`
            : `${cam?.name || 'camera'} · ${new Date(ev.created_at).toLocaleString()} · ${ev.match_status}${conf != null ? ` · ${conf}%` : ''}`;
          return (
            <div key={ev.id} title={title} style={{flexShrink:0,width:72,display:'flex',flexDirection:'column',gap:2}}>
              <div style={{position:'relative',width:72,height:54,borderRadius:6,overflow:'hidden',border:'1px solid var(--border-subtle)',background:'var(--bg-inset)'}}>
                {ev.image_url
                  ? <img src={ev.image_url} alt="plate sighting" loading="lazy" style={{width:'100%',height:'100%',objectFit:'cover'}} />
                  : <div style={{width:'100%',height:'100%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:10,color:'var(--text-faint)'}}>No image</div>
                }
                <div style={{position:'absolute',top:3,right:3,width:8,height:8,borderRadius:'50%',background:statusColor,boxShadow:'0 0 0 2px rgba(0,0,0,.35)'}} />
              </div>
              <div style={{fontSize:10,color:'var(--text-faint)',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>
                {new Date(ev.created_at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}{conf != null ? ` · ${conf}%` : ''}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}


// The top-of-page section chips, per property type. Single source of truth:
// the render maps over this and the section resolver below validates against
// it, so a stored or deep-linked section that this property has no chip for
// can never be selected.
//
// `features` (spec §5.6, `/auth/me.properties[].features {passes, qr,
// cameras}`) locks the Visitor passes chip — rendered with a text-free lock
// glyph — when this property has never had a pass flow switched on, and adds
// two chips that otherwise don't exist on this row at all: "QR codes" and
// "Cameras", locked the same way. `lockedChips` (UpsellPanel.jsx) is the single source for
// which of the three are locked; truck plazas never show them — every
// truck-plaza property registers passes, by definition.
//
// Lot status (task F7) is an apartment chip: first for a partner session, right
// after Visitor passes for an owner or office session. Live and Traffic
// (build plan F1) follow it; a partner gets Live only.
export function sectionChipsFor(propertyType, features, { isPartner = false, isAdmin = false, classic = false } = {}) {
  const isTruckPlaza = propertyType === 'truck_plaza';
  if (isTruckPlaza) {
    return [
      { id: 'all', label: 'All' },
      // No-registration evidence is a camera-enforcement concept — truck
      // plaza only. Apartments are registration-based and don't get it.
      { id: 'noreg', label: 'No Registration Evidence Package' },
      // ActivePassTracker chip removed entirely — the component was
      // deleted in the parking-pass consolidation. The Parking Log
      // is the single source of truth now.
      { id: 'log', label: 'Parking Log' },
      { id: 'history', label: 'History' },
    ];
  }
  const locked = lockedChips(features);
  const lockedById = new Map(locked.map(c => [c.id, c]));
  if (isPartner) {
    return withActivityChips(withLotStatusChip([
      { id: 'requests', label: 'Requests' },
      lockedById.get('log') || { id: 'log', label: 'Parking passes' },
    ], { isPartner }), { isPartner });
  }
  // The classic office page (features.js isClassicOffice — Stevenson's): the
  // chips as they were before 2026-11-11. Requests first and default.
  if (classic && !isAdmin) {
    return withActivityChips(withLotStatusChip([
      { id: 'requests', label: 'Requests' },
      { id: 'all', label: 'All' },
      lockedById.get('log') || { id: 'log', label: 'Visitor passes' },
      ...locked.filter(c => c.id !== 'log'),
    ], { isPartner }), { isPartner, classic: true });
  }
  // The office (Gabe, 2026-11-11: "reduce and simplify"; 2026-11-16: Today
  // at a glance): the page opens on Today and the header's Today | Vehicles
  // switch is the way between Today and the Passes screen, so Today is not a
  // chip (`hidden`). On Vehicles, Requests, the registration queue and any
  // locked chip sit behind one "More" button in the header (`more: true`),
  // next to Settings (QR codes, cameras, rules), which is page state rather
  // than a section. No Traffic chip: its numbers are one line under the
  // Passes columns.
  if (!isAdmin) {
    return [
      { id: 'today', label: 'Today', hidden: true },
      { id: 'passes', label: 'Passes' },
      { id: 'requests', label: 'Requests', more: true },
      { ...(lockedById.get('log') || { id: 'log', label: 'Registrations' }), more: true },
      ...locked.filter(c => c.id !== 'log').map(c => ({ ...c, more: true })),
    ];
  }
  // A platform admin keeps "All" for the owner surfaces (QR tiles, cameras,
  // review queues) and Traffic, the full visit log.
  return withActivityChips(withLotStatusChip([
    { id: 'passes', label: 'Passes' },
    { id: 'all', label: 'All' },
    { ...(lockedById.get('log') || { id: 'log', label: 'Parking passes' }), hidden: true },
    ...locked.filter(c => c.id !== 'log'),
    { id: 'requests', label: 'Requests' },
  ], { isPartner }), { isPartner });
}

// Namespaced per property type: an apartment and a truck plaza have different
// chips, and one global key meant opening an apartment after a truck plaza
// landed on a section that does not exist there.
// The text-free lock on a locked chip (the emoji it replaced was read aloud
// as "locked" and drawn differently on every platform). The chip's
// `aria-describedby` ("Not included yet") carries the meaning.
function LockGlyph() {
  return (
    <svg aria-hidden="true" focusable="false" width="11" height="12" viewBox="0 0 11 12" style={{ marginRight: 5, verticalAlign: '-1px' }}>
      <rect x="1" y="5" width="9" height="6.5" rx="1.5" fill="currentColor" />
      <path d="M3 5V3.5a2.5 2.5 0 0 1 5 0V5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

// The office's two screens behind the Today | Vehicles switch; every other
// section opens the More menu so its chips are there to come back with.
const HOME_SECTIONS = ['today', 'passes'];

// The simplified page remembers its tab for the browser tab only, like the
// office: a refresh keeps its place, a new visit opens on Now.
const PP_TAB_KEY = 'lotlogic_pp_tab';
// LotLogic's screen ('today' | 'vehicles') keeps its own, so the two pages'
// tab names never cross.
const LOTLOGIC_TAB_KEY = 'lotlogic_pp_office_tab';

// Where the page remembers its section. The office remembers it for the
// browser tab only: a refresh keeps its place, a new visit opens on Today
// (and the "passes" every office stored before Today existed cannot hide it).
function sectionStore(office) {
  return office ? window.sessionStorage : window.localStorage;
}

export function sectionStorageKey(propertyType) {
  return `lotlogic_pd_section:${propertyType || 'unknown'}`;
}

// Precedence: the deep link (`/app?property=…&section=requests`) beats the
// remembered section, which beats the default. Anything not in this
// property's chip list is ignored outright. Apartments default to Requests —
// the portal's whole point; truck plazas have no Requests chip and stay on the
// Parking Log, the surface their operators actually use.
export function resolveSectionFilter({ propertyType, features, initialSection, stored, isPartner = false, isAdmin = false, classic = false }) {
  const ids = sectionChipsFor(propertyType, features, { isPartner, isAdmin, classic }).map(c => c.id);
  if (initialSection && ids.includes(initialSection)) return initialSection;
  if (stored && ids.includes(stored)) return stored;
  // The office's home. (Its remembered section lasts one browser tab, see
  // sectionStore, so a new visit lands here.)
  if (ids.includes('today')) return 'today';
  // A partner opens an apartment on its lot status: that is what the driver
  // came to the property for. The office opens on Passes.
  if (isPartner && ids.includes('lotstatus')) return 'lotstatus';
  if (ids.includes('passes')) return 'passes';
  if (propertyType !== 'truck_plaza' && ids.includes('requests')) return 'requests';
  return 'log';
}

export function ALPRPropertyDetailPage({
  propertyId,
  onBack,
  // What the back link says: the platform admin's table is "Properties".
  backLabel = 'Back to Lots',
  user,
  // `/auth/me.properties[].features {passes, qr, cameras}` for exactly this
  // property — ALPRPropertiesPage already holds it (that's where the list
  // came from) and passes it down, because this page's own `db.getProperty`
  // read is a raw table row with no computed `features` key (spec §5.6: "no
  // new column"). `null`/`undefined` (a page opened before the list prop
  // threading, or a legacy caller) locks nothing — same "explicit false
  // only" rule as `isPortalOnly` in `lib/features.js`.
  features = null,
  // Deep link, forwarded by ALPRPropertiesPage. `initialSection` overrides the
  // remembered chip; `request` / `upload` / `firstrun` / `verify` name
  // surfaces that land with Tasks 22, 23 and 25.
  initialSection = null,
  request = null,
  upload = false,
  firstrun = false,
  verify = false,
  // Task 23's VerifyEmailSheet opener. Until it lands the default no-op leaves
  // the composer's inline "Confirm your email…" copy as the whole answer.
  onNeedVerify = () => {},
  // The app's bottom-nav tabs for this login and the way to open one: the
  // simplified page's phone navigation (Properties · Requests · Boots ·
  // Account) maps onto them and leaves out what this login does not have.
  appTabs = [],
  onNavigate = null,
  // The app's Requests badge (App.jsx: a tow company's open tows and photos
  // across every property, …). The phone bar hides the app's, so it shows it.
  requestsBadge = 0,
  // The app's Parking problems badge (App.jsx), for the same bar.
  problemsBadge = 0,
  // App.jsx's re-count of that badge, called when this property's Requests
  // list changes what it counts (as the app's own Requests page does).
  onBadgeChange = null,
  // "View as Partner": the admin's token, the tow company's view. The tow
  // company's own "+ Parking pass" would 404 on that token, so it is left out.
  impersonating = false,
}) {
  // QR codes + camera registration are owner-only surfaces. Partners see
  // the property + plates + parking log but not the operational chrome.
  const isOwner = user?._role === 'owner';
  const { addToast } = useToast();
  const [property, setProperty] = useState(null);
  // Stevenson's keeps the classic page (features.js isClassicOffice).
  const classic = isClassicOffice(property);
  // A manager's session (the office) at every other property: one screen,
  // the rest behind "More".
  const managerOnly = isOwner && !user?._platformAdmin && !classic;
  const [plates, setPlates] = useState([]);
  const [cameras, setCameras] = useState([]);
  const [events, setEvents] = useState([]);
  // Group-by-session toggle for the classic page's Plate Detections list.
  // Default ON to match the user's expectation: "1-2 shots per vehicle, not
  // 100." Off shows the raw per-frame timeline. Persisted to localStorage.
  const [groupBySession, setGroupBySession] = useState(() => {
    try { return localStorage.getItem('lotlogic_pd_group') !== '0'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem('lotlogic_pd_group', groupBySession ? '1' : '0'); } catch {}
  }, [groupBySession]);
  const [loading, setLoading] = useState(true);
  const [showAddPlate, setShowAddPlate] = useState(false);
  const [showAddCam, setShowAddCam] = useState(false);
  const [newPlate, setNewPlate] = useState({ plate_text: '', unit_number: '', holder_name: '', vehicle_description: '', phone: '' });
  const [newCam, setNewCam] = useState({ name: '', location_description: '' });
  const [newApiKey, setNewApiKey] = useState(null);
  const [saving, setSaving] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  // The office's "More" menu (Gabe, 2026-11-11): the chip row shows only
  // while it is open. Opens on its own when the page lands on a section
  // other than Passes (a deep link, or "Request tow" from a row).
  const [moreOpen, setMoreOpen] = useState(false);
  // The enforcement status Today reports for the header (on / paused / starts);
  // null until Today has read the pauses, and on every other section.
  const [enfStatus, setEnfStatus] = useState(null);
  const [settingsDraft, setSettingsDraft] = useState(null);
  // What the Requests composer opens pre-filled with (`{kind, plate, nonce}`),
  // set by "Request tow" on a parking pass. The nonce makes the same plate
  // twice in a row still land; the composer itself stays the signature.
  const [requestPrefill, setRequestPrefill] = useState(null);
  // The pass a "Remove" tap is asking about; the dialog does the removing.
  // One tap used to delete the pass outright (usability audit 2026-11-11).
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [passTotalCount, setPassTotalCount] = useState(0);
  // The classic page's In Lot Now and 24-Hour Holds.
  const [openSessions, setOpenSessions] = useState([]);
  const [activeHolds, setActiveHolds] = useState([]);
  // Stuck tows — overstay violations whose partner dispatch exhausted its
  // retries (status='dispatch_failed'). These are invisible everywhere else
  // and never auto-retry, so the operator needs an explicit queue.
  const [stuckDispatch, setStuckDispatch] = useState([]);
  // SC211: Possible no parking pass violations
  const [noRegViolations, setNoRegViolations] = useState([]);
  const [noRegActing, setNoRegActing] = useState(null); // id of row being acted on
  // Bulk-select state for the No Registration Evidence Package surface.
  const [noRegSelectMode, setNoRegSelectMode] = useState(false);
  const [noRegSelected, setNoRegSelected] = useState(() => new Set());
  const [noRegBatching, setNoRegBatching] = useState(false);
  // Per-row expand toggle. Cross-camera sightings only load when expanded.
  const [noRegExpanded, setNoRegExpanded] = useState(() => new Set());
  // Snap-thumbnail lightbox state for the matched-vehicle frames.
  const [noRegSnapLightbox, setNoRegSnapLightbox] = useState(null);
  const nowTick = useNowTick();
  const tempQrRef = useRef(null);
  const permQrRef = useRef(null);
  // The QR drawing library is a third-party CDN script. When it fails to load
  // the tiles used to render an empty white box with nothing in the console —
  // say so instead, and point at the Copy link button that still works.
  const [qrLibFailed, setQrLibFailed] = useState(false);
  // Shared `aria-describedby` target for every locked upsell chip (spec
  // §5.6) — one hidden node, not a copy per chip.
  const lockedChipDescId = useUid('pd-chip-locked');

  const isTruckPlaza = property?.property_type === 'truck_plaza';
  // The office at an apartment: Today is its home (spec 2026-11-16 Part 1).
  const officeHome = managerOnly && !!property && !isTruckPlaza;
  // A tow company and View as Partner at an apartment: the simplified page
  // (mockup approved 2026-11-30; docs/property-page.md). One "Needs
  // attention" list and three tabs instead of every section stacked.
  // A platform admin at an apartment (Gabe, 2026-11-30: "Office screen is our
  // page"): the office's Today | Vehicles, LotLogic's places behind More, no
  // cameras anywhere (`lotlogic`). Both are driven by `pp` and never name a
  // camera (`ppPage`).
  const isPartner = user?._role === 'partner';
  const platformAdmin = !!user?._platformAdmin;
  const mode = property ? pageModeFor({ propertyType: property.property_type, isOwner, platformAdmin, classic }) : null;
  const simple = mode === 'simple';
  const lotlogic = mode === 'lotlogic';
  const ppPage = simple || lotlogic;
  // Where the simplified page is: a tab ('now' | 'passes' | 'history') or a
  // place ('requests' | 'review' | 'stuck' | 'settings'), and the view inside
  // the tab. Resolved once the property lands (deep link, else the tab this
  // browser tab last had, else Now).
  const [pp, setPp] = useState({ view: 'now', sub: 'cards' });
  const [nowFilter, setNowFilter] = useState('all');
  const [nowQ, setNowQ] = useState('');
  // Bumped to remount the approval queue on a new `?status=&q=` (it reads them as it mounts).
  const [passesKey, setPassesKey] = useState(0);
  const [platesOpen, setPlatesOpen] = useState(false);
  const [openRequestId, setOpenRequestId] = useState(null);
  const [registerOpen, setRegisterOpen] = useState(false);
  // Live cameras: only on LotLogic's screen, only for LotLogic's camera admins
  // (boot-portal's camera-pass checks again), only at a strip mall (properties.is_strip_mall;
  // owner, 2026-12-15: "the only types of lots that will get live view are strip malls"),
  // and only where the property has cameras.
  // A strip mall: a do-not-tow list instead of parking passes, no QR codes (owner, 2026-12-15).
  const stripMall = property?.is_strip_mall === true;
  const liveCams = usePropertyCameras(propertyId, lotlogic && stripMall && canSeeEnforcement(user));
  const hasCams = liveCams.length > 0;
  const ppRole = { isOwner, isPartner, lotlogic, cameras: hasCams, stripMall };
  // The page's tabs: the simplified page's three, or LotLogic's Today | Vehicles.
  const ppTabs = lotlogic ? LOTLOGIC_TABS : TAB_IDS;
  const lastTabRef = useRef('now');
  useEffect(() => { if (ppTabs.includes(pp.view)) lastTabRef.current = pp.view; }, [pp.view, lotlogic]); // eslint-disable-line react-hooks/exhaustive-deps
  const goPp = useCallback((target) => {
    const next = allowedView(target, { isOwner, isPartner, lotlogic, cameras: hasCams, stripMall });
    setPp(next.view === 'now' || next.view === 'history' ? { ...next, sub: next.sub || (next.view === 'now' ? 'cards' : 'activity') } : next);
    if (next.view === 'now' && target?.filter) setNowFilter(target.filter);
    if (next.view === 'now') setNowQ(target?.q || '');
    if (next.view === 'requests') setOpenRequestId(target?.request ?? null);
    if (next.view === 'settings') setSettingsDraft(settingsBaseline(property));
  }, [isOwner, isPartner, lotlogic, hasCams, stripMall, property]);
  // Where the keyboard focus goes once a move the person made has drawn:
  // 'place' (the place's title) or a tab id (that tab). A move nobody asked
  // for (a deep link, the remembered tab) leaves the focus alone.
  const focusAfterRef = useRef(null);
  useEffect(() => {
    const f = focusAfterRef.current;
    if (!f) return;
    focusAfterRef.current = null;
    const el = document.getElementById(f === 'place' ? 'pp-place-title' : `pp-tab-${f}`);
    try { el?.focus({ preventScroll: f === 'place' }); } catch { el?.focus(); }
  }, [pp]);
  const goPpFocused = useCallback((target) => {
    const next = allowedView(target, { isOwner, isPartner, lotlogic, cameras: hasCams, stripMall });
    focusAfterRef.current = (lotlogic ? LOTLOGIC_TABS : TAB_IDS).includes(next.view) ? next.view : 'place';
    goPp(target);
  }, [goPp, isOwner, isPartner, lotlogic, hasCams, stripMall]);

  // Top-of-page section filter. Lets the operator focus on one surface
  // instead of scrolling past everything, and persists across reloads.
  // Resolved once `property` lands, because the chip list — and therefore
  // which stored or deep-linked value is even legal — depends on its type.
  const [sectionFilter, setSectionFilter] = useState(null);
  // One-time: the You're-in card closes for good within this mount. Not
  // persisted — `firstrun` only ever arrives from a url App.jsx then cleans.
  const [firstRunDismissed, setFirstRunDismissed] = useState(false);
  const sectionResolvedRef = useRef(false);
  useEffect(() => {
    if (sectionResolvedRef.current || !property) return;
    sectionResolvedRef.current = true;
    let stored = null;
    try { stored = sectionStore(managerOnly).getItem(sectionStorageKey(property.property_type)); } catch { /* blocked storage */ }
    const next = resolveSectionFilter({
      propertyType: property.property_type,
      features,
      initialSection,
      stored,
      isPartner: user?._role === 'partner',
      isAdmin: !!user?._platformAdmin,
      classic,
    });
    setSectionFilter(next);
    if (managerOnly && !HOME_SECTIONS.includes(next)) setMoreOpen(true);
    const m = pageModeFor({ propertyType: property.property_type, isOwner, platformAdmin: !!user?._platformAdmin, classic });
    if (m === 'simple' || m === 'lotlogic') {
      // A deep link wins; then the tab this browser tab last showed; then Now
      // (the simplified page) or Today (LotLogic's screen).
      const L = m === 'lotlogic';
      let target = viewForSection(initialSection, { lotlogic: L });
      if (!target && request) target = { view: 'requests', request };
      if (!target) {
        let last = null;
        try { last = window.sessionStorage.getItem(L ? LOTLOGIC_TAB_KEY : PP_TAB_KEY); } catch { /* blocked storage */ }
        target = (L ? LOTLOGIC_TABS : TAB_IDS).includes(last) ? { view: last } : { view: L ? 'today' : 'now' };
      }
      if (target.view === 'requests' && request) target = { ...target, request };
      goPp(target);
    }
  }, [property, features, initialSection, user?._role, user?._platformAdmin, managerOnly, classic]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!ppPage || !ppTabs.includes(pp.view)) return;
    try { window.sessionStorage.setItem(lotlogic ? LOTLOGIC_TAB_KEY : PP_TAB_KEY, pp.view); } catch { /* blocked storage */ }
  }, [ppPage, lotlogic, pp.view]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!sectionFilter || !property) return;
    try { sectionStore(managerOnly).setItem(sectionStorageKey(property.property_type), sectionFilter); } catch { /* blocked storage */ }
  }, [sectionFilter, property, managerOnly]);
  // Settings takes the page over while it is open (audit 2026-11-11: it used
  // to render below the whole section, off-screen on a phone). It holds the
  // registration QR codes, the cameras and the rules.
  const view = showSettings ? 'settings' : sectionFilter;
  const showSection = (key) => view === 'all' || view === key;
  // When Requests is the chosen chip, nothing else renders. Spec §5: "No dead
  // controls … the layout ships without the control, not with a disabled one."
  // The three owner surfaces below (the QR tiles, the add-plate form and the
  // plate list) are not behind a showSection of their own, so they need this.
  const requestsOnly = SOLO_SECTION_IDS.includes(view);
  // "Request tow" only where the composer it opens will render: the office
  // (admin / manager) places requests; a viewer or the tow company gets no
  // such button. Same role rule RequestsSection applies to its composer.
  const canRequestTow = ['admin', 'manager'].includes(property?.role);
  // Full control over every parking pass (owner, 2026-12-03): the office's
  // admin or manager, and LotLogic's own screen. Never a viewer, never the
  // tow company's screen (its own "Register a parking pass" stays).
  const officePassControl = !isTruckPlaza && ((managerOnly && canRequestTow) || lotlogic);

  // Every move between sections goes through here: Settings closes, and for
  // the office anything but Passes opens the More menu so the chips are there
  // to come back with.
  // `focus` (LotLogic's screen only): a tap whose button goes with the move
  // (Vehicles' "Open pass" and its foot button) hands the focus to the place's
  // title, as More does. A move that prefills the composer leaves the focus to
  // the composer's plate field.
  const goSection = useCallback((id, { focus = false } = {}) => {
    setShowSettings(false);
    setSectionFilter(id);
    if (managerOnly && !HOME_SECTIONS.includes(id)) setMoreOpen(true);
    // The simplified page and LotLogic's screen have no chips: the old section id names its tab or place.
    if (ppPage) {
      if (id === 'log') setPassesKey(k => k + 1);
      const target = viewForSection(id, { lotlogic }) || { view: lotlogic ? 'today' : 'now' };
      if (lotlogic && focus) goPpFocused(target);
      else goPp(target);
    }
  }, [managerOnly, ppPage, lotlogic, goPp, goPpFocused]);

  // A Lot status row tap: a hold goes to Requests; a pass goes to the Parking
  // Passes queue, searched for the plate (it reads `?status=&q=` as it mounts).
  const openTarget = useCallback((target) => {
    if (target.section === 'log') {
      try {
        const { pathname, search, hash } = window.location;
        window.history.replaceState(window.history.state, '', `${pathname}${writeQueueQuery(search, target)}${hash}`);
      } catch { /* history blocked: the section still opens, unsearched */ }
    }
    goSection(target.section, { focus: true });
    try { window.scrollTo(0, 0); } catch { /* ignore */ }
  }, [goSection]);
  const openLotRow = useCallback((row, list) => openTarget(rowTarget(row, list)), [openTarget]);
  // "Open pass" on a Live row: the Visitor passes queue, Approved, searched
  // for the plate (the queue selects the first match as it mounts).
  const openPass = useCallback((plate) => openTarget(passTarget(plate)), [openTarget]);

  // "Request tow" on a parking pass: open Requests the way its chip does, with
  // the composer on Tow and the plate filled in. The composer sits at the top
  // of the section, so the page scrolls to the top and the composer brings its
  // plate field into view once the prefill lands. The tap on "Request tow" in
  // the composer stays the attestation — nothing is posted from here.
  const requestTow = useCallback((row) => {
    setRequestPrefill({ kind: 'tow', plate: plateText(row), nonce: Date.now() });
    goSection('requests');
    try { window.scrollTo(0, 0); } catch { /* ignore */ }
  }, [goSection]);
  // Today's "Hold a car" / "Request a tow": the same composer, on that kind,
  // with the plate (if any) filled in. The composer's tap stays the signature.
  const composeFromToday = useCallback((kind, plate = '') => {
    setRequestPrefill({ kind, plate, nonce: Date.now() });
    goSection('requests');
    try { window.scrollTo(0, 0); } catch { /* ignore */ }
  }, [goSection]);

  // The office's Today | On Property (and LotLogic's copy of them) share one
  // loader, so switching tabs never reads again, and one picked car, so a car
  // stays picked across the switch when it is on both (spec 2026-12-02 §5.3).
  // Read only while Today or On Property is on screen: not while the office
  // has More open, nor while LotLogic is at one of its places.
  const officeDayOn = (officeHome && (view === 'today' || view === 'passes'))
    || (lotlogic && !LOTLOGIC_PLACES.includes(pp.view));
  const officeDay = useOfficeDay(propertyId, {
    enabled: officeDayOn,
    cameras: features?.cameras ?? property?.features?.cameras,
  });
  const [pickedCar, setPickedCar] = useState(null);
  const pickCar = useCallback((car) => setPickedCar(car ? { key: car.key, plate: car.plate } : null), []);
  useEffect(() => { setPickedCar(null); }, [propertyId]);
  const askPhoto = useCallback((plate) => composeFromToday('photo', plate), [composeFromToday]);
  // More's Close goes back to the tab the office opened it from.
  const homeTabRef = useRef('today');
  useEffect(() => { if (sectionFilter === 'today' || sectionFilter === 'passes') homeTabRef.current = sectionFilter; }, [sectionFilter]);
  const officeSun = useSun(property, nowTick);
  // The full count (`counts.on_property`): the list itself stops at 200 rows.
  const onPropertyCount = Array.isArray(officeDay.presence?.on_property) && officeDay.presence?.has_cameras !== false
    ? hereTotal(officeDay.presence) : null;
  const tabLabel = (id, label) => (id === 'today' || onPropertyCount === null ? label : <>{label} <span className="ot-switch-n">{onPropertyCount}</span></>);

  const loadAll = useCallback(async () => {
    if (!propertyId) return;
    setLoading(true);
    const [prop, pl, cam, ev, pCount, os, ah, mine] = await Promise.all([
      db.getProperty(propertyId),
      db.getResidentPlates(propertyId),
      db.getALPRCameras(propertyId),
      db.getRecentPlateEvents(propertyId, 50),
      db.countVisitorPasses(propertyId),
      db.getOpenSessions(propertyId),
      db.getActiveHolds(propertyId),
      // `/auth/me`'s property shape carries what the raw `properties` row
      // cannot: this account's member `role`, and the tow company's `phone`
      // for the §5.2 "couldn't reach N Style" banner. Best-effort — an older
      // backend answers without it and the Requests section falls back.
      db.getProperties(user?.id, user?._role).catch(() => []),
    ]);
    const authEntry = (mine || []).find(x => x && x.id === propertyId) || null;
    setProperty(prop ? { ...prop, ...(authEntry || {}) } : prop);
    setPlates(pl);
    setCameras(cam);
    setEvents(ev);
    setPassTotalCount(pCount);
    setOpenSessions(os);
    setActiveHolds(ah);
    setLoading(false);
  }, [propertyId, user?.id, user?._role]);

  useEffect(() => { loadAll(); }, [loadAll]);

  // Possible No Registration Evidence Packages — bundled client-side from
  // plate_events (replacing the legacy no_registration_violations table flow
  // which was tied to the apartment SC211 pipeline). See bundleVehicleEvents
  // and filterEvidencePackages at module scope. Rule: lingering (≥3 reads
  // spanning ≥60s) AND no pass match AND no tow match, last 24h.
  const loadNoReg = useCallback(async () => {
    if (!propertyId || !supabase) return;
    try {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const [eventsRes, pairsRes] = await Promise.all([
        supabase
          .from('plate_events')
          .select('id, camera_id, normalized_plate, plate_text, confidence, image_url, match_status, created_at, raw_data')
          .eq('property_id', propertyId)
          .gte('created_at', since)
          .order('created_at', { ascending: true })
          .limit(2000),
        // Operator-VERIFIED pairs only — heuristic-confidence pairs
        // would carry FP risk in this wider time window.
        supabase
          .from('inferred_plate_pairs')
          .select('plate_a, plate_b')
          .eq('property_id', propertyId)
          .not('verified_at', 'is', null)
          .is('dismissed_at', null),
      ]);
      if (eventsRes.error) throw eventsRes.error;
      const bundles = bundleVehicleEvents(eventsRes.data || [], pairsRes.data || []);
      const evidence = filterEvidencePackages(bundles)
        .sort((a, b) => new Date(b.first_seen_at) - new Date(a.first_seen_at));
      setNoRegViolations(evidence);
    } catch (err) {
      console.warn('vehicle-event bundling failed:', err.message);
    }
  }, [propertyId]);

  useEffect(() => { loadNoReg(); }, [loadNoReg]);

  // Stuck tows: overstay violations the dispatch pipeline gave up on
  // (status='dispatch_failed'). The partner was never paged and nothing
  // retries, so without this surface they sit invisible forever. Read-only
  // queue — the operator escalates manually; we don't auto-act from the UI.
  const loadStuckDispatch = useCallback(async () => {
    if (!propertyId) return;
    try {
      const rows = await db.getALPRViolations(propertyId, 'dispatch_failed');
      setStuckDispatch(rows || []);
    } catch (err) {
      console.warn('stuck-dispatch load failed:', err.message);
    }
  }, [propertyId]);

  useEffect(() => { loadStuckDispatch(); }, [loadStuckDispatch]);

  // Evidence packages are FYI — dismiss is purely local (hide from operator
  // view). No backend mutation, no notifications. Bundles also auto-clear
  // after 24h as plate_events age out of the bundling window.
  function handleNoRegDismiss(id) {
    setNoRegViolations(prev => prev.filter(r => r.id !== id));
    addToast('Hidden', 'success');
  }

  // Mark Towed was a legacy enforcement action that doesn't apply — these
  // are informational evidence packages, not tow-actionable violations.
  // Stub kept so the existing render block compiles; the button itself is
  // removed below.
  function handleNoRegTow() {}

  function dismissSelectedNoReg() {
    if (!noRegSelected.size) return;
    setNoRegBatching(true);
    const ids = new Set(noRegSelected);
    setNoRegViolations(prev => prev.filter(r => !ids.has(r.id)));
    addToast(`${ids.size} hidden`, 'success');
    setNoRegSelected(new Set());
    setNoRegSelectMode(false);
    setNoRegBatching(false);
  }
  function toggleNoRegSelect(id) {
    setNoRegSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleNoRegExpand(id) {
    setNoRegExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // The two public registration links this property hands out. One computation
  // feeds the QR canvases, the URL printed under each, and its Copy link button.
  const regLinks = property ? registrationLinks(window.location.origin, property) : null;

  // Draw the QR codes onto the tiles' canvases. The tiles are not mounted while
  // Requests is the open section (an apartment's default) or while the page
  // reloads its data, and they come back as fresh, blank canvases, so this runs
  // again whenever they appear.
  useEffect(() => {
    if (!property?.qr_code_id) return;
    if (typeof QRCode === 'undefined' || typeof QRCode.toCanvas !== 'function') {
      console.error('qr: QRCode library did not load');
      setQrLibFailed(true);
      return;
    }
    setQrLibFailed(false);
    const opts = { width: 320, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0f172a', light: '#ffffff' } };
    const draw = (canvas, url, label) => {
      if (!canvas) return;
      QRCode.toCanvas(canvas, url, opts, err => {
        if (err) { console.error(label + ' qr:', err); setQrLibFailed(true); }
      });
    };
    draw(tempQrRef.current, regLinks.shortTermUrl, 'temp');
    draw(permQrRef.current, regLinks.longTermUrl, 'perm');
    // `showSettings`: the office's tiles mount only when Settings opens.
  }, [regLinks?.shortTermUrl, regLinks?.longTermUrl, isOwner, requestsOnly, loading, showSettings, ppPage && pp.view]);

  // ── Permanent plates (new /perm submissions land here) ──
  // Same live pattern as parking regs and plate events so the admin doesn't
  // have to reload after a resident submits the form.
  const refreshPlates = useCallback(async () => {
    if (!propertyId) return;
    const pl = await db.getResidentPlates(propertyId);
    setPlates(pl);
  }, [propertyId]);
  useIntervalFetch(refreshPlates, 20000, [refreshPlates]);
  useEffect(() => {
    if (!supabase || !propertyId) return;
    const debouncedRefresh = makeDebounced(refreshPlates, 200);
    const channel = supabase.channel('resident-plates-' + propertyId)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'resident_plates',
        filter: 'property_id=eq.' + propertyId,
      }, debouncedRefresh)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [propertyId, refreshPlates]);
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') refreshPlates(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [refreshPlates]);

  // ── Pass count (new /visit submissions bump it) ──
  // This used to also fetch a 50-row visitorPasses list into state that
  // NOTHING rendered (the consumer was ActivePassTracker, deleted when the
  // roster became the single source of truth). The dead fetch ran every 20s
  // plus on every realtime event. Only the count is still consumed.
  const refreshVisitorPasses = useCallback(async () => {
    if (!propertyId) return;
    const count = await db.countVisitorPasses(propertyId);
    setPassTotalCount(count);
  }, [propertyId]);
  useIntervalFetch(refreshVisitorPasses, 20000, [refreshVisitorPasses]);
  useEffect(() => {
    if (!supabase || !propertyId) return;
    const debouncedRefresh = makeDebounced(refreshVisitorPasses, 200);
    const channel = supabase.channel('visitor-passes-' + propertyId)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'visitor_passes',
        filter: 'property_id=eq.' + propertyId,
      }, debouncedRefresh)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [propertyId, refreshVisitorPasses]);
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') refreshVisitorPasses(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [refreshVisitorPasses]);

  // ── ALPR cameras (register / remove + last_seen updates) ──
  const refreshCameras = useCallback(async () => {
    if (!propertyId) return;
    const cam = await db.getALPRCameras(propertyId);
    setCameras(cam);
  }, [propertyId]);
  useEffect(() => {
    if (!supabase || !propertyId) return;
    const debouncedRefresh = makeDebounced(refreshCameras, 250);
    const channel = supabase.channel('alpr-cameras-' + propertyId)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'alpr_cameras',
        filter: 'property_id=eq.' + propertyId,
      }, debouncedRefresh)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [propertyId, refreshCameras]);

  // ── Recent plate detections (ALPR) ──
  // Keep this list fresh the same way as parking regs: realtime + 20s poll + visibility.
  const refreshEvents = useCallback(async () => {
    if (!propertyId) return;
    const ev = await db.getRecentPlateEvents(propertyId, 50);
    setEvents(ev);
  }, [propertyId]);
  useIntervalFetch(refreshEvents, 20000, [refreshEvents]);
  useEffect(() => {
    if (!supabase || !propertyId) return;
    const debouncedRefresh = makeDebounced(refreshEvents, 200);
    const channel = supabase.channel('plate-events-' + propertyId)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'plate_events',
        filter: 'property_id=eq.' + propertyId,
      }, debouncedRefresh)
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [propertyId, refreshEvents]);
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') refreshEvents(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [refreshEvents]);

  // ── Open sessions + active holds (the classic page) ──
  const refreshSessions = useCallback(async () => {
    if (!propertyId) return;
    const [s, h] = await Promise.all([
      db.getOpenSessions(propertyId),
      db.getActiveHolds(propertyId),
    ]);
    setOpenSessions(s);
    setActiveHolds(h);
  }, [propertyId]);
  useIntervalFetch(refreshSessions, 20000, [refreshSessions]);
  useEffect(() => {
    if (!supabase || !propertyId) return;
    const debouncedRefresh = makeDebounced(refreshSessions, 200);
    const ch1 = supabase.channel('plate-sessions-' + propertyId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'plate_sessions', filter: 'property_id=eq.' + propertyId }, debouncedRefresh)
      .subscribe();
    const ch2 = supabase.channel('plate-holds-' + propertyId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'plate_holds', filter: 'property_id=eq.' + propertyId }, debouncedRefresh)
      .subscribe();
    return () => { supabase.removeChannel(ch1); supabase.removeChannel(ch2); };
  }, [propertyId, refreshSessions]);

  const cameraById = useMemo(() => Object.fromEntries((cameras || []).map(c => [c.id, c])), [cameras]);

  async function handleAddPlate(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = { ...newPlate, property_id: propertyId };
      payload.holder_role = isTruckPlaza ? 'employee' : 'resident';
      if (isTruckPlaza) {
        // Apartment-only fields stay NULL on employee rows.
        delete payload.unit_number;
        delete payload.lease_doc_url;
        delete payload.plate_expiration;
      }
      await db.addResidentPlate(payload);
      passesChanged();
      setNewPlate({ plate_text: '', unit_number: '', holder_name: '', vehicle_description: '', phone: '' });
      setShowAddPlate(false);
      const pl = await db.getResidentPlates(propertyId);
      setPlates(pl);
    } catch (err) { addToast('Failed to add plate. ' + (err.message || ''), 'error'); }
    setSaving(false);
  }

  async function handleSaveSettings(e) {
    e.preventDefault();
    if (!settingsDraft) return;
    setSaving(true);
    try {
      // Only changed, editable fields go out; property_type never does.
      const updates = buildSettingsPatch(settingsBaseline(property), settingsDraft);
      if (Object.keys(updates).length === 0) {
        addToast(NO_CHANGES_TOAST, 'info');
        setSaving(false);
        return;
      }
      const updated = await db.updateProperty(propertyId, updates);
      setProperty(prev => mergeSavedProperty(prev, updated));
      setShowSettings(false);
      addToast('Settings saved', 'success');
    } catch (err) {
      addToast(settingsSaveErrorMessage(err), 'error');
    }
    setSaving(false);
  }

  async function handleRemovePlate(id) {
    // An unguarded failure here was indistinguishable from a mis-click: the
    // await rejected, the row stayed on screen, and the operator got nothing
    // but an unhandled rejection in the console. Mirrors handleApprovePlate.
    try {
      await db.removeResidentPlate(id);
      passesChanged();
      // Use functional setState so a realtime event landing between click and
      // commit doesn't get clobbered by the closure-captured `plates`.
      setPlates(prev => prev.filter(p => p.id !== id));
      addToast('Parking pass removed', 'success');
    } catch (err) {
      addToast('Failed to remove. ' + (err.message || ''), 'error');
    }
  }

  async function handleApprovePlate(id) {
    try {
      await db.approveResidentPlate(id);
      passesChanged();
      setPlates(prev => prev.map(p => p.id === id ? { ...p, status: 'approved', active: true } : p));
      addToast('Plate approved', 'success');
    } catch (err) {
      addToast('Failed to approve. ' + (err.message || ''), 'error');
    }
  }

  async function handleAddCamera(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const cam = await db.registerALPRCamera({ ...newCam, property_id: propertyId });
      setNewApiKey(cam.api_key);
      setNewCam({ name: '', location_description: '' });
      const cams = await db.getALPRCameras(propertyId);
      setCameras(cams);
    } catch (err) { addToast('Failed to register camera. ' + (err.message || ''), 'error'); }
    setSaving(false);
  }

  // ── The simplified page's reads (lib/propertyPage.js, property/SimpleProperty.jsx) ──
  // Hooks run on every render; they read only once the page is the simplified one.
  const ppCameras = features?.cameras ?? property?.features?.cameras;
  const feeds = useSimpleFeeds({
    propertyId: ppPage ? propertyId : null, isOwner, isPartner, platformAdmin: simple ? platformAdmin : false, cameras: ppCameras,
    polls: pagePolls(pp, { passesQueue: features?.passes !== false, lotlogic }),
  });
  const enfStatusPp = useEnforcementStatus(simple ? feeds.pauses : null, property?.go_live_date, nowTick);
  // Check a plate answers from feeds.permits, so a pass this page adds,
  // removes or approves is read again at once instead of on the next minute's
  // poll (a no-op on the other pages, where the feeds do not read).
  const passesChanged = () => { feeds.loadPermits(); };
  // This property's Requests hands up each active list it reads. When what the
  // app's Requests badge counts in it changes (a tow placed, a photo sent), the
  // app re-counts now, as after a write on its own Requests page.
  const badgeKeyRef = useRef(null);
  const { takeRequests } = feeds;
  const takeActiveRequests = useCallback((items) => {
    takeRequests(items);
    const key = requestsBadgeKey(items);
    if (badgeKeyRef.current !== null && key !== badgeKeyRef.current) onBadgeChange?.();
    badgeKeyRef.current = key;
  }, [takeRequests, onBadgeChange]);
  const appTabsList = Array.isArray(appTabs) ? appTabs : [];
  // The simplified page counts and lists plates (one row per plate, every
  // plate), the same set its "Needs attention" rows come from.
  const reviewList = useMemo(() => reviewPlates(events), [events]);
  const stuckList = useMemo(() => stuckPlates(stuckDispatch), [stuckDispatch]);
  const attention = useMemo(() => (simple ? buildAttention({
    boots: feeds.boots,
    cars: feeds.presence?.on_property ?? null,
    permits: feeds.permits,
    requests: feeds.requests,
    stuck: isOwner && !isPartner ? stuckDispatch : null,
    events: isOwner && !isPartner ? events : null,
    bootsTab: appTabsList.includes('enforcement') && !!onNavigate,
    now: nowTick,
  }) : []), [simple, feeds.boots, feeds.presence, feeds.permits, feeds.requests, stuckDispatch, events, isOwner, isPartner, appTabsList.join(','), onNavigate, nowTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const historyRows = useMemo(() => (ppPage && pp.view === 'history' ? buildHistory({ events, permits: feeds.permits, requests: feeds.requests, now: nowTick }) : []), [ppPage, pp.view, events, feeds.permits, feeds.requests, nowTick]);
  const pageRef = useRef(null);

  if (loading) return <div className="page-enter"><div style={{textAlign:'center',padding:40,color:'var(--text-muted)'}}>Loading...</div></div>;
  if (!property) return <div className="page-enter"><div style={{textAlign:'center',padding:40,color:'var(--text-muted)'}}>Lot not found</div></div>;

  const tempUrl = regLinks.shortTermUrl;
  const permUrl = regLinks.longTermUrl;
  // An apartment's two tiles are its /apt/ entry in its two roles; a plaza's
  // are its own two pages and keep their own names.
  const isApartment = property.property_type === 'apartment';

  // The page's sections as elements, so the classic tree below and the
  // simplified one (further down) place the same code, each where it belongs.
  const requestsEl = (
        <ErrorBoundary label="requests">
          <RequestsSection
            property={property}
            user={user}
            /* With no `/auth/me` entry for this property (an older backend,
               or `db.getProperties`' PostgREST fallback) the member role is
               unknown. 'viewer' is the safe default: the server 404s a write
               either way, and showing a composer that cannot post is worse
               than showing the view-only line. */
            role={property?.role || (user?._role === 'partner' ? 'partner' : 'viewer')}
            /* LotLogic's screen reads Requests but may turn a hold into a
               parking pass (owner, 2026-12-08), as it manages passes elsewhere. */
            passControl={lotlogic || platformAdmin}
            onNeedVerify={onNeedVerify}
            request={ppPage ? (openRequestId ?? request) : request}
            onActive={ppPage ? takeActiveRequests : undefined}
            upload={upload}
            prefill={requestPrefill}
            addToast={addToast}
          />
        </ErrorBoundary>
  );
  const settingsFormEl = settingsDraft && (
        <form onSubmit={handleSaveSettings} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:10,padding:14,marginBottom:16,display:'flex',flexDirection:'column',gap:8}}>
          {/* Read-only, set by LotLogic: not shown to the office, which cannot change it. */}
          {!managerOnly && <>
          <label style={{fontSize:11,color:'var(--text-muted)',fontWeight:700,letterSpacing:'.04em',textTransform:'uppercase'}}>Property Type</label>
          <div style={{padding:'10px 12px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:8,color:'var(--text-primary)',fontSize:14,opacity:0.8}}>
            {settingsDraft.property_type === 'truck_plaza' ? 'Truck Plaza' : 'Apartment'}
          </div>
          {/* Not spec copy: wording from the G2b brief. */}
          <div style={{fontSize:11,color:'var(--text-faint)'}}>{PROPERTY_TYPE_READONLY_NOTE}</div>
          </>}
          {settingsDraft.property_type === 'truck_plaza' && (
            <>
              <label style={{fontSize:11,color:'var(--text-muted)',fontWeight:700,letterSpacing:'.04em',textTransform:'uppercase',marginTop:4}}>Parking Policy Text</label>
              <textarea
                value={settingsDraft.policy_text}
                onChange={e => setSettingsDraft({...settingsDraft, policy_text: e.target.value})}
                rows={10}
                style={{padding:'10px 12px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:8,color:'var(--text-primary)',fontSize:12,fontFamily:'monospace',resize:'vertical'}}
              />
              <button type="button" onClick={() => setSettingsDraft({...settingsDraft, policy_text: DEFAULT_TRUCK_PLAZA_POLICY})} className="pd-share-btn" style={{alignSelf:'flex-start'}}>Reset to default</button>
              <label style={{fontSize:11,color:'var(--text-muted)',fontWeight:700,letterSpacing:'.04em',textTransform:'uppercase',marginTop:4}}>Towing Contact Phone</label>
              <input type="tel" value={settingsDraft.policy_phone} onChange={e => setSettingsDraft({...settingsDraft, policy_phone: e.target.value})} placeholder="+12692176208" style={{padding:'10px 12px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:8,color:'var(--text-primary)',fontSize:14}} />
            </>
          )}
          {/* Parking rules — apartments only. What the registration forms ask
              for and what the Passes queue checks against; saved through the
              same PATCH as the fields above. */}
          {settingsDraft.property_type !== 'truck_plaza' && !stripMall && (
            <fieldset style={{border:'none',padding:0,margin:0,display:'flex',flexDirection:'column',gap:8}}>
              <legend style={{fontSize:11,color:'var(--text-muted)',fontWeight:700,letterSpacing:'.04em',textTransform:'uppercase',marginTop:4,padding:0}}>Parking rules</legend>
              <div role="radiogroup" aria-labelledby="pd-rule-shortterm" style={{display:'flex',flexDirection:'column',gap:6}}>
                <span id="pd-rule-shortterm" style={{fontSize:13,color:'var(--text-primary)',fontWeight:700}}>Short-term passes</span>
                <label style={{display:'flex',alignItems:'center',gap:8,fontSize:14,color:'var(--text-primary)'}}>
                  <input type="radio" name="pd-guest-auto-approve" checked={settingsDraft.guest_auto_approve === true} onChange={() => setSettingsDraft({...settingsDraft, guest_auto_approve: true})} />
                  Approved automatically
                </label>
                <label style={{display:'flex',alignItems:'center',gap:8,fontSize:14,color:'var(--text-primary)'}}>
                  <input type="radio" name="pd-guest-auto-approve" checked={settingsDraft.guest_auto_approve !== true} onChange={() => setSettingsDraft({...settingsDraft, guest_auto_approve: false})} />
                  Reviewed by the office
                </label>
              </div>
              <label htmlFor="pd-max-vehicles" style={{fontSize:13,color:'var(--text-primary)',fontWeight:700,marginTop:4}}>Vehicles per unit</label>
              <select
                id="pd-max-vehicles"
                value={settingsDraft.max_vehicles_per_unit == null ? '' : String(settingsDraft.max_vehicles_per_unit)}
                onChange={e => setSettingsDraft({...settingsDraft, max_vehicles_per_unit: e.target.value === '' ? null : Number(e.target.value)})}
                style={{padding:'10px 12px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:8,color:'var(--text-primary)',fontSize:14,alignSelf:'flex-start',minWidth:160}}
              >
                <option value="">No limit</option>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => <option key={n} value={String(n)}>{n}</option>)}
              </select>
              <label style={{display:'flex',alignItems:'center',gap:8,fontSize:14,color:'var(--text-primary)',marginTop:4}}>
                <input type="checkbox" checked={settingsDraft.require_lease === true} onChange={e => setSettingsDraft({...settingsDraft, require_lease: e.target.checked})} />
                Require a copy of the lease with long-term requests
              </label>
              <label style={{display:'flex',alignItems:'center',gap:8,fontSize:14,color:'var(--text-primary)'}}>
                <input type="checkbox" checked={settingsDraft.require_vehicle_registration === true} onChange={e => setSettingsDraft({...settingsDraft, require_vehicle_registration: e.target.checked})} />
                Require the vehicle registration card with long-term requests
              </label>
              <label style={{display:'flex',alignItems:'center',gap:8,fontSize:14,color:'var(--text-primary)'}}>
                <input type="checkbox" checked={settingsDraft.require_insurance === true} onChange={e => setSettingsDraft({...settingsDraft, require_insurance: e.target.checked})} />
                Require proof of insurance showing the address here with long-term requests
              </label>
              {/* Not spec copy. */}
              <div style={{fontSize:11,color:'var(--text-faint)'}}>Changes apply to new requests right away.</div>
            </fieldset>
          )}
          <button type="submit" disabled={saving} style={{background:'var(--accent)',color:'#fff',border:'none',borderRadius:8,padding:'10px',fontSize:14,fontWeight:700,cursor:'pointer',marginTop:4}}>{saving ? 'Saving...' : 'Save Settings'}</button>
        </form>
  );
  const qrTilesEl = (
        <div className="pd-qr-grid">
          <div className="pd-qr-tile">
            <div className="pd-qr-head">
              <span className="pd-share-label" style={{color:'#3b82f6'}}>{isApartment ? 'Short-term parking pass' : 'Self-serve pass'}</span>
              <span className="pd-qr-sub">{isApartment ? 'up to 72 hrs' : 'up to 48 hrs'}</span>
            </div>
            <div className="pd-qr-canvas-wrap"><canvas ref={tempQrRef} /></div>
            {qrLibFailed && <div className="pd-qr-fallback" data-testid="qr-unavailable">QR unavailable &mdash; use Copy link</div>}
            <div className="pd-qr-url">{tempUrl}</div>
            <button className="pd-share-btn" onClick={() => { navigator.clipboard.writeText(tempUrl); addToast(isApartment ? 'Short-term link copied' : 'Self-serve link copied', 'success'); }}>Copy link</button>
          </div>
          {/* Long-term (owner-approved) QR is apartment-only. On a truck plaza
              the /perm form short-circuits to a dead end, so don't surface the
              tile — employees are added via the Approved Plates editor instead. */}
          {!isTruckPlaza && (
          <div className="pd-qr-tile">
            <div className="pd-qr-head">
              <span className="pd-share-label" style={{color:'#4ade80'}}>{isApartment ? 'Long-term parking pass' : 'Long-term pass'}</span>
              <span className="pd-qr-sub">owner-approved</span>
            </div>
            <div className="pd-qr-canvas-wrap"><canvas ref={permQrRef} /></div>
            {qrLibFailed && <div className="pd-qr-fallback" data-testid="qr-unavailable">QR unavailable &mdash; use Copy link</div>}
            <div className="pd-qr-url">{permUrl}</div>
            <button className="pd-share-btn" onClick={() => { navigator.clipboard.writeText(permUrl); addToast('Long-term link copied', 'success'); }}>Copy link</button>
          </div>
          )}
        </div>
  );
  const platesHeadEl = (() => {
        const pendingCount = plates.filter(p => p.status === 'pending').length;
        const label = isTruckPlaza ? 'Approved Plates (Employees)' : 'Approved Plates';
        return (
          <div className="pd-section-head">
            <div style={{display:'flex',alignItems:'baseline',gap:8}}>
              <span className="pd-section-title">{label}</span>
              <span className="pd-section-count">{plates.length}</span>
              {pendingCount > 0 && <span style={{fontSize:10,fontWeight:700,letterSpacing:'.06em',padding:'2px 7px',borderRadius:20,background:'var(--accent-tint)',color:'var(--accent-text)',border:'1px solid var(--accent-line)'}}>{pendingCount} PENDING</span>}
            </div>
            <button onClick={() => setShowAddPlate(!showAddPlate)} className="pd-share-btn" style={{color:'#4ade80'}}>{showAddPlate ? 'Cancel' : '+ Add'}</button>
          </div>
        );
  })();
  const addPlateFormEl = (
        <form onSubmit={handleAddPlate} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:10,padding:14,marginBottom:12,display:'flex',flexDirection:'column',gap:8}}>
          <input value={newPlate.plate_text} onChange={e => setNewPlate({...newPlate, plate_text: e.target.value})} placeholder="Plate (e.g. ABC1234)" required style={{padding:'8px 10px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:6,color:'var(--text-primary)',fontSize:14,textTransform:'uppercase'}} />
          <input value={newPlate.holder_name} onChange={e => setNewPlate({...newPlate, holder_name: e.target.value})} placeholder={isTruckPlaza ? 'Employee name' : 'Holder name'} style={{padding:'8px 10px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:6,color:'var(--text-primary)',fontSize:14}} />
          {isTruckPlaza && (
            <input type="tel" value={newPlate.phone} onChange={e => setNewPlate({...newPlate, phone: e.target.value})} placeholder="Phone" style={{padding:'8px 10px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:6,color:'var(--text-primary)',fontSize:14}} />
          )}
          <input value={newPlate.vehicle_description} onChange={e => setNewPlate({...newPlate, vehicle_description: e.target.value})} placeholder={isTruckPlaza ? 'Vehicle (e.g. Freightliner Cascadia)' : 'Vehicle (e.g. Blue Honda Civic)'} style={{padding:'8px 10px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:6,color:'var(--text-primary)',fontSize:14}} />
          {!isTruckPlaza && (
            <input value={newPlate.unit_number || ''} onChange={e => setNewPlate({...newPlate, unit_number: e.target.value})} placeholder="Unit number (optional)" style={{padding:'8px 10px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:6,color:'var(--text-primary)',fontSize:14}} />
          )}
          <button type="submit" disabled={saving} style={{background:'var(--accent)',color:'#fff',border:'none',borderRadius:6,padding:'8px',fontSize:13,fontWeight:700,cursor:'pointer'}}>{saving ? 'Saving...' : 'Add Plate'}</button>
        </form>
  );
  const platesListEl = (
        <div style={{display:'flex',flexDirection:'column',gap:6}}>
          {plates.map(p => {
            const mySightings = events.filter(e => e.resident_plate_id === p.id);
            return (
              <div key={p.id} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:8,padding:'10px 12px',display:'flex',flexDirection:'column',gap:8}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8}}>
                  <div style={{minWidth:0,flex:1}}>
                    <span style={{fontWeight:800,fontSize:15,color:'var(--text-primary)',letterSpacing:'.03em',fontFamily:"'Courier New',monospace"}}>{p.plate_text}</span>
                    {p.status === 'pending' && <span style={{fontSize:10,fontWeight:700,color:'var(--accent-text)',background:'var(--accent-tint)',padding:'2px 6px',borderRadius:4,marginLeft:6,border:'1px solid var(--accent-line)'}}>PENDING</span>}
                    {p.usdot_number && (
                      <span title={`USDOT ${p.usdot_number}`} style={{marginLeft:6,fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'2px 6px',borderRadius:14,background:'#1d4ed820',color:'#60a5fa',border:'1px solid #3b82f640'}}>USDOT</span>
                    )}
                    {p.mc_number && (
                      <span title={`MC ${p.mc_number}`} style={{marginLeft:6,fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'2px 6px',borderRadius:14,background:'#1d4ed820',color:'#60a5fa',border:'1px solid #3b82f640'}}>MC#</span>
                    )}
                    <span style={{fontSize:12,color:'var(--text-muted)',marginLeft:8}}>{p.holder_name || ''}{p.phone ? ` · ${p.phone}` : ''}</span>
                    {p.back_plate && <div style={{fontSize:11,fontWeight:700,fontFamily:"'Courier New',monospace",letterSpacing:'.05em',color:'var(--text-muted)',marginTop:2}}>Trailer · {p.back_plate}</div>}
                    {p.usdot_number && <div style={{fontSize:11,color:'var(--text-muted)',marginTop:2}}>USDOT {p.usdot_number}</div>}
                    {p.mc_number && <div style={{fontSize:11,color:'var(--text-muted)',marginTop:2}}>MC {p.mc_number}</div>}
                  </div>
                  <div style={{display:'flex',gap:6,flexShrink:0}}>
                    {p.status === 'pending' && (
                      <button onClick={() => handleApprovePlate(p.id)} style={{background:'rgba(74,222,128,.12)',color:'#4ade80',border:'1px solid rgba(74,222,128,.3)',borderRadius:6,padding:'4px 10px',fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>Approve</button>
                    )}
                    <button onClick={() => setConfirmRemove(p)} aria-label={`Remove ${p.plate_text}`} style={{background:'rgba(239,68,68,.1)',color:'#ef4444',border:'1px solid rgba(239,68,68,.3)',borderRadius:6,padding:'4px 10px',fontSize:11,fontWeight:700,cursor:'pointer'}}>Remove</button>
                  </div>
                </div>
                <SightingStrip sightings={mySightings} cameras={cameras} nowTick={nowTick} noCameras={ppPage} />
              </div>
            );
          })}
          {plates.length === 0 && <div className="pd-empty">No approved plates yet</div>}
        </div>
  );
  const camerasEl = (
        <>
          <div className="pd-section-head">
            <div style={{display:'flex',alignItems:'baseline',gap:8}}>
              <span className="pd-section-title">ALPR Cameras</span>
              <span className="pd-section-count">{cameras.length}</span>
            </div>
            <button onClick={() => { setShowAddCam(!showAddCam); setNewApiKey(null); }} className="pd-share-btn" style={{color:'#3b82f6'}}>{showAddCam ? 'Cancel' : '+ Register'}</button>
          </div>

          {newApiKey && (
            <div style={{background:'rgba(74,222,128,.08)',border:'1px solid rgba(74,222,128,.3)',borderRadius:8,padding:12,marginBottom:12}}>
              <div style={{fontSize:12,fontWeight:700,color:'#4ade80',marginBottom:4}}>Camera registered! Save this API key (shown once):</div>
              <div style={{fontSize:13,fontFamily:'monospace',color:'var(--text-primary)',wordBreak:'break-all',background:'var(--bg-inset)',padding:8,borderRadius:6}}>{newApiKey}</div>
            </div>
          )}

          {showAddCam && (
            <form onSubmit={handleAddCamera} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:10,padding:14,marginBottom:12,display:'flex',flexDirection:'column',gap:8}}>
              <input value={newCam.name} onChange={e => setNewCam({...newCam, name: e.target.value})} placeholder="Camera name" required style={{padding:'8px 10px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:6,color:'var(--text-primary)',fontSize:14}} />
              <input value={newCam.location_description} onChange={e => setNewCam({...newCam, location_description: e.target.value})} placeholder="Location (e.g. Main entrance)" style={{padding:'8px 10px',background:'var(--bg-inset)',border:'1px solid var(--border)',borderRadius:6,color:'var(--text-primary)',fontSize:14}} />
              <button type="submit" disabled={saving} style={{background:'var(--accent)',color:'#fff',border:'none',borderRadius:6,padding:'8px',fontSize:13,fontWeight:700,cursor:'pointer'}}>{saving ? 'Registering...' : 'Register Camera'}</button>
            </form>
          )}

          <div style={{display:'flex',flexDirection:'column',gap:6}}>
            {cameras.map(c => {
              // Health badge: a camera flagged active is only truly healthy if
              // it has phoned home recently. last_seen_at is written by
              // camera-snapshot on every accepted POST. A disabled camera shows
              // a flat "Disabled"; an active one with no/old heartbeat surfaces
              // the brownout (solar/RUT) so dead cameras stop showing green.
              const seenMs = c.last_seen_at ? new Date(c.last_seen_at).getTime() : null;
              const ageMin = seenMs ? (nowTick - seenMs) / 60000 : null;
              let badge;
              if (!c.active) {
                badge = { label: 'Disabled', color: '#ef4444', bg: 'rgba(239,68,68,.12)' };
              } else if (ageMin == null) {
                badge = { label: 'No heartbeat', color: '#ef4444', bg: 'rgba(239,68,68,.12)' };
              } else if (ageMin > 60) {
                badge = { label: 'Stale', color: '#ef4444', bg: 'rgba(239,68,68,.12)' };
              } else if (ageMin > 15) {
                badge = { label: 'Delayed', color: 'var(--accent-text)', bg: 'var(--accent-tint)' };
              } else {
                badge = { label: 'Active', color: '#4ade80', bg: 'rgba(74,222,128,.12)' };
              }
              return (
              <div key={c.id} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:8,padding:'10px 12px'}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                  <div style={{fontWeight:700,fontSize:14,color:'var(--text-primary)'}}>{c.name}</div>
                  <div style={{display:'flex',gap:6,alignItems:'center'}}>
                    <span style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:6,background:badge.bg,color:badge.color}}>{badge.label}</span>
                    <button onClick={async () => { if (!confirm('Remove camera "' + c.name + '"?')) return; try { await db.removeALPRCamera(c.id); const cams = await db.getALPRCameras(propertyId); setCameras(cams); } catch (err) { addToast('Failed to remove camera. ' + (err.message || ''), 'error'); } }} style={{background:'rgba(239,68,68,.1)',color:'#ef4444',border:'1px solid rgba(239,68,68,.3)',borderRadius:6,padding:'2px 8px',fontSize:10,fontWeight:700,cursor:'pointer'}}>Remove</button>
                  </div>
                </div>
                {c.location_description && <div style={{fontSize:12,color:'var(--text-muted)',marginTop:2}}>{c.location_description}</div>}
                {c.last_seen_at
                  ? <div style={{fontSize:11,color:'var(--text-faint)',marginTop:2}}>Last seen: {new Date(c.last_seen_at).toLocaleString()}</div>
                  : c.active && <div style={{fontSize:11,color:'#ef4444',marginTop:2}}>No heartbeat received yet</div>}
              </div>
              );
            })}
            {cameras.length === 0 && <div className="pd-empty">No cameras registered</div>}
          </div>
        </>
  );
  const stuckEl = (
        <>
          <div className="pd-section-head">
            <div style={{display:'flex',alignItems:'baseline',gap:8}}>
              <span className="pd-section-title">Stuck Tows</span>
              <span className="pd-section-count">{ppPage ? stuckList.length : stuckDispatch.length}</span>
            </div>
            <div className="pd-section-meta" style={{color:'#f87171'}}>Dispatch failed — partner not notified</div>
          </div>
          <div style={{display:'flex',flexDirection:'column',gap:6,marginBottom:16}}>
            {(ppPage ? stuckList : stuckDispatch.slice(0, 25)).map(v => {
              const ev = Array.isArray(v.plate_events) ? v.plate_events[0] : v.plate_events;
              const camName = ev?.alpr_cameras?.name;
              return (
                <div key={v.id} data-plate={ppPage ? v.plate_text : undefined} style={{background:'var(--bg-card)',border:'1px solid rgba(248,113,113,.3)',borderRadius:8,padding:'10px 12px',display:'flex',alignItems:'center',gap:12}}>
                  {ev?.image_url && <img src={ev.image_url} alt="plate" loading="lazy" style={{width:60,height:46,objectFit:'cover',borderRadius:6,border:'1px solid var(--border-subtle)',flexShrink:0}} />}
                  <div style={{minWidth:0,flex:1}}>
                    <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                      <span style={{fontFamily:"'Courier New',monospace",background:'var(--bg-card)',color:'var(--text-primary)',border:'1.5px solid var(--border)',fontWeight:800,letterSpacing:'.08em',fontSize:13,padding:'3px 9px',borderRadius:4}}>{v.plate_text}</span>
                      <span style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:'rgba(248,113,113,.12)',color:'#f87171',border:'1px solid rgba(248,113,113,.4)'}}>Dispatch failed</span>
                      {typeof v.dispatch_attempts === 'number' && <span style={{fontSize:11,color:'var(--text-faint)'}}>{v.dispatch_attempts} attempts</span>}
                    </div>
                    <div style={{fontSize:11,color:'var(--text-muted)',marginTop:3}}>
                      {camName && !ppPage ? camName + ' · ' : ''}{new Date(v.created_at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}
                    </div>
                    {v.last_dispatch_error && <div style={{fontSize:10,color:'var(--text-faint)',marginTop:2,fontStyle:'italic',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{v.last_dispatch_error}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        </>
  );
  const reviewEl = (() => {
        const reviewable = ppPage ? reviewList : events.filter(e => ['low_confidence','review_needed','camera_suspended','overstay'].includes(e.match_status));
        if (reviewable.length === 0) return null;
        const statusLabel = {
          low_confidence:      { label: 'Low confidence', color: 'var(--accent-text)' },
          review_needed:       { label: 'Ambiguous match', color: 'var(--accent-text)' },
          camera_suspended:    { label: 'Camera suspended', color: '#f87171' },
          overstay:            { label: 'Overstay', color: '#f87171' },
          partner_truck:       { label: 'Partner truck', color: '#4ade80' },
          visitor_pass_fuzzy:  { label: 'Pass (fuzzy)', color: '#4ade80' },
        };
        return (
          <>
            <div className="pd-section-head">
              <div style={{display:'flex',alignItems:'baseline',gap:8}}>
                <span className="pd-section-title">Needs Review</span>
                <span className="pd-section-count">{reviewable.length}</span>
              </div>
              <div className="pd-section-meta" style={{color:'var(--accent-text)'}}>No enforcement until cleared</div>
            </div>
            <div style={{display:'flex',flexDirection:'column',gap:6,marginBottom:16}}>
              {(ppPage ? reviewable : reviewable.slice(0, 10)).map(ev => {
                const cam = cameraById[ev.camera_id];
                const conf = typeof ev.confidence === 'number' ? Math.round(ev.confidence * (ev.confidence <= 1 ? 100 : 1)) : null;
                const s0 = statusLabel[ev.match_status] || { label: ev.match_status, color: 'var(--text-faint)' };
                // The simplified page and LotLogic's screen never name a camera (decision 2026-11-30).
                const s = ppPage ? { ...s0, label: reviewLabel(ev.match_status) } : s0;
                return (
                  <div key={ev.id} data-plate={ppPage ? ev.plate_text : undefined} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:8,padding:'10px 12px',display:'flex',alignItems:'center',gap:12}}>
                    {ev.image_url && <img src={ev.image_url} alt="plate" loading="lazy" style={{width:60,height:46,objectFit:'cover',borderRadius:6,border:'1px solid var(--border-subtle)',flexShrink:0}} />}
                    <div style={{minWidth:0,flex:1}}>
                      <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                        <span style={{fontFamily:"'Courier New',monospace",background:'var(--bg-card)',color:'var(--text-primary)',border:'1.5px solid var(--border)',fontWeight:800,letterSpacing:'.08em',fontSize:13,padding:'3px 9px',borderRadius:4}}>{ev.plate_text}</span>
                        <span style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:`${s.color}20`,color:s.color,border:`1px solid ${s.color}40`}}>{s.label}</span>
                        {conf != null && <span style={{fontSize:11,color:'var(--text-faint)'}}>{conf}%</span>}
                      </div>
                      <div style={{fontSize:11,color:'var(--text-muted)',marginTop:3}}>
                        {ppPage ? 'Seen' : (cam ? cam.name : 'Camera') + ' ·'} {new Date(ev.created_at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}
                      </div>
                      {ev.match_reason && <div style={{fontSize:10,color:'var(--text-faint)',marginTop:2,fontStyle:'italic'}}>{ev.match_reason}</div>}
                    </div>
                    <div style={{display:'flex',gap:6,flexShrink:0}}>
                      <button
                        onClick={async () => {
                          try {
                            const fd = new FormData();
                            fd.append('reason', 'operator review');
                            await apiFetch(`/alpr/events/${ev.id}/dismiss`, { method: 'POST', body: fd });
                            addToast('Event dismissed', 'success');
                            refreshEvents();
                          } catch (err) { addToast('Dismiss failed: ' + (err.message || ''), 'error'); }
                        }}
                        style={{background:'rgba(148,163,184,.12)',color:'var(--text-muted)',border:'1px solid var(--border)',borderRadius:6,padding:'4px 10px',fontSize:11,fontWeight:700,cursor:'pointer'}}>Dismiss</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        );
  })();
  const passesUpsellEl = (

        // Portal-only (spec §5.6): this property has never had a pass flow
        // switched on, so there is no roster to show — the chip itself
        // read as locked "Visitor passes" above. Same upsell card the locked
        // "QR codes" and "Cameras" chips render.
        // LotLogic's screen says "parking pass" only: the place's own name, not the chip's "Visitor passes".
        <UpsellPanel feature="passes" propertyName={property.name} propertyId={propertyId} title={lotlogic ? 'Parking passes' : undefined} />

  );
  const permitsEl = (

        // Apartment permit registry (M3): pending approval queue + resident /
        // guest rosters with doc viewing, approve/reject, extend, void.
        <ErrorBoundary label="apartment permits">
          <ApartmentPermits
            property={property}
            /* "Request tow" only where the composer it opens will render: the
               office (admin / manager) places requests; a viewer or the tow
               company gets no such button. Same role rule RequestsSection
               applies to its composer. */
            onRequestTow={canRequestTow ? requestTow : undefined}
            /* LotLogic's screen: the place is already titled "Parking passes". */
            title={managerOnly ? 'Registrations' : lotlogic ? 'Approval queue' : simple ? 'Parking passes' : undefined}
            onRows={ppPage ? feeds.takePermitRows : undefined}
            pollMs={ppPage ? 60000 : 0}
            /* The office (admin / manager) and LotLogic: give, edit, add a
               vehicle, remove and restore any pass (owner, 2026-12-03). */
            officeControls={officePassControl}
          />
        </ErrorBoundary>

  );

  // The places both pp-driven pages share (the simplified page's Parking
  // passes and History tabs and its More / Settings places; LotLogic's More
  // places), one copy each. Settings has no camera setup on either: on the
  // simplified page it only ever had a tow company or View as Partner since
  // LotLogic's screen took the platform admins, and LotLogic's screen has no
  // cameras anywhere (Gabe, 2026-11-30: "dont want cameras on there").
  const placePanel = (place) => {
    switch (place) {
      case 'passes': return (
        <>
          <React.Fragment key={passesKey}>{features?.passes === false ? passesUpsellEl : permitsEl}</React.Fragment>
          {isOwner && !isPartner && (
            <details className="ot-card pp-plates" open={platesOpen} onToggle={(e) => setPlatesOpen(e.currentTarget.open)} data-testid="pp-plates">
              <summary className="pp-plates-sum">Plate list <span className="pp-plates-n">{plates.length}</span><span className="pp-plates-hint">every long-term plate on file, with Approve, Remove and + Add</span></summary>
              <div className="pp-plates-body">
                {platesHeadEl}
                {showAddPlate && <div id="pp-add-plate">{addPlateFormEl}</div>}
                {platesListEl}
              </div>
            </details>
          )}
        </>
      );
      case 'history': return (
        <>
          <SubSwitch label="Show" items={historyViewsFor(ppRole)} value={pp.sub} onChange={(sub) => goPp({ view: 'history', sub })} />
          {pp.sub === 'visits' ? (
            <ErrorBoundary label="traffic">
              <React.Suspense fallback={<SkeletonCards />}>
                <TrafficTab propertyId={propertyId} propertyName={property.name || ''} cameraFree />
              </React.Suspense>
            </ErrorBoundary>
          ) : <HistoryList rows={historyRows} />}
        </>
      );
      case 'requests': return requestsEl;
      case 'review': return reviewEl || <p className="ot-empty pp-empty">No plate reads waiting to be checked.</p>;
      case 'stuck': return stuckDispatch.length > 0 ? stuckEl : <p className="ot-empty pp-empty">Every tow notice reached the tow company.</p>;
      case 'settings': return (
        <>
          {settingsFormEl}
          {/* A strip mall takes no parking passes, so it has no QR codes. */}
          {isOwner && property.qr_code_id && !stripMall && qrTilesEl}
          {isOwner && features?.qr === false && <UpsellPanel feature="qr" propertyName={property.name} propertyId={propertyId} />}
        </>
      );
      // LotLogic's screen only: the Enforcement tab's sending side, for this property alone.
      case 'boots': return lotlogic ? (
        <ErrorBoundary label="boot requests">
          <React.Suspense fallback={<SkeletonCards />}>
            <BootRequestsSection properties={[property]} cameraFree remember={false} />
          </React.Suspense>
        </ErrorBoundary>
      ) : null;
      // A strip mall's do-not-tow list, where the others have Parking passes.
      case 'dnt': return lotlogic && stripMall ? (
        <ErrorBoundary label="do-not-tow list">
          <DoNotTowList propertyId={propertyId} />
        </ErrorBoundary>
      ) : null;
      case 'cameras': return lotlogic ? (
        <ErrorBoundary label="live cameras">
          <React.Suspense fallback={<SkeletonCards />}>
            <LiveCameras propertyId={propertyId} />
            <CameraMotion propertyId={propertyId} />
          </React.Suspense>
        </ErrorBoundary>
      ) : null;
      default: return null;
    }
  };

  // The office's header: the property, "address · Towing by …", the
  // enforcement status Today reports (`withStatus`: only while Today shows),
  // then `tools` (the office's More and its Today | Vehicles switch, or
  // LotLogic's). One copy for the office and LotLogic's screen.
  const officeHeadEl = (withStatus, tools) => (
        <div className="ot-head">
          <div className="ot-head-id">
            <h1 className="ot-head-name">{property.name}</h1>
            {/* The address, then the tow company. No name known: no "Towing by"
                ("Towing by your tow company" says nothing). */}
            {(property.address || displayPartnerName(property.partner_name || property.tow_company_name)) && (
              <div className="ot-head-sub">
                {[
                  property.address || null,
                  displayPartnerName(property.partner_name || property.tow_company_name) ? `Towing by ${towPartnerName(property, user)}` : null,
                ].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>
          {withStatus && enfStatus && (
            <span className={`ot-enf is-${enfStatus.key}`} role="status" data-testid="enforcement-status">
              <span className="ot-enf-dot" aria-hidden="true" />{enfStatus.text}
            </span>
          )}
          <div className="ot-head-tools">{tools}</div>
        </div>
  );

  // ── LotLogic's screen (a platform admin at an apartment, `pageModeFor` 'lotlogic') ──
  // Gabe, 2026-11-30: "I want the office redesign for our side as well" →
  // "Office screen is our page". The office's Today | Vehicles (tiles, Needs
  // an answer, the photo cards, the viewer, the actions), with LotLogic's
  // places behind More beside the switch: Settings (rules and QR codes, no
  // camera setup), Requests,
  // Parking passes, History and Request enforcement. No camera tile, count,
  // name or status anywhere on it ("dont want cameras on there"). The app's
  // own header, nav and bottom bar stay (App.jsx officeMode is false here).
  // docs/property-page.md and docs/office-screen.md.
  if (lotlogic) {
    const onVehicles = pp.view === 'vehicles';
    const moreItems = moreItemsFor(ppRole).map(i => ({
      ...i,
      count: i.id === 'requests' ? (feeds.requests?.length || 0) : i.id === 'review' ? reviewList.length : i.id === 'stuck' ? stuckList.length : 0,
    }));
    const atPlace = moreItems.some(i => i.id === pp.view);
    // Before the property's place is resolved (the first draw), Today.
    const onToday = !onVehicles && !atPlace;
    const backToTab = () => goPpFocused({ view: LOTLOGIC_TABS.includes(lastTabRef.current) ? lastTabRef.current : 'today' });
    return (
      <div className="page-enter pp-office" ref={pageRef} data-testid="property-office-admin">
        {onBack && <button onClick={onBack} style={{background:'none',border:'none',color: 'var(--accent-text)',fontSize:13,fontWeight:700,cursor:'pointer',padding:0,marginBottom:12}}>← {backLabel}</button>}
        {officeHeadEl(onToday, <>
          <MoreMenu items={moreItems} onPick={(id) => goPpFocused({ view: id })} className="ot-more" />
          {/* A strip mall's live cameras, one tap from the header (owner, 2026-12-15: "add the cameras button"). */}
          {hasCams && (
            <button type="button" className="pq-btn ot-more ot-cams" aria-pressed={pp.view === 'cameras'}
              onClick={() => (pp.view === 'cameras' ? backToTab() : goPpFocused({ view: 'cameras' }))} data-testid="pp-cameras-btn">
              Cameras
            </button>
          )}
          <div className="pq-segments ot-switch" role="group" aria-label="Show">
            {[['today', 'Today'], ['vehicles', 'On Property']].map(([id, label]) => (
              <button
                key={id}
                id={`pp-tab-${id}`}
                type="button"
                className="pq-segment"
                aria-pressed={id === 'today' ? onToday : onVehicles}
                onClick={() => goPp({ view: id })}
              >{tabLabel(id, label)}</button>
            ))}
          </div>
        </>)}
        {onToday && (
          <ErrorBoundary label="today">
            <OfficeToday
              property={property}
              cameras={ppCameras}
              audience="lotlogic"
              day={officeDay}
              picked={pickedCar}
              onPick={pickCar}
              onStatus={setEnfStatus}
              onOpenOnProperty={() => goPp({ view: 'vehicles' })}
              onHold={(plate) => composeFromToday('hold', plate || '')}
              onTow={(plate) => composeFromToday('tow', plate)}
              onAskPhoto={askPhoto}
              onRequestTow={requestTow}
              onOpenPass={openPass}
              onOpenRequests={() => goPpFocused({ view: 'requests' })}
            />
          </ErrorBoundary>
        )}
        {onVehicles && (
          <ErrorBoundary label="vehicles">
            <OfficeOnProperty
              day={officeDay}
              now={nowTick}
              property={property}
              cameras={ppCameras}
              onSeeOtherBoot={() => goPp({ view: 'today' })}
              audience="lotlogic"
              sun={officeSun}
              picked={pickedCar}
              onPick={pickCar}
              canRequest={canRequestTow}
              canManage
              onOpenPass={openPass}
              onRequestTow={canRequestTow ? requestTow : undefined}
              onHold={canRequestTow ? (plate) => composeFromToday('hold', plate) : undefined}
              onAskPhoto={canRequestTow ? askPhoto : undefined}
              noCameraList={(
                <ApartmentPermits
                  property={property}
                  title="Registered vehicles"
                  initialSegment="approved"
                  onRequestTow={canRequestTow ? requestTow : undefined}
                  officeControls={officePassControl}
                />
              )}
            />
          </ErrorBoundary>
        )}
        {atPlace && (
          <section id="pp-panel" className="pp-panel" role="region" aria-label={PLACE_TITLES[pp.view]} data-testid={`pp-panel-${pp.view}`}>
            <PlaceHead title={PLACE_TITLES[pp.view]} onBack={backToTab} />
            {placePanel(pp.view)}
          </section>
        )}
        {confirmRemove && (
          <ConfirmDialog
            title={`Remove the parking pass for ${confirmRemove.plate_text}?`}
            body="The car loses its pass the moment you confirm. If it is on the property it becomes towable."
            confirmLabel="Remove pass"
            confirmColor="#ef4444"
            onConfirm={() => { const id = confirmRemove.id; setConfirmRemove(null); handleRemovePlate(id); }}
            onCancel={() => setConfirmRemove(null)}
          />
        )}
      </div>
    );
  }

  // ── The simplified page (tow companies and View as Partner at an apartment) ──
  // Header and plate check, "Needs attention", then three tabs; every other
  // section moved into a tab, behind "More", or behind Settings
  // (docs/property-page.md has the table of where each one went).
  if (simple) {
    const tabView = TAB_IDS.includes(pp.view);
    const towName = displayPartnerName(property.partner_name || property.tow_company_name) ? towPartnerName(property, user) : '';
    const holds = (feeds.requests || []).filter(r => r?.kind === 'hold');
    const noCamera = ppCameras === false || feeds.presence?.has_cameras === false;
    const canAddPass = isPartner ? !impersonating : isOwner;
    const moreItems = moreItemsFor(ppRole).map(i => ({
      ...i,
      count: i.id === 'requests' ? (feeds.requests?.length || 0) : i.id === 'review' ? reviewList.length : i.id === 'stuck' ? stuckList.length : 0,
    }));
    const backToTab = () => goPpFocused({ view: TAB_IDS.includes(lastTabRef.current) ? lastTabRef.current : 'now' });
    const toPanel = () => requestAnimationFrame(() => {
      try { document.getElementById('pp-panel')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch { /* old browser */ }
    });
    const openAttention = (target) => {
      if (target?.nav) { onNavigate?.(target.nav); return; }
      if (target?.view === 'passes' && target.segment) {
        try {
          const { pathname, search, hash } = window.location;
          window.history.replaceState(window.history.state, '', `${pathname}${writeQueueQuery(search, { status: target.segment, q: target.q || '' })}${hash}`);
        } catch { /* history blocked: the queue still opens, unsearched */ }
        setPassesKey(k => k + 1);
      }
      // A place takes the focus; a tab (the cars, the queue) keeps it on the row's list.
      if (TAB_IDS.includes(allowedView(target, ppRole).view)) goPp(target);
      else goPpFocused(target);
      toPanel();
    };
    const addPass = () => {
      if (isPartner) { setRegisterOpen(true); return; }
      goPp({ view: 'passes' });
      setPlatesOpen(true);
      setShowAddPlate(true);
      requestAnimationFrame(() => {
        const el = document.getElementById('pp-add-plate');
        try { el?.scrollIntoView({ block: 'center' }); } catch { /* old browser */ }
        el?.querySelector('input')?.focus();
      });
    };
    const navGo = (to) => {
      if (to.back) { onBack?.(); return; }
      if (to.nav) { onNavigate?.(to.nav); return; }
      goPpFocused(to);
      toPanel();
    };

    let panel;
    if (pp.view === 'now') {
      panel = (
        <>
          <SubSwitch label="Show the cars as" items={nowViewsFor(ppRole)} value={pp.sub} onChange={(sub) => goPp({ view: 'now', sub })} />
          {pp.sub === 'cards' && (
            <NowCards
              presence={feeds.presence}
              failed={feeds.presenceFailed}
              onRetry={feeds.loadPresence}
              now={nowTick}
              filter={nowFilter}
              onFilter={setNowFilter}
              q={nowQ}
              onClearQ={() => setNowQ('')}
              noCamera={noCamera}
            />
          )}
          {pp.sub === 'list' && (isPartner ? (
            <ErrorBoundary label="live view">
              <React.Suspense fallback={<SkeletonCards />}>
                <LiveTab propertyId={propertyId} propertyName={property.name || ''} propertyAddress={property.address || ''} onOpenPass={openPass} onRequestTow={canRequestTow ? requestTow : undefined} cameraFree permits={feeds.permitsRaw} onPresence={feeds.takePresence} />
              </React.Suspense>
            </ErrorBoundary>
          ) : (
            <ErrorBoundary label="passes">
              <React.Suspense fallback={<SkeletonCards />}>
                <PassesTab
                  propertyId={propertyId}
                  propertyName={property.name || ''}
                  onOpenPass={openPass}
                  onRequestTow={canRequestTow ? requestTow : undefined}
                  onOpenRegistrations={() => goSection('log')}
                  noCameraList={isOwner ? (
                    <ApartmentPermits property={property} title="Registered vehicles" initialSegment="approved" onRequestTow={canRequestTow ? requestTow : undefined} />
                  ) : null}
                  cameraFree
                  permits={feeds.permitsRaw}
                  onPresence={feeds.takePresence}
                />
              </React.Suspense>
            </ErrorBoundary>
          ))}
          {pp.sub === 'lotstatus' && (
            <ErrorBoundary label="lot status">
              <LotStatusTab propertyId={propertyId} propertyName={property.name || ''} onOpenRow={openLotRow} />
            </ErrorBoundary>
          )}
        </>
      );
    } else if (pp.view === 'passes' || pp.view === 'history') {
      panel = placePanel(pp.view);
    } else if (['requests', 'review', 'stuck', 'settings'].includes(pp.view)) {
      panel = <><PlaceHead title={PLACE_TITLES[pp.view]} onBack={backToTab} />{placePanel(pp.view)}</>;
    }

    return (
      <div className="page-enter pp" ref={pageRef} data-testid="property-simple">
        {onBack && <button type="button" className="pp-backlink" onClick={onBack}>← {backLabel}</button>}
        {firstrun && !firstRunDismissed && isOwner && (
          <FirstRunCard property={property} partnerName={property.partner_name || property.tow_company_name} user={user} onDismiss={() => setFirstRunDismissed(true)} />
        )}
        <PropertyHeader
          property={property}
          line={headerLine({ address: property.address, towName, units: property.units })}
          status={enfStatusPp}
          onAdd={canAddPass ? addPass : null}
          onSettings={() => (pp.view === 'settings' ? backToTab() : goPpFocused({ view: 'settings' }))}
          settingsOpen={pp.view === 'settings'}
          presence={feeds.presence}
          permitsRows={feeds.permits}
          holds={holds}
          canRequest={canRequestTow}
          onTow={(plate) => composeFromToday('tow', plate)}
        />
        {tabView && (
          <AttentionList rows={attention} loading={feeds.permits === null && feeds.requests === null} onOpen={openAttention} />
        )}
        <PropertyTabs view={pp.view} onTab={(id) => goPp({ view: id })} moreItems={moreItems} onMore={(id) => { goPpFocused({ view: id }); toPanel(); }} />
        <section
          id="pp-panel"
          className="pp-panel"
          role={tabView ? 'tabpanel' : 'region'}
          aria-labelledby={tabView ? `pp-tab-${pp.view}` : undefined}
          aria-label={tabView ? undefined : PLACE_TITLES[pp.view]}
          data-testid={`pp-panel-${pp.view}`}
        >
          {panel}
        </section>
        {confirmRemove && (
          <ConfirmDialog
            title={`Remove the parking pass for ${confirmRemove.plate_text}?`}
            body="The car loses its pass the moment you confirm. If it is on the property it becomes towable."
            confirmLabel="Remove pass"
            confirmColor="#ef4444"
            onConfirm={() => { const id = confirmRemove.id; setConfirmRemove(null); handleRemovePlate(id); }}
            onCancel={() => setConfirmRemove(null)}
          />
        )}
        {registerOpen && <RegisterPassModal prop={property} onClose={() => { setRegisterOpen(false); passesChanged(); }} />}
        <PropertyBottomNav
          anchorRef={pageRef}
          canGoBack={!!onBack}
          appTabs={onNavigate ? appTabsList : []}
          current={pp.view === 'requests' ? 'requests' : 'properties'}
          badges={{ requests: requestsBadge, problems: problemsBadge }}
          onGo={navGo}
        />
      </div>
    );
  }

  return (
    <div className="page-enter">
      {/* A one-property office has no list to go back to (App.jsx officeSingle). */}
      {onBack && <button onClick={onBack} style={{background:'none',border:'none',color: 'var(--accent-text)',fontSize:13,fontWeight:700,cursor:'pointer',padding:0,marginBottom:12}}>← {backLabel}</button>}

      {officeHome ? (
        /* The office's header (spec 2026-11-16 Part 1): the property, its tow
           company, and the Today | On Property switch. More (Requests,
           Registrations, Settings) sits beside it on both tabs (spec
           2026-12-02 §5.2: Registrations are reached from More). */
        officeHeadEl(view === 'today', <>
          <button
            type="button"
            onClick={() => {
              if (moreOpen) { setMoreOpen(false); setShowSettings(false); setSectionFilter(homeTabRef.current); }
              else setMoreOpen(true);
            }}
            className="pq-btn ot-more"
            aria-expanded={moreOpen}
          >{moreOpen ? 'Close' : 'More'}</button>
          <div className="pq-segments ot-switch" role="group" aria-label="Show">
            {[['today', 'Today'], ['passes', 'On Property']].map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="pq-segment"
                aria-pressed={id === 'today' ? view === 'today' : view !== 'today'}
                onClick={() => { setMoreOpen(false); setShowSettings(false); setSectionFilter(id); }}
              >{tabLabel(id, label)}</button>
            ))}
          </div>
        </>)
      ) : (
      <div style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:12,padding:'16px',marginBottom:16}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:12}}>
          <div style={{minWidth:0,flex:1}}>
            <div style={{fontSize:18,fontWeight:800,color:'var(--text-primary)'}}>{property.name}</div>
            <div style={{fontSize:13,color:'var(--text-muted)',marginTop:2}}>{property.address || 'No address'}</div>
            {/* The property-type tag is for LotLogic and the tow company; the
                office knows what its own property is. */}
            {!managerOnly && <div style={{fontSize:10,fontWeight:700,letterSpacing:'.06em',textTransform:'uppercase',padding:'2px 7px',borderRadius:20,background:isTruckPlaza?'rgba(251,146,60,.12)':'rgba(96,165,250,.12)',color:isTruckPlaza?'#fb923c':'var(--info-ink)',border:isTruckPlaza?'1px solid rgba(251,146,60,.3)':'1px solid rgba(96,165,250,.3)',display:'inline-block',marginTop:6}}>{isTruckPlaza ? 'Truck Plaza' : 'Apartment'}</div>}
          </div>
          {managerOnly ? (
            <button
              onClick={() => {
                if (moreOpen) { setMoreOpen(false); setShowSettings(false); setSectionFilter('passes'); }
                else setMoreOpen(true);
              }}
              className="pd-share-btn"
              aria-expanded={moreOpen}
            >{moreOpen ? 'Close' : 'More'}</button>
          ) : (
            <button
              onClick={() => {
                setSettingsDraft(settingsBaseline(property));
                setShowSettings(!showSettings);
              }}
              className="pd-share-btn"
            >{showSettings ? 'Close' : 'Settings'}</button>
          )}
        </div>
      </div>
      )}

      {/* Top section filter — pick what's visible below. Sticks to the top of
          the property page. The office sees it only while "More" is open;
          Passes is its page. */}
      {(!managerOnly || moreOpen) && (
      <div data-testid="pd-section-chips" style={{
        position: 'sticky', top: 'calc(58px + env(safe-area-inset-top))', zIndex: 30,
        display: 'flex', gap: 6, flexWrap: 'wrap',
        padding: '10px 4px',
        background: 'var(--bg-page, var(--bg-card))',
        marginBottom: 12,
        borderBottom: '1px solid var(--border-subtle, transparent)',
      }}>
        {(() => {
          const chips = sectionChipsFor(property?.property_type, features, { isPartner: user?._role === 'partner', isAdmin: !!user?._platformAdmin, classic })
            .filter(c => !c.hidden);
          if (managerOnly) chips.push({ id: 'settings', label: 'Settings' });
          return chips.map(c => {
            const active = view === c.id;
            const locked = c.locked === true;
            return (
              <button key={c.id}
                onClick={() => {
                  if (c.id === 'settings') { setSettingsDraft(settingsBaseline(property)); setShowSettings(true); return; }
                  goSection(c.id);
                }}
                aria-describedby={locked ? lockedChipDescId : undefined}
                style={{
                  fontSize: 12, fontWeight: 800,
                  padding: '6px 12px', borderRadius: 999,
                  // Locked chips never take the active fill — `--accent` is
                  // the brand blue, and blue-on-muted-grey is nowhere
                  // near 4.5:1 (an axe scan on this exact chip caught it).
                  // They stay visually "just open", never "selected".
                  border: `1px solid ${(active && !locked) ? 'var(--accent)' : 'var(--border)'}`,
                  background: (active && !locked) ? 'var(--accent)' : 'var(--bg-card)',
                  // `--on-accent`, not #fff: the ink on the brand blue is
                  // 1.66:1 (the Requests chip is now the default active one).
                  color: locked ? 'var(--text-muted)' : (active ? 'var(--on-accent)' : 'var(--text-primary)'),
                  cursor: 'pointer',
                  letterSpacing: '.02em',
                  whiteSpace: 'nowrap',
                  transition: 'background .12s ease, border-color .12s ease',
                }}
              >{locked && <LockGlyph />}{c.label}</button>
            );
          });
        })()}
        {/* Visually hidden — the text every locked chip's aria-describedby
            points at (spec §5.6). One node, not one per chip. */}
        <span id={lockedChipDescId} style={{position:'absolute',width:1,height:1,padding:0,margin:-1,overflow:'hidden',clip:'rect(0,0,0,0)',whiteSpace:'nowrap'}}>Not included yet</span>
      </div>
      )}

      {/* The You're-in card (spec §3.4 step 5) — the signup landing only
          (`/app?property=…&section=requests&firstrun=1`), above the Requests
          section, dismissed on tap or once the email is confirmed. `firstrun`
          arrives as a prop through ALPRPropertiesPage from App.jsx's deep-link
          reader and is never persisted, so a refresh (which cleans the query)
          does not replay it. */}
      {firstrun && !firstRunDismissed && isOwner && property && (
        <FirstRunCard
          property={property}
          partnerName={property.partner_name || property.tow_company_name}
          user={user}
          onDismiss={() => setFirstRunDismissed(true)}
        />
      )}

      {/* Passes (Gabe, 2026-11-11): the office's home screen — residents on the
          property now on the left, visitors here on the right, each with its
          entry photo, the pass's time left or the countdown to register, and
          red when the office should act. The registration queue opens from
          its footer. Apartments only. */}
      {view === 'today' && officeHome && (
        <ErrorBoundary label="today">
          <OfficeToday
            property={property}
            cameras={features?.cameras ?? property?.features?.cameras}
            day={officeDay}
            picked={pickedCar}
            onPick={pickCar}
            onStatus={setEnfStatus}
            onOpenOnProperty={() => goSection('passes')}
            onHold={(plate) => composeFromToday('hold', plate || '')}
            onTow={(plate) => composeFromToday('tow', plate)}
            onAskPhoto={askPhoto}
            onRequestTow={requestTow}
            onOpenPass={openPass}
            onOpenRequests={() => goSection('requests')}
          />
        </ErrorBoundary>
      )}

      {/* On Property (spec 2026-12-02 §5, replaces Vehicles): who is here
          now on one shared clock, visitors first, with the same car panel as
          Today. The section id stays 'passes' so old links keep working.
          Every other role keeps the Passes screen below. */}
      {view === 'passes' && officeHome && (
        <ErrorBoundary label="vehicles">
          <OfficeOnProperty
            day={officeDay}
            now={nowTick}
            property={property}
            cameras={features?.cameras ?? property?.features?.cameras}
            onSeeOtherBoot={() => goSection('today')}
            sun={officeSun}
            picked={pickedCar}
            onPick={pickCar}
            canRequest={canRequestTow}
            canManage={canRequestTow}
            onOpenPass={openPass}
            onRequestTow={canRequestTow ? requestTow : undefined}
            onHold={canRequestTow ? (plate) => composeFromToday('hold', plate) : undefined}
            onAskPhoto={canRequestTow ? askPhoto : undefined}
            noCameraList={(
              <ApartmentPermits
                property={property}
                title="Registered vehicles"
                initialSegment="approved"
                onRequestTow={canRequestTow ? requestTow : undefined}
                officeControls={officePassControl}
              />
            )}
          />
        </ErrorBoundary>
      )}

      {view === 'passes' && !isTruckPlaza && !officeHome && (
        <ErrorBoundary label="passes">
          <React.Suspense fallback={<SkeletonCards />}>
            <PassesTab
              propertyId={propertyId}
              propertyName={property?.name || ''}
              onOpenPass={openPass}
              onRequestTow={canRequestTow ? requestTow : undefined}
              onOpenRegistrations={() => goSection('log')}
              // No camera (The Volaire until 2026-12-17): the property's
              // registered vehicles, the list the office's Today tile counts.
              // Owner sessions only (the office, an admin); never a partner.
              noCameraList={isOwner ? (
                <ApartmentPermits
                  property={property}
                  title="Registered vehicles"
                  initialSegment="approved"
                  onRequestTow={canRequestTow ? requestTow : undefined}
                />
              ) : null}
            />
          </React.Suspense>
        </ErrorBoundary>
      )}

      {/* Lot status (task F7): the state of the lot for the driver at the curb
          and the office at the desk. Apartments only; never under All. */}
      {view === 'lotstatus' && !isTruckPlaza && (
        <ErrorBoundary label="lot status">
          <LotStatusTab propertyId={propertyId} propertyName={property?.name || ''} onOpenRow={openLotRow} />
        </ErrorBoundary>
      )}

      {/* Live and Traffic (build plan F3, F5): who is on the property now and
          when people come. Apartments only; never under All; a partner
          session gets Live (no name/unit in its payload). "Request tow"
          hands the page the plate exactly as a pass does. */}
      {view === 'live' && !isTruckPlaza && (
        <ErrorBoundary label="live view">
          <React.Suspense fallback={<SkeletonCards />}>
            <LiveTab
              propertyId={propertyId}
              propertyName={property?.name || ''}
              propertyAddress={property?.address || ''}
              onOpenPass={openPass}
              onRequestTow={canRequestTow ? requestTow : undefined}
            />
          </React.Suspense>
        </ErrorBoundary>
      )}
      {view === 'traffic' && !isTruckPlaza && (
        <ErrorBoundary label="traffic">
          <React.Suspense fallback={<SkeletonCards />}>
            <TrafficTab propertyId={propertyId} propertyName={property?.name || ''} />
          </React.Suspense>
        </ErrorBoundary>
      )}

      {/* Requests — the portal's home (spec §5.2). Rendered before every
          camera/pass surface because it is the default section. */}
      {showSection('requests') && !isTruckPlaza && requestsEl}

      {showSettings && settingsFormEl}

      {/* Two QR codes — one for Temporary, one for Permanent. Owner-only.
          Partners don't share QR codes with drivers — that's the property
          owner's onboarding flow. */}
      {/* The office finds the QR codes in one place, Settings (Victor, 2026-11-12).
          A truck plaza has no office screen (no Passes, no Registrations), so a
          plaza manager keeps the tile on every section, as before. */}
      {isOwner && !requestsOnly && property.qr_code_id && (!managerOnly || isTruckPlaza || showSettings) && qrTilesEl}

      {/* Permanent Plates (Employees) — owner-only. Partners only need to
          see the truck parking log; the employee allowlist is internal
          property management. */}
      {showSection('plates') && isOwner && platesHeadEl}

      {isOwner && !requestsOnly && showAddPlate && addPlateFormEl}

      {/* The office reviews and lists approved passes in the Registrations
          queue (its Approved tab); this headerless list repeated it. A truck
          plaza has no Registrations queue, so its manager keeps the list. */}
      {isOwner && !requestsOnly && (!managerOnly || isTruckPlaza || showSection('plates')) && platesListEl}

      {/* ActivePassTracker was deleted — it duplicated what TruckParkingLog
          already does (search, status filters, tow/no-tow per row). Per the
          consolidation: search-first workflow is the right operator UX, and
          owners get the same data via the Parking Log. Image preview moved
          inline into Parking Log rows. */}

      {/* Parking Log — primary surface for both operators and owners. */}
      {showSection('log') && (isTruckPlaza ? (
        <>
          <div className="pd-section-head">
            <div style={{display:'flex',alignItems:'baseline',gap:8}}>
              <span className="pd-section-title">Parking Pass Log</span>
              <span className="pd-section-count">{passTotalCount.toLocaleString()}</span>
            </div>
            <div className="pd-section-meta">
              <span style={{width:6,height:6,borderRadius:'50%',background:'#4ade80',animation:'pulse-dot 1.5s infinite'}} />
              Live
            </div>
          </div>
          <ErrorBoundary label="truck parking log"><React.Suspense fallback={<SkeletonCards />}><TruckParkingLog propertyId={propertyId} propertyType={property?.property_type} payToParkEnabled={property?.pay_to_park_enabled === true} isOwner={isOwner} /></React.Suspense></ErrorBoundary>
        </>
      ) : features?.passes === false ? passesUpsellEl : permitsEl)}

      {/* History — permanent, all-time record of every registration (truck
          plazas). For the tow company / owner to audit everything, forever. */}
      {showSection('history') && isTruckPlaza && (
        <>
          <div className="pd-section-head">
            <div style={{display:'flex',alignItems:'baseline',gap:8}}>
              <span className="pd-section-title">History</span>
            </div>
            <div className="pd-section-meta">All registrations · all time</div>
          </div>
          <ErrorBoundary label="history"><React.Suspense fallback={<SkeletonCards />}><TruckParkingLog propertyId={propertyId} propertyType={property?.property_type} payToParkEnabled={property?.pay_to_park_enabled === true} isOwner={isOwner} mode="history" /></React.Suspense></ErrorBoundary>
        </>
      )}

      {/* QR codes — locked (spec §5.6) when this property has no QR code on
          file yet. Not role-gated: a partner may want to ask for this too. */}
      {showSection('qr') && features?.qr === false && (
        <UpsellPanel feature="qr" propertyName={property.name} propertyId={propertyId} />
      )}

      {/* Cameras — owner-only. Partners don't manage hardware. Locked (spec
          §5.6) renders the upsell instead; there is nothing to register. */}
      {showSection('cameras') && features?.cameras === false && (
        <UpsellPanel feature="cameras" propertyName={property.name} propertyId={propertyId} />
      )}
      {/* Cameras are installed and registered by LotLogic, not the office. */}
      {(showSettings || showSection('cameras')) && isOwner && !managerOnly && features?.cameras !== false && camerasEl}

      {/* SC211: Possible no parking pass — brand-v2 drill-down panel, inline within property detail */}
      {isTruckPlaza && showSection('noreg') && noRegViolations.length > 0 && (() => {
        const flaggedCount = noRegViolations.filter(r => r.status === 'flagged').length;
        return (
          <div style={{marginBottom:16}}>
            <div className="pd-section-head">
              <div style={{display:'flex',alignItems:'baseline',gap:6}}>
                <span className="pd-section-title">Possible no parking pass</span>
                {flaggedCount > 0 && <span className="nreg-badge-count">{flaggedCount} flagged</span>}
              </div>
              <div style={{display:'flex',gap:6,alignItems:'center'}}>
                {noRegSelectMode ? (
                  <>
                    <button
                      onClick={() => noRegSelected.size === noRegViolations.length
                        ? setNoRegSelected(new Set())
                        : setNoRegSelected(new Set(noRegViolations.map(r => r.id)))}
                      style={{fontSize:11,fontWeight:700,padding:'5px 10px',borderRadius:6,border:'1px solid var(--border)',background:'var(--bg-card)',color:'var(--text-primary)',cursor:'pointer'}}
                    >{noRegSelected.size === noRegViolations.length ? 'Clear' : 'Select all'}</button>
                    <button
                      onClick={() => { setNoRegSelectMode(false); setNoRegSelected(new Set()); }}
                      style={{fontSize:11,fontWeight:700,padding:'5px 10px',borderRadius:6,border:'1px solid var(--border)',background:'var(--bg-card)',color:'var(--text-muted)',cursor:'pointer'}}
                    >Cancel</button>
                  </>
                ) : (
                  <button
                    onClick={() => setNoRegSelectMode(true)}
                    style={{fontSize:11,fontWeight:700,padding:'5px 10px',borderRadius:6,border:'1px solid var(--border)',background:'var(--bg-card)',color:'var(--text-primary)',cursor:'pointer'}}
                  >Select</button>
                )}
              </div>
            </div>
            <div className="drill-paper">
              {noRegViolations.map(row => {
                const isActing = noRegActing === row.id;
                const anyActing = !!noRegActing;
                const isSelected = noRegSelected.has(row.id);
                const isExpanded = noRegExpanded.has(row.id);
                const strength = (row.presence_strength || '').toLowerCase();
                const stageClass = row.status === 'flagged' ? 'stage-flagged'
                  : row.status === 'pending' ? 'stage-pending'
                  : row.status === 'dismissed' ? 'stage-dismissed'
                  : 'stage-resolved';
                let graceLabel = null;
                if (row.status === 'pending' && row.grace_until) {
                  const minsLeft = Math.max(0, Math.ceil((new Date(row.grace_until) - Date.now()) / 60000));
                  graceLabel = minsLeft > 0 ? `In grace (${minsLeft} min left)` : 'Grace expired';
                }
                const evidence = Array.isArray(row.evidence) ? row.evidence : [];
                const bestConf = row.best_confidence;
                const sorted = evidence.slice().sort((a, b) => (b.confidence || 0) - (a.confidence || 0)).slice(0, 4);
                const bestIdx = sorted.findIndex(e => e.confidence === bestConf);
                const confPct = bestConf != null ? Math.round(bestConf * (bestConf <= 1 ? 100 : 1)) : null;
                const firstSeen = row.first_seen_at || row.created_at;
                const ageMins = firstSeen ? Math.round((Date.now() - new Date(firstSeen)) / 60000) : null;
                const excludeCams = evidence.map(e => e.camera_id).filter(Boolean);
                return (
                  <div
                    key={row.id}
                    className={`nr-row-paper ${stageClass}`}
                    onClick={() => {
                      if (noRegSelectMode) toggleNoRegSelect(row.id);
                      else toggleNoRegExpand(row.id);
                    }}
                    style={isSelected ? { outline: '2px solid #3b82f6', outlineOffset: 2, cursor: 'pointer' } : { cursor: 'pointer' }}
                  >
                    <div className="nr-row-top-paper">
                      <span className="plate-tag-paper">{(row.raw_plate || row.normalized_plate || '—').replace(/([A-Z0-9]{3})([A-Z0-9]+)/, '$1 $2')}</span>
                      <div className="nr-times-paper">
                        {noRegSelectMode && (
                          <span aria-hidden="true" style={{display:'inline-flex',alignItems:'center',justifyContent:'center',width:20,height:20,marginRight:6,borderRadius:4,border:`2px solid ${isSelected ? '#3b82f6' : '#94a3b8'}`,background:isSelected ? '#3b82f6' : 'transparent',color:'#fff',fontSize:12,fontWeight:900,lineHeight:1}}>{isSelected ? '✓' : ''}</span>
                        )}
                        {ageMins != null && <span className="age">{ageMins} min ago</span>}
                        {firstSeen && <span>First seen {fmtDateTime(firstSeen)}</span>}
                      </div>
                    </div>
                    <div className="nr-meta-paper">
                      {strength === 'lingered' ? <span className="badge lingered">Lingered</span> : strength === 'brief' ? <span className="badge">Brief</span> : null}
                      {row.status === 'flagged' && <span className="badge lingered">Flagged</span>}
                      {graceLabel && <span className="badge" style={{background:'var(--amber-bg-paper)',color:'var(--amber-paper)'}}>{graceLabel}</span>}
                      {confPct != null && <span>{confPct}% confidence</span>}
                      {row.last_seen_at && <span>Last seen {fmtDateTime(row.last_seen_at)}</span>}
                      {row.exit_seen_at && <span style={{color:'var(--green-paper)'}}>Exited {fmtDateTime(row.exit_seen_at)}</span>}
                    </div>
                    {sorted.length > 0 && (
                      <div className="nr-snaps-paper">
                        {sorted.map((ev, i) => (
                          <div
                            key={i}
                            className={`nr-snap-paper${bestIdx === i ? ' best' : ''}`}
                            role="button"
                            tabIndex={0}
                            onClick={e => { e.stopPropagation(); setNoRegSnapLightbox({ snaps: sorted, startIndex: i, plate: row.raw_plate || row.normalized_plate }); }}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setNoRegSnapLightbox({ snaps: sorted, startIndex: i, plate: row.raw_plate || row.normalized_plate }); } }}
                          >
                            {ev.url && <img src={ev.url} alt="evidence frame" loading="lazy" />}
                            <span className="snc">{ev.confidence != null ? Math.round(ev.confidence * (ev.confidence <= 1 ? 100 : 1)) + '%' : ''}</span>
                            {ev.taken_at && <span className="snt">{fmtDateTime(ev.taken_at)}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                    {isExpanded && firstSeen && (
                      <CrossCameraSightings
                        plate={row.raw_plate || row.normalized_plate}
                        propertyId={propertyId}
                        when={firstSeen}
                        excludeCameraIds={excludeCams}
                        fmtDateTime={fmtDateTime}
                      />
                    )}
                    <div className="nr-actions-paper" onClick={e => e.stopPropagation()}>
                      <button
                        className="btn-paper"
                        disabled={anyActing}
                        onClick={() => handleNoRegDismiss(row.id)}
                        style={{opacity: anyActing ? 0.6 : 1, cursor: anyActing ? 'wait' : 'pointer'}}
                      >{isActing ? '…' : 'Hide'}</button>
                    </div>
                  </div>
                );
              })}
            </div>
            {noRegSelectMode && noRegSelected.size > 0 && (
              <div style={{
                position:'fixed', bottom:80, right:16, zIndex:50,
                display:'flex',alignItems:'center',gap:10,
                padding:'10px 14px',borderRadius:999,
                background:'#dc2626',color:'#fff',
                boxShadow:'0 8px 28px rgba(220,38,38,.4)',
              }}>
                <span style={{fontSize:13,fontWeight:800}}>{noRegSelected.size} selected</span>
                <button
                  onClick={dismissSelectedNoReg}
                  disabled={noRegBatching}
                  style={{
                    fontSize:13,fontWeight:800,padding:'7px 14px',borderRadius:999,
                    border:'1px solid rgba(255,255,255,.4)',
                    background:noRegBatching ? 'rgba(255,255,255,.2)' : 'rgba(255,255,255,.95)',
                    color:noRegBatching ? '#fff' : '#dc2626',
                    cursor:noRegBatching ? 'wait' : 'pointer',
                  }}
                >{noRegBatching ? 'Dismissing…' : 'Dismiss selected'}</button>
              </div>
            )}
            {noRegSnapLightbox && (
              <SnapsLightbox
                snaps={noRegSnapLightbox.snaps}
                startIndex={noRegSnapLightbox.startIndex}
                plate={noRegSnapLightbox.plate}
                onClose={() => setNoRegSnapLightbox(null)}
              />
            )}
          </div>
        );
      })()}

      {/* Stuck Tows — overstay violations whose partner dispatch exhausted its
          retries (status='dispatch_failed'). Nobody was paged and nothing
          retries, so this is the only place they surface. Owner-only; read-only
          escalation queue. */}
      {isOwner && !requestsOnly && !showSettings && stuckDispatch.length > 0 && stuckEl}

      {/* Needs Review — match_status held for human decision before enforcement.
          Owner-only: partners don't approve flagged plate events. */}
      {isOwner && !requestsOnly && !showSettings && reviewEl}

      {/* In Lot Now / Plate Holds / Plate Detections — the classic office page
          (Stevenson's) only, as before 2026-11-11. Owner-only.
          Partners' single function is "who's signed in / allowed to be here" —
          that's the parking log above. Operational signals below are noise
          for them. */}
      {isOwner && !requestsOnly && !showSettings && classic && (
      <>
      <div className="pd-section-head">
        <div style={{display:'flex',alignItems:'baseline',gap:8}}>
          <span className="pd-section-title">In Lot Now</span>
          <span className="pd-section-count">{openSessions.length}</span>
        </div>
      </div>
      <div style={{display:'flex',flexDirection:'column',gap:6}}>
        {openSessions.length === 0 ? (
          <div className="pd-empty">Lot is empty</div>
        ) : openSessions.map(s => {
          const enteredMs = new Date(s.entered_at).getTime();
          const mins = Math.floor((nowTick - enteredMs) / 60000);
          const stateColor = s.state === 'registered' ? '#4ade80'
            : s.state === 'resident' ? '#60a5fa'
            : s.state === 'grace'    ? 'var(--accent-text)'
            : s.state === 'expired'  ? '#f87171'
            : 'var(--text-faint)';
          return (
            <div key={s.id} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:8,padding:'10px 12px',display:'flex',alignItems:'center',gap:12}}>
              <div style={{minWidth:0,flex:1}}>
                <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                  <span style={{fontFamily:"'Courier New',monospace",background:'var(--bg-card)',color:'var(--text-primary)',border:'1.5px solid var(--border)',fontWeight:800,letterSpacing:'.08em',fontSize:13,padding:'3px 9px',borderRadius:4}}>{s.plate_text}</span>
                  {(s.plate_text || '').startsWith('DOT-') && (
                    <span title="No license plate visible — read via USDOT OCR" style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:'#1d4ed820',color:'#60a5fa',border:'1px solid #3b82f640'}}>USDOT</span>
                  )}
                  {(s.plate_text || '').startsWith('MC-') && (
                    <span title="Matched by Motor Carrier number, not plate" style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:'#1d4ed820',color:'#60a5fa',border:'1px solid #3b82f640'}}>MC#</span>
                  )}
                  <span style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:`${stateColor}20`,color:stateColor,border:`1px solid ${stateColor}40`}}>{(s.state || 'unknown').replace('_',' ')}</span>
                  {s.vehicle_type && <span style={{fontSize:11,color:'var(--text-muted)'}}>{s.vehicle_type}</span>}
                </div>
                <div style={{fontSize:11,color:'var(--text-muted)',marginTop:3}}>
                  Here {mins}m · entered {new Date(s.entered_at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}
                  {s.last_detected_at && s.last_detected_at !== s.entered_at && (
                    <> · last seen {Math.max(0, Math.floor((nowTick - new Date(s.last_detected_at).getTime()) / 60000))}m ago</>
                  )}
                </div>
                {s.exit_hinted_at && (
                  <div style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',marginTop:4,color:'#fb923c'}}>
                    Closing soon · exit inferred {Math.max(0, Math.floor((nowTick - new Date(s.exit_hinted_at).getTime()) / 60000))}m ago
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Plate Holds */}
      <div className="pd-section-head">
        <div style={{display:'flex',alignItems:'baseline',gap:8}}>
          <span className="pd-section-title">24-Hour Holds</span>
          <span className="pd-section-count">{activeHolds.length}</span>
        </div>
      </div>
      <div style={{display:'flex',flexDirection:'column',gap:6}}>
        {activeHolds.length === 0 ? (
          <div className="pd-empty">No active holds</div>
        ) : activeHolds.map(h => {
          const untilMs = new Date(h.hold_until).getTime();
          const remaining = Math.max(0, Math.floor((untilMs - nowTick) / 60000));
          return (
            <div key={h.id} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:8,padding:'10px 12px',display:'flex',alignItems:'center',gap:12}}>
              <div style={{minWidth:0,flex:1}}>
                <span style={{fontFamily:"'Courier New',monospace",background:'#fee2e2',color:'#7f1d1d',border:'1.5px solid #f87171',fontWeight:800,letterSpacing:'.08em',fontSize:13,padding:'3px 9px',borderRadius:4}}>{h.normalized_plate}</span>
                <span style={{fontSize:11,color:'var(--text-muted)',marginLeft:8}}>
                  held {new Date(h.held_at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})} · {remaining}m left · reason: {h.reason}
                </span>
              </div>
              <button
                onClick={async () => {
                  if (!confirm(`Release the 24h hold on ${h.normalized_plate}?`)) return;
                  try {
                    await db.releasePlateHold(h.id);
                    addToast({ kind:'success', text:`Hold released for ${h.normalized_plate}` });
                    refreshSessions();
                  } catch (err) {
                    addToast({ kind:'error', text:`Release failed: ${err.message}` });
                  }
                }}
                style={{background:'#1f2937',color:'#f9fafb',border:'1px solid #374151',borderRadius:6,padding:'5px 10px',fontSize:11,cursor:'pointer'}}
              >Release</button>
            </div>
          );
        })}
      </div>

      {/* Recent plate detections (live ALPR feed) */}
      <div className="pd-section-head">
        <div style={{display:'flex',alignItems:'baseline',gap:8}}>
          <span className="pd-section-title">Plate Detections</span>
          <span className="pd-section-count">{events.length}</span>
        </div>
        <div className="pd-section-meta" style={{display:'flex',alignItems:'center',gap:10}}>
          <button onClick={() => setGroupBySession(g => !g)}
            title={groupBySession ? 'Showing one row per vehicle visit. Click to see every individual frame.' : 'Showing every individual frame. Click to collapse same-vehicle frames into one row.'}
            style={{
              fontSize:10, fontWeight:700, padding:'3px 9px', borderRadius:14,
              background: groupBySession ? 'rgba(59,130,246,.18)' : 'transparent',
              color: groupBySession ? '#60a5fa' : 'var(--text-muted)',
              border: groupBySession ? '1px solid #3b82f655' : '1px solid var(--border)',
              cursor:'pointer', textTransform:'uppercase', letterSpacing:'.05em',
            }}>
            {groupBySession ? '◉ Grouped' : '○ Group by vehicle'}
          </button>
          <span style={{display:'flex',alignItems:'center',gap:4}}>
            <span style={{width:6,height:6,borderRadius:'50%',background:'#4ade80',animation:'pulse-dot 1.5s infinite'}} />
            Live
          </span>
        </div>
      </div>
      <div style={{display:'flex',flexDirection:'column',gap:6}}>
        {events.length === 0 ? (
          <div className="pd-empty">No plate detections yet</div>
        ) : (() => {
          // When groupBySession is on, collapse all events sharing a session_id
          // into a single representative row (the most recent confirmed-plate
          // event in the session, or the most recent overall if none was a
          // confirmed match). Show a "+N more" badge so the operator knows
          // how many frames are hidden. Click to expand inline.
          let displayRows;
          if (groupBySession) {
            // Frames with no session (stray reads, paired-read rows) still
            // belong to one physical car when they are seconds apart on one
            // camera with a similar plate: bundle them so a six-frame burst
            // is one row, the same way the plaza log does.
            const strayKey = new Map();
            for (const b of bundleVehicleEvents(events.filter(e => !e.session_id))) {
              for (const id of b._bundle.plate_event_ids) strayKey.set(id, b.id);
            }
            const groups = new Map();
            for (const ev of events) {
              const key = ev.session_id || strayKey.get(ev.id) || ev.id;
              if (!groups.has(key)) groups.set(key, []);
              groups.get(key).push(ev);
            }
            displayRows = Array.from(groups.values()).map(grp => {
              // Pick representative: prefer the highest-confidence non-suppressed
              // event (the canonical PR read), fall back to the most recent.
              const canonical = grp
                .filter(e => e.match_status !== 'dedup_suppressed')
                .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0]
                || grp.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
              const groupCount = grp.length;
              return { ...canonical, _groupCount: groupCount, _groupAll: grp };
            }).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
          } else {
            displayRows = events;
          }
          return displayRows.map(ev => {
          const cam = cameraById[ev.camera_id];
          const conf = typeof ev.confidence === 'number' ? Math.round(ev.confidence * (ev.confidence <= 1 ? 100 : 1)) : null;
          const evType = ev.event_type || 'patrol';
          const evColor = evType === 'entry' ? '#4ade80' : (evType === 'exit' ? '#f59e0b' : '#60a5fa');
          const statusColor = ['matched','resident','visitor_pass','self_registered','visitor_pass_fuzzy','partner_truck'].includes(ev.match_status) ? '#4ade80'
            : ['low_confidence','review_needed','camera_suspended','grace_window','pending','overstay'].includes(ev.match_status) ? 'var(--accent-text)'
            : ev.match_status === 'unmatched' ? '#f87171'
            : ev.match_status === 'dedup_suppressed' ? '#94a3b8'
            : 'var(--text-faint)';
          return (
            <div key={ev.id} style={{background:'var(--bg-card)',border:'1px solid var(--border)',borderRadius:8,padding:'10px 12px',display:'flex',alignItems:'center',gap:12}}>
              {ev.image_url && (
                <img src={ev.image_url} alt="plate" loading="lazy"
                  style={{width:52,height:40,objectFit:'cover',borderRadius:6,border:'1px solid var(--border-subtle)',flexShrink:0,background:'var(--bg-inset)'}} />
              )}
              <div style={{minWidth:0,flex:1}}>
                <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                  <span style={{fontFamily:"'Courier New',monospace",background:'var(--bg-card)',color:'var(--text-primary)',border:'1.5px solid var(--border)',fontWeight:800,letterSpacing:'.08em',fontSize:13,padding:'3px 9px',borderRadius:4}}>{ev.plate_text}</span>
                  {(ev.plate_text || '').startsWith('DOT-') && (
                    <span title="No license plate visible — read via USDOT OCR (ParkPow)" style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:'#1d4ed820',color:'#60a5fa',border:'1px solid #3b82f640'}}>USDOT</span>
                  )}
                  {(ev.plate_text || '').startsWith('MC-') && (
                    <span title="Matched by Motor Carrier number" style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:'#1d4ed820',color:'#60a5fa',border:'1px solid #3b82f640'}}>MC#</span>
                  )}
                  <span style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:`${evColor}20`,color:evColor,border:`1px solid ${evColor}40`}}>{evType}</span>
                  {ev.match_status && (
                    <span title={ev.match_reason || ev.match_status} style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:`${statusColor}18`,color:statusColor,border:`1px solid ${statusColor}40`}}>{ev.match_status.replace(/_/g, ' ')}</span>
                  )}
                  {ev.plate_sessions?.state && (
                    <span style={{fontSize:10,fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',padding:'3px 8px',borderRadius:20,background:'#1f293720',color:'#9ca3af',border:'1px solid #37415140'}}>session: {ev.plate_sessions.state.replace('_',' ')}</span>
                  )}
                  {ev._groupCount > 1 && (
                    <span title="Same-vehicle frames collapsed; click 'Group by vehicle' off to see all"
                      style={{fontSize:10,fontWeight:700,padding:'3px 8px',borderRadius:20,background:'rgba(59,130,246,.18)',color:'#60a5fa',border:'1px solid #3b82f655'}}>
                      +{ev._groupCount - 1} more frame{ev._groupCount > 2 ? 's' : ''}
                    </span>
                  )}
                  {conf != null && <span style={{fontSize:11,color:'var(--text-faint)'}}>{conf}%</span>}
                </div>
                <div style={{fontSize:11,color:'var(--text-muted)',marginTop:3,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
                  {cam ? cam.name : 'Camera'}{cam?.location_description ? ` · ${cam.location_description}` : ''} · {new Date(ev.created_at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}
                </div>
              </div>
            </div>
          );
        });
        })()}
      </div>
      </>
      )}

      {confirmRemove && (
        <ConfirmDialog
          title={`Remove the parking pass for ${confirmRemove.plate_text}?`}
          body="The car loses its pass the moment you confirm. If it is on the property it becomes towable."
          confirmLabel="Remove pass"
          confirmColor="#ef4444"
          onConfirm={() => { const id = confirmRemove.id; setConfirmRemove(null); handleRemovePlate(id); }}
          onCancel={() => setConfirmRemove(null)}
        />
      )}
    </div>
  );
}

export default ALPRPropertyDetailPage;
