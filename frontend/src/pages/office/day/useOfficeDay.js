import { useCallback, useEffect, useRef, useState } from 'react';
import { getPermits, getPresence, listBootRequests, listRequests } from '../../../lib/requestsApi.js';

// ── One loader for Today and On Property (spec 2026-12-02 §1, §5) ──
//
// The office's two tabs read the same things, so the page holds them once
// and switching tabs never reads again: who is here and who left
// (`/apartment/passes/presence`, every 30 s while the page is visible, never
// at a property with no camera), the boot requests in every status (the
// waiting ones for the banner and the panel, the answered ones for a car's
// story; a first read that fails hides boot words quietly, a later failure
// keeps the last list), the open requests (holds, tows, photos) and the
// registrations (`/apartment/passes/permits`, for the panel's documents and
// the extend / void sheets). `refresh()` reads everything again (after an
// action); each failure keeps what was shown.

const PRESENCE_MS = 30000;
const SLOW_MS = 60000;
const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

export function useOfficeDay(propertyId, { enabled = true, cameras } = {}) {
  const on = enabled && !!propertyId;
  const [presence, setPresence] = useState(null);
  const [presenceFailed, setPresenceFailed] = useState(false);
  const [presenceLoading, setPresenceLoading] = useState(false);
  const [boots, setBoots] = useState(null);
  const [requests, setRequests] = useState(null);
  const [permits, setPermits] = useState(null);
  const seq = useRef({ presence: 0, boots: 0, requests: 0, permits: 0 });
  const bootsLoaded = useRef(false);
  const lastPresence = useRef(0);

  const loadPresence = useCallback(async () => {
    if (!on || cameras === false) return;
    const mine = ++seq.current.presence;
    lastPresence.current = Date.now();
    setPresenceLoading(true);
    try {
      const out = await getPresence(propertyId);
      if (mine === seq.current.presence) { setPresence(out); setPresenceFailed(false); }
    } catch {
      if (mine === seq.current.presence) setPresenceFailed(true);
    } finally {
      if (mine === seq.current.presence) setPresenceLoading(false);
    }
  }, [on, propertyId, cameras]);

  const loadBoots = useCallback(async () => {
    if (!on) return;
    const mine = ++seq.current.boots;
    try {
      const out = await listBootRequests(propertyId);
      if (mine !== seq.current.boots) return;
      if (Array.isArray(out?.requests)) { bootsLoaded.current = true; setBoots(out.requests); }
      else if (!bootsLoaded.current) setBoots(null);
    } catch {
      if (mine === seq.current.boots && !bootsLoaded.current) setBoots(null);
    }
  }, [on, propertyId]);

  const loadRequests = useCallback(async () => {
    if (!on) return;
    const mine = ++seq.current.requests;
    try {
      const out = await listRequests({ property_id: propertyId, view: 'active' });
      if (mine === seq.current.requests) setRequests(Array.isArray(out?.items) ? out.items : []);
    } catch { /* keep the last answer */ }
  }, [on, propertyId]);

  const loadPermits = useCallback(async () => {
    if (!on) return;
    const mine = ++seq.current.permits;
    try {
      const out = await getPermits(propertyId);
      if (mine === seq.current.permits) setPermits(out);
    } catch { /* the panel shows less */ }
  }, [on, propertyId]);

  const refresh = useCallback(() => {
    loadPresence(); loadBoots(); loadRequests(); loadPermits();
  }, [loadPresence, loadBoots, loadRequests, loadPermits]);

  // A new property starts empty; turning the reads off and on again (the
  // office opening More and coming back) keeps what was shown while it reads.
  useEffect(() => {
    setPresence(null); setPresenceFailed(false); setBoots(null); setRequests(null); setPermits(null);
    bootsLoaded.current = false;
  }, [propertyId]);

  useEffect(() => {
    if (!on) return undefined;
    loadPresence(); loadBoots(); loadRequests(); loadPermits();
    const fast = setInterval(() => { if (visible()) loadPresence(); }, PRESENCE_MS);
    const slow = setInterval(() => { if (visible()) { loadBoots(); loadRequests(); } }, SLOW_MS);
    const onVisible = () => { if (visible() && Date.now() - lastPresence.current >= PRESENCE_MS) { loadPresence(); loadBoots(); loadRequests(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(fast); clearInterval(slow);
      document.removeEventListener('visibilitychange', onVisible);
      seq.current = { presence: seq.current.presence + 1, boots: seq.current.boots + 1, requests: seq.current.requests + 1, permits: seq.current.permits + 1 };
    };
  }, [on, loadPresence, loadBoots, loadRequests, loadPermits]);

  return {
    presence, presenceFailed, presenceLoading, boots, requests, permits,
    refresh, loadPresence, loadBoots, loadRequests, loadPermits,
  };
}

export default useOfficeDay;
