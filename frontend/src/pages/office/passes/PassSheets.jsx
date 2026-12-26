import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Sheet } from '../../../ui/Sheet.jsx';
import { PlateInput } from '../../../ui/PlateInput.jsx';
import { useUid } from '../../../ui/focusTrap.js';
import { apiFetch } from '../../../lib/api.js';
import { COMMON_COLORS, MORE_COLORS, VEHICLE_MAKES, colorLabel } from '../../../lib/passEntry.js';
import { fmtETStamp } from '../../../lib/holdTime.js';
import { unitLabel } from '../../../lib/permitsQueue.js';
import {
  END_CHOICES, FIELD_MAX, KIND_WORD, MAX_DAYS, doneText, editBody, formErrors, formFrom, giveBody, limitQuestion, limitYes,
  passError, passKind, passLine, paths, restoreBody, restoreNeedsEnd, toLocalInput, unitNowLine, vehicleBody,
} from '../../../lib/officePasses.js';

// ── The office's pass sheets (owner, 2026-12-03: "complete control over a pass") ──
//
// Give a parking pass (Resident or Visitor), Edit a pass, Add another vehicle
// to a Resident's unit, and Restore a removed / denied / ended pass. Removing
// stays the registrations' own VoidSheet (permits/sheets.jsx). Every sheet is
// the form layout of ui/Sheet: the whole screen on a phone, a centred dialog
// wider. The rules, bodies and sentences are lib/officePasses.js.
//
// A unit at its vehicle limit: the server answers 409 unit_vehicle_limit, the
// sheet asks "Unit 214 already has 1 of 1 vehicle. Add this one anyway?", and
// only a yes sends the same request again with `override_unit_limit`.
//
// Each sheet reports `onDone(sentence, serverAnswer)`; a pass that changed or
// left under the office (404, a removed pass) calls `onStale(sentence)` so the
// caller reads its list again.

const JSON_HEADERS = { 'content-type': 'application/json' };

function useStableClose(onClose, busyRef) {
  const latest = useRef(onClose);
  latest.current = onClose;
  return useCallback(() => { if (!busyRef.current) latest.current(); }, [busyRef]);
}

/**
 * Send once; on the unit's limit, ask; on yes, send again with the override.
 * `send(override)` returns the server's answer.
 */
function useWrite({ send, onDone, onStale, onField }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ask, setAsk] = useState(null); // the 409's {unit, registered, limit}
  const busyRef = useRef(false);

  const go = useCallback(async (override = false) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const out = await send(override);
      busyRef.current = false;
      setAsk(null);
      onDone(out);
    } catch (err) {
      busyRef.current = false;
      setBusy(false);
      const e = passError(err);
      if (e.limit && !override) { setAsk(e.limit); return; }
      setAsk(null);
      if (e.refresh && onStale) { onStale(e.text); return; }
      if (e.field && onField) onField(e.field, e.text);
      setError(e.text);
    }
  }, [send, onDone, onStale, onField]);

  return { busy, error, setError, ask, setAsk, go, busyRef };
}

function Spinner() {
  return <span className="pq-spin" aria-hidden="true" />;
}

/** The unit-limit question in place of the footer's buttons. */
function LimitAsk({ limit, action, busy, onYes, onNo }) {
  const ref = useRef(null);
  useEffect(() => { try { ref.current?.focus({ preventScroll: true }); } catch { /* old engines */ } }, []);
  return (
    <div className="opx-limit" data-testid="unit-limit-ask">
      <p ref={ref} tabIndex={-1} className="opx-limit-q" role="alert">{limitQuestion(limit, action)}</p>
      <p className="opx-limit-why">The limit stops people adding cars themselves. You can go over it.</p>
      <div className="opx-foot">
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onNo} disabled={busy}>Go back</button>
        <button type="button" className="pq-btn pq-btn--primary" onClick={onYes} disabled={busy}>
          {busy ? <><Spinner />Saving…</> : limitYes(action)}
        </button>
      </div>
    </div>
  );
}

