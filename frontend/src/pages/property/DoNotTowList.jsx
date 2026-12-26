import React from 'react';
import { portal } from '../../lib/enforcement.js';

// ── A strip mall's do-not-tow list ───────────────────────────
// Owner, 2026-12-15: "the strip malls will only have a do not tow list no passes".
// LotLogic's admins keep it (boot-portal do-not-tow / -add / -remove, LotLogic admins
// only); boot-portal refuses to boot a plate on it at this property.

export function DoNotTowList({ propertyId }) {
  const [plates, setPlates] = React.useState(null);
  const [err, setErr] = React.useState('');
  const [plate, setPlate] = React.useState('');
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    try {
      const r = await portal('do-not-tow', { query: { property_id: propertyId } });
      setPlates(r.plates || []);
      setErr('');
    } catch (x) {
      setPlates(p => p || []);
      setErr(x.message || "Couldn't load the do-not-tow list.");
    }
  }, [propertyId]);
  React.useEffect(() => { load(); }, [load]);

  const add = async (e) => {
    e.preventDefault();
    if (busy || !plate.trim()) return;
    setBusy(true); setErr('');
    try {
      await portal('do-not-tow-add', { method: 'POST', body: { property_id: propertyId, plate_text: plate, note: note || undefined } });
      setPlate(''); setNote('');
      await load();
    } catch (x) {
      setErr(x.message || "Couldn't add the plate.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row) => {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      await portal('do-not-tow-remove', { method: 'POST', body: { property_id: propertyId, id: row.id } });
      await load();
    } catch (x) {
      setErr(x.message || "Couldn't remove the plate.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dnt" data-testid="do-not-tow">
      <p className="ls-note">Cars on this list are never booted or towed here. LotLogic keeps it up to date.</p>
      <form className="dnt-add" onSubmit={add}>
        <label className="pq-field">
          <span className="pq-label">Plate</span>
          <input value={plate} onChange={e => setPlate(e.target.value)} placeholder="ABC1234" maxLength={16} autoCapitalize="characters" data-testid="dnt-plate" />
        </label>
        <label className="pq-field">
          <span className="pq-label">Note (optional)</span>
          <input value={note} onChange={e => setNote(e.target.value)} placeholder="Store owner's car" maxLength={200} data-testid="dnt-note" />
        </label>
        <button type="submit" className="pq-btn pq-btn--primary" disabled={busy || !plate.trim()} data-testid="dnt-add">Add to the list</button>
      </form>
      {err && <div className="pq-banner" role="alert">{err}</div>}
      {plates === null && !err && <p className="ls-note">Loading the list…</p>}
      {plates && plates.length === 0 && !err && <p className="ls-note" data-testid="dnt-empty">No plates on the list yet.</p>}
      {plates && plates.length > 0 && (
        <ul className="dnt-list">
          {plates.map(r => (
            <li key={r.id} className="dnt-row" data-testid="dnt-row">
              <span className="dnt-plate">{r.plate_text}</span>
              {r.note && <span className="enf-muted">{r.note}</span>}
              <button type="button" className="pq-btn" disabled={busy} onClick={() => remove(r)} aria-label={`Remove ${r.plate_text} from the do-not-tow list`}>Remove</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