function Footer({ busy, label, busyLabel, onCancel, ask, action, onYes, onNo, error }) {
  // "Go back" removes the question, which held focus: put it on the main button instead of the page.
  const primary = useRef(null);
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (ask || !refocus) return;
    setRefocus(false);
    try { primary.current?.focus({ preventScroll: true }); } catch { /* old engines */ }
  }, [ask, refocus]);
  if (ask) return <LimitAsk limit={ask} action={action} busy={busy} onYes={onYes} onNo={() => { setRefocus(true); onNo(); }} />;
  return (
    <div className="opx-footwrap">
      {error && <p className="pass-error opx-error" role="alert">{error}</p>}
      <div className="opx-foot">
        <button type="button" className="pq-btn pq-btn--quiet" onClick={onCancel} disabled={busy}>Cancel</button>
        <button ref={primary} type="submit" className="pq-btn pq-btn--primary" disabled={busy} aria-busy={busy || undefined}>
          {busy ? <><Spinner />{busyLabel}</> : label}
        </button>
      </div>
    </div>
  );
}

// ── The fields ────────────────────────────────────────────────

function useFormState(initial) {
  const [f, setF] = useState(initial);
  const [errors, setErrors] = useState({});
  const set = useCallback((key, value) => {
    setF(prev => ({ ...prev, [key]: value }));
    setErrors(prev => {
      const field = key === 'until' ? 'end' : key;
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);
  return { f, setF, errors, setErrors, set };
}

function focusFirst(uid, errors) {
  const first = Object.keys(errors)[0];
  if (!first) return;
  requestAnimationFrame(() => {
    const el = document.getElementById(`${uid}-${first === 'color' ? 'color-first' : first === 'end' ? 'end-first' : first}`);
    try { el?.focus(); } catch { /* ignore */ }
  });
}

function Err({ uid, field, errors }) {
  return errors[field] ? <div id={`${uid}-${field}-error`} className="pass-error">{errors[field]}</div> : null;
}
const describe = (uid, field, errors) => (errors[field] ? `${uid}-${field}-error` : undefined);

function TextField({ uid, field, label, f, set, errors, max, type = 'text', inputMode, placeholder, hint, autoCapitalize }) {
  const hintId = hint ? `${uid}-${field}-hint` : null;
  return (
    <div className="pass-field">
      <label className="pass-label" htmlFor={`${uid}-${field}`}>{label}</label>
      <input
        id={`${uid}-${field}`} className="pass-input" type={type} inputMode={inputMode} value={f[field]}
        onChange={e => set(field, e.target.value)} maxLength={max} placeholder={placeholder}
        autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize={autoCapitalize}
        aria-invalid={errors[field] ? 'true' : undefined}
        aria-describedby={[describe(uid, field, errors), hintId].filter(Boolean).join(' ') || undefined}
      />
      <Err uid={uid} field={field} errors={errors} />
      {hint && <div id={hintId} className="pass-hint">{hint}</div>}
    </div>
  );
}

function VehicleFields({ uid, f, set, errors }) {
  const [more, setMore] = useState(() => MORE_COLORS.includes(f.color));
  return (
    <>
      <div className="pass-field">
        <label className="pass-label" htmlFor={`${uid}-plate`}>Plate</label>
        <PlateInput id={`${uid}-plate`} value={f.plate} onChange={(shown) => set('plate', shown)} error={errors.plate} hint={null} maxLength={FIELD_MAX.plate} />
      </div>
      <div className="pass-field">
        <label className="pass-label" htmlFor={`${uid}-backPlate`}>Rear plate <span className="opx-optional">(only if it is different)</span></label>
        <input
          id={`${uid}-backPlate`} className="pass-input opx-mono" value={f.backPlate} maxLength={FIELD_MAX.plate}
          onChange={e => set('backPlate', e.target.value.toUpperCase())}
          autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize="characters"
          aria-invalid={errors.backPlate ? 'true' : undefined} aria-describedby={describe(uid, 'backPlate', errors)}
        />
        <Err uid={uid} field="backPlate" errors={errors} />
      </div>
      <div className="pass-field">
        <span className="pass-label" id={`${uid}-color-label`}>Color</span>
        <div className="pass-chips pass-chips-4" role="group" aria-labelledby={`${uid}-color-label`} aria-describedby={describe(uid, 'color', errors)}>
          {COMMON_COLORS.map((c, i) => (
            <button key={c} type="button" id={i === 0 ? `${uid}-color-first` : undefined} className="pass-chip"
              aria-pressed={f.color === c} onClick={() => set('color', c)}>{colorLabel(c)}</button>
          ))}
          <button type="button" className="pass-chip" aria-expanded={more} onClick={() => setMore(m => !m)}>More</button>
        </div>
        {more && (
          <div className="pass-chips pass-chips-4" role="group" aria-labelledby={`${uid}-color-label`}>
            {[...MORE_COLORS, 'other'].map(c => (
              <button key={c} type="button" className="pass-chip" aria-pressed={f.color === c} onClick={() => set('color', c)}>{colorLabel(c)}</button>
            ))}
          </div>
        )}
        <Err uid={uid} field="color" errors={errors} />
      </div>
      <div className="pass-row2">
        <div>
          <label className="pass-label" htmlFor={`${uid}-make`}>Make</label>
          <input id={`${uid}-make`} className="pass-input" value={f.make} list={`${uid}-makes`} placeholder="Honda"
            onChange={e => set('make', e.target.value)} maxLength={FIELD_MAX.vehicle}
            autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize="words"
            aria-invalid={errors.make ? 'true' : undefined} aria-describedby={describe(uid, 'make', errors)} />
          <Err uid={uid} field="make" errors={errors} />
        </div>
        <div>
          <label className="pass-label" htmlFor={`${uid}-model`}>Model</label>
          <input id={`${uid}-model`} className="pass-input" value={f.model} placeholder="Civic"
            onChange={e => set('model', e.target.value)} maxLength={FIELD_MAX.vehicle}
            autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize="words"
            aria-invalid={errors.model ? 'true' : undefined} aria-describedby={describe(uid, 'model', errors)} />
          <Err uid={uid} field="model" errors={errors} />
        </div>
        <datalist id={`${uid}-makes`}>{VEHICLE_MAKES.map(m => <option key={m} value={m} />)}</datalist>
      </div>
    </>
  );
}

function EndField({ uid, f, set, errors, label = 'Ends' }) {
  const until = f.end === 'pick';
  return (
    <div className="pass-field">
      <span className="pass-label" id={`${uid}-end-label`}>{label}</span>
      <div className="pass-chips pass-chips-3" role="group" aria-labelledby={`${uid}-end-label`} aria-describedby={describe(uid, 'end', errors)}>
        {END_CHOICES.map((c, i) => (
          <button key={c.id} type="button" id={i === 0 ? `${uid}-end-first` : undefined} className="pass-chip"
            aria-pressed={f.end === c.id} onClick={() => set('end', c.id)}>{c.label}</button>
        ))}
      </div>
      {until && (
        <>
          <label className="pass-label opx-sub" htmlFor={`${uid}-until`}>Ends on</label>
          <input id={`${uid}-until`} className="pass-input" type="datetime-local" value={f.until}
            min={toLocalInput(Date.now())} max={toLocalInput(Date.now() + MAX_DAYS * 86400000)}
            onChange={e => set('until', e.target.value)}
            aria-invalid={errors.end ? 'true' : undefined} aria-describedby={describe(uid, 'end', errors)} />
        </>
      )}
      <Err uid={uid} field="end" errors={errors} />
      <div className="pass-hint">From now. Up to {MAX_DAYS} days.</div>
    </div>
  );
}

function PersonFields({ uid, f, set, errors }) {
  const resident = f.kind === 'resident';
  return (
    <>
      <TextField uid={uid} field="name" label={resident ? 'Name' : 'Visitor’s name'} f={f} set={set} errors={errors} max={FIELD_MAX.name} autoCapitalize="words" />
      <TextField uid={uid} field="unit" label={resident ? 'Unit' : 'Visiting unit'} f={f} set={set} errors={errors} max={FIELD_MAX.unit} placeholder="214" />
      <TextField uid={uid} field="phone" label="Phone (optional)" f={f} set={set} errors={errors} max={FIELD_MAX.phone} type="tel" inputMode="tel" />
      <TextField uid={uid} field="email" label="Email (optional)" f={f} set={set} errors={errors} max={FIELD_MAX.email} type="email" inputMode="email" autoCapitalize="none" />
    </>
  );
}

// ── Give a parking pass ───────────────────────────────────────

/**
 * @param {object} p
 * @param {object} [p.seed]  `{plate}` from a car, or the ended pass of a car that is back (a permits row)
 * @param {'resident'|'guest'} [p.kind]  the choice it opens on
 */
export function GivePassSheet({ propertyId, propertyName = '', seed = null, kind = null, onClose, onDone }) {
  const uid = useUid('opx-give');
  const { f, set, errors, setErrors } = useFormState(() => formFrom(seed || {}, { kind: kind || passKind(seed) || 'resident' }));
  const send = useCallback((override) => apiFetch(paths.give(f.kind), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(giveBody(propertyId, f, { override })),
  }), [f, propertyId]);
  const w = useWrite({
    send,
    onDone: (out) => onDone(doneText('give', out, { plate: f.plate }), out),
    onField: (field, text) => { setErrors(prev => ({ ...prev, [field]: text })); focusFirst(uid, { [field]: text }); },
  });
  const close = useStableClose(onClose, w.busyRef);

  const submit = (e) => {
    e.preventDefault();
    const errs = formErrors('give', f);
    if (Object.keys(errs).length) { setErrors(errs); focusFirst(uid, errs); return; }
    w.go(false);
  };

  return (
    <Sheet layout="form" testId="give-pass-sheet" title="Give a parking pass" step={propertyName || null} onClose={close} onSubmit={submit}
      footer={<Footer busy={w.busy} label="Give parking pass" busyLabel="Giving…" onCancel={close} ask={w.ask} action="add"
        onYes={() => w.go(true)} onNo={() => w.setAsk(null)} error={w.error} />}>
      <div className="pass-step">
        <div className="pass-field">
          <span className="pass-label" id={`${uid}-kind-label`}>Who is it for?</span>
          <div className="pass-chips opx-chips-2" role="group" aria-labelledby={`${uid}-kind-label`}>
            {['resident', 'guest'].map(k => (
              <button key={k} type="button" className="pass-chip" aria-pressed={f.kind === k}
                onClick={() => { set('kind', k); w.setAsk(null); w.setError(''); }}>{KIND_WORD[k]}</button>
            ))}
          </div>
          <div className="pass-hint">
            {f.kind === 'resident' ? 'Approved now. It lasts until you remove it.' : 'Active now. It ends when you say.'}
          </div>
        </div>
        <VehicleFields uid={uid} f={f} set={set} errors={errors} />
        <PersonFields uid={uid} f={f} set={set} errors={errors} />
        {f.kind === 'guest' && <EndField uid={uid} f={f} set={set} errors={errors} />}
      </div>
    </Sheet>
  );
}

// ── Edit a parking pass ───────────────────────────────────────

export function EditPassSheet({ row, onClose, onDone, onStale }) {
  const uid = useUid('opx-edit');
  const kind = passKind(row);
  // The end starts as the pass's own, on the date box, so leaving it alone changes nothing.
  const { f, set: setField, errors, setErrors } = useFormState(() => ({ ...formFrom(row, { kind }), end: 'pick', until: toLocalInput(row?.valid_until) }));
  const [nothing, setNothing] = useState(false);
  // "Nothing changed yet." goes away as soon as the office changes a field.
  const set = useCallback((key, value) => { setNothing(false); setField(key, value); }, [setField]);
  // A Visitor's pass still waiting for approval gets its window when it is approved, so its end is not edited here.
  const pending = kind === 'guest' && row?.status === 'pending';
  const send = useCallback((override) => apiFetch(paths.edit(row), {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(editBody(row, f, { override })),
  }), [f, row]);
  const w = useWrite({
    send,
    onDone: (out) => onDone(doneText('edit', out, { plate: f.plate }), out),
    onStale,
    onField: (field, text) => { setErrors(prev => ({ ...prev, [field]: text })); focusFirst(uid, { [field]: text }); },
  });
  const close = useStableClose(onClose, w.busyRef);

  const submit = (e) => {
    e.preventDefault();
    const errs = formErrors('edit', f, Date.now(), { row });
    // An end left as it was is not the office's to fix, even if it has passed.
    if (kind === 'guest' && errs.end && (pending || Object.keys(editBody(row, f)).every(k => k !== 'valid_until'))) delete errs.end;
    if (Object.keys(errs).length) { setErrors(errs); focusFirst(uid, errs); return; }
    if (!Object.keys(editBody(row, f)).length) { setNothing(true); return; }
    setNothing(false);
    w.go(false);
  };

  return (
    <Sheet layout="form" testId="edit-pass-sheet" title="Edit parking pass" step={`${KIND_WORD[kind] || ''} · ${passLine(row)}`} onClose={close} onSubmit={submit}
      footer={<Footer busy={w.busy} label="Save changes" busyLabel="Saving…" onCancel={close} ask={w.ask} action="move"
        onYes={() => w.go(true)} onNo={() => w.setAsk(null)} error={w.error || (nothing ? 'Nothing changed yet.' : '')} />}>
      <div className="pass-step">
        <VehicleFields uid={uid} f={f} set={set} errors={errors} />
        <PersonFields uid={uid} f={{ ...f, kind }} set={set} errors={errors} />
        {kind === 'guest' && !pending && <EndField uid={uid} f={f} set={set} errors={errors} label="Ends (longer or shorter)" />}
      </div>
    </Sheet>
  );
}

// ── Add another vehicle ───────────────────────────────────────

export function AddVehicleSheet({ row, propertyId, onClose, onDone, onStale }) {
  const uid = useUid('opx-car');
  const { f, set, errors, setErrors } = useFormState(() => formFrom({}, { kind: 'resident' }));
  const unit = String(row?.unit_number ?? '').trim();
  const [uv, setUv] = useState(null);
  useEffect(() => {
    if (!propertyId || !unit) return undefined;
    let live = true;
    apiFetch(paths.unitVehicles(propertyId, unit)).then(out => { if (live) setUv(out); }).catch(() => { /* the 409 still asks */ });
    return () => { live = false; };
  }, [propertyId, unit]);
  const now = unitNowLine(uv);

  const send = useCallback((override) => apiFetch(paths.vehicle(row.id), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(vehicleBody(f, { override })),
  }), [f, row]);
  const w = useWrite({
    send,
    onDone: (out) => onDone(doneText('vehicle', out, { plate: f.plate }), out),
    onStale,
    onField: (field, text) => { setErrors(prev => ({ ...prev, [field]: text })); focusFirst(uid, { [field]: text }); },
  });
  const close = useStableClose(onClose, w.busyRef);

  const submit = (e) => {
    e.preventDefault();
    const errs = formErrors('vehicle', f);
    if (Object.keys(errs).length) { setErrors(errs); focusFirst(uid, errs); return; }
    w.go(false);
  };

  const who = [unit ? unitLabel(unit) : null, String(row?.holder_name ?? '').trim() || null].filter(Boolean).join(' · ');
  return (
    <Sheet layout="form" testId="add-vehicle-sheet" title="Add another vehicle" step={who || null} onClose={close} onSubmit={submit}
      footer={<Footer busy={w.busy} label="Add vehicle" busyLabel="Adding…" onCancel={close} ask={w.ask} action="add"
        onYes={() => w.go(true)} onNo={() => w.setAsk(null)} error={w.error} />}>
      <div className="pass-step">
        <p className="opx-note">The new vehicle gets its own parking pass for the same unit, with the same name, phone and email.</p>
        {now && <p className={`opx-unit-now${now.over ? ' is-over' : ''}`} data-testid="unit-now">{now.text}</p>}
        <VehicleFields uid={uid} f={f} set={set} errors={errors} />
      </div>
    </Sheet>
  );
}

// ── Restore a removed, denied or ended parking pass ────────────

export function RestorePassSheet({ row, onClose, onDone, onStale }) {
  const uid = useUid('opx-restore');
  const kind = passKind(row);
  const needsEnd = restoreNeedsEnd(row);
  const { f, set, errors, setErrors } = useFormState(() => ({ ...formFrom({}, { kind }), end: '1d', until: '' }));
  const send = useCallback((override) => apiFetch(paths.restore(row), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(restoreBody(row, f, { override })),
  }), [f, row]);
  const w = useWrite({
    send,
    onDone: (out) => onDone(doneText('restore', out, { plate: row?.plate_text }), out),
    onStale,
    onField: (field, text) => { setErrors(prev => ({ ...prev, [field]: text })); },
  });
  const close = useStableClose(onClose, w.busyRef);

  const submit = (e) => {
    e.preventDefault();
    if (needsEnd) {
      const errs = formErrors('give', { ...formFrom(row, { kind }), end: f.end, until: f.until, kind: 'guest' });
      if (errs.end) { setErrors({ end: errs.end }); focusFirst(uid, { end: errs.end }); return; }
    }
    w.go(false);
  };

  const until = !needsEnd && kind === 'guest' ? fmtETStamp(row?.valid_until) : '';
  return (
    <Sheet layout="form" testId="restore-pass-sheet" title="Restore this parking pass?" step={`${KIND_WORD[kind] || ''} · ${passLine(row)}`} onClose={close} onSubmit={submit}
      footer={<Footer busy={w.busy} label="Restore parking pass" busyLabel="Restoring…" onCancel={close} ask={w.ask} action="restore"
        onYes={() => w.go(true)} onNo={() => w.setAsk(null)} error={w.error} />}>
      <div className="pass-step">
        <p className="opx-note">
          {kind === 'resident'
            ? 'The car gets its parking pass back, approved, as it was before.'
            : until ? `The car gets its parking pass back until ${until}.` : 'Its old end time has passed. Choose how long the parking pass runs now.'}
        </p>
        {needsEnd && <EndField uid={uid} f={f} set={set} errors={errors} />}
      </div>
    </Sheet>
  );
}
