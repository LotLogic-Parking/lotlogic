import React, { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/api.js';
import { useToast } from './Toast.jsx';
import { Sheet } from './Sheet.jsx';
import { PlateInput } from './PlateInput.jsx';
import { useUid } from './focusTrap.js';
import { plateSaved } from '../lib/plateEntry.js';
import {
  COMMON_COLORS, COPY, DURATIONS, LIMITS, MORE_COLORS, STEP_COUNT, VEHICLE_MAKES,
  colorLabel, doneLine, emptyPass, enterClosesKeyboard, firstBadStep, registerError, requestBody, stepErrors, summaryLine,
} from '../lib/passEntry.js';

// Partner-dashboard pass registration (N Style). Posts to the authenticated
// /visitor_passes/partner-register endpoint — auto-approved, attributed to the
// partner. Apartment properties only; the button is gated at the call site
// (ALPRPropertiesPage).
//
// Three short steps in a full-screen Sheet on a phone (the approved mockup,
// PassSheet): the plate, the car, then the unit and how long with a summary.
// The rules, the request body and every sentence live in src/lib/passEntry.js.
// Nothing here takes focus on open, so no keyboard pops up until the plate box
// is tapped, and the page behind is locked so it cannot slide away.

const newKey = () => (window.crypto && crypto.randomUUID
  ? crypto.randomUUID()
  : String(Date.now()) + '-' + Math.random().toString(36).slice(2));

export function RegisterPassModal({ prop, onClose }) {
  const { addToast } = useToast();
  const uid = useUid('pass');
  const id = (name) => `${uid}-${name}`;
  const [f, setF] = useState(emptyPass);
  const [step, setStep] = useState(1);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [moreColors, setMoreColors] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [focusTarget, setFocusTarget] = useState(null);
  // One idempotency key per pass — a double-tap or retry returns the same pass
  // instead of minting a second one (mirrors the QR form). "Register another"
  // starts a new one.
  const [idemKey, setIdemKey] = useState(newKey);
  const headingRef = useRef(null);
  const mounted = useRef(false);

  const set = (key, value) => {
    setF(prev => ({ ...prev, [key]: value }));
    if (errors[key]) setErrors(prev => { const next = { ...prev }; delete next[key]; return next; });
    if (formError) setFormError('');
  };

  // A new step (or the done screen) moves focus to its question, so a screen
  // reader hears it and a phone keyboard left open by the last step closes.
  // Not on first open: Sheet puts first focus on its title.
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    const el = headingRef.current;
    if (!el) return;
    try { el.focus({ preventScroll: true }); } catch { /* old engines */ }
    const body = el.closest('.sheet-body');
    if (body) body.scrollTop = 0;
  }, [step, done]);

  // After a failed check, put the cursor (or focus) on the first bad field.
  useEffect(() => {
    if (!focusTarget) return;
    const el = document.getElementById(focusTarget === 'color' ? id('color-first') : id(focusTarget));
    setFocusTarget(null);
    if (el) { try { el.focus({ preventScroll: false }); } catch { /* ignore */ } }
  }, [focusTarget]); // eslint-disable-line react-hooks/exhaustive-deps

  const showErrors = (errs) => {
    setErrors(errs);
    const first = Object.keys(errs)[0];
    if (first === 'email') setContactOpen(true);
    if (first) setFocusTarget(first);
  };

  const goTo = (next) => { setStep(next); setErrors({}); setFormError(''); };

  const submit = async (e) => {
    e.preventDefault();
    if (done || busy) return;
    const errs = stepErrors(step, f);
    if (Object.keys(errs).length) { showErrors(errs); return; }
    if (step < STEP_COUNT) { goTo(step + 1); return; }
    const bad = firstBadStep(f);
    if (bad) { goTo(bad); showErrors(stepErrors(bad, f)); return; }
    setBusy(true);
    setFormError('');
    try {
      const res = await apiFetch('/visitor_passes/partner-register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody(prop.id, f, idemKey)),
      });
      setDone(res || {});
      addToast(COPY.toast, 'success');
    } catch (ex) {
      const r = registerError(ex);
      if (r.step !== step) goTo(r.step);
      if (r.field) showErrors({ [r.field]: r.message });
      else setFormError(r.message);
    } finally {
      setBusy(false);
    }
  };

  const again = () => {
    setF(emptyPass());
    setDone(null);
    setStep(1);
    setErrors({});
    setFormError('');
    setMoreColors(false);
    setContactOpen(false);
    setIdemKey(newKey());
  };

  const err = (field) => errors[field]
    ? <div id={id(`${field}-error`)} className="pass-error">{errors[field]}</div>
    : null;
  const describe = (field) => (errors[field] ? id(`${field}-error`) : undefined);
  const saved = plateSaved(f.plate);

  const footer = done ? null : (
    <button type="submit" className="pass-primary" disabled={busy} aria-busy={busy || undefined}>
      {busy ? COPY.submitting : step === STEP_COUNT ? COPY.submit : COPY.next}
    </button>
  );

  return (
    <Sheet
      layout="form"
      testId="register-pass-sheet"
      title={COPY.title}
      step={done ? prop.name : COPY.stepLine(step, prop.name)}
      progress={done ? 1 : step / STEP_COUNT}
      onClose={onClose}
      onBack={!done && step > 1 ? () => goTo(step - 1) : null}
      onSubmit={submit}
      footer={footer}
    >
      {done ? (
        <div className="pass-done">
          <span className="pass-badge">{COPY.registered}</span>
          <h3 ref={headingRef} tabIndex={-1} className="pass-done-plate">{done.plate_text || saved}</h3>
          {doneLine(done, f) && <p className="pass-done-line">{doneLine(done, f)}</p>}
          {done.reference_id && <p className="pass-ref">{COPY.reference(done.reference_id)}</p>}
          <button type="button" className="pass-secondary" onClick={again}>{COPY.another}</button>
        </div>
      ) : step === 1 ? (
        <div className="pass-step">
          <h3 ref={headingRef} tabIndex={-1} className="pass-q"><label htmlFor={id('plate')}>{COPY.step1}</label></h3>
          <PlateInput
            id={id('plate')}
            value={f.plate}
            onChange={(shown) => set('plate', shown)}
            error={errors.plate}
            enterKeyHint="next"
            maxLength={LIMITS.plate}
          />
          <label className="pass-check">
            <input type="checkbox" checked={f.paperTag} onChange={e => set('paperTag', e.target.checked)} />
            <span>{COPY.paperTag}</span>
          </label>
          {f.paperTag && (
            <div className="pass-field">
              <label className="pass-label" htmlFor={id('tagExp')}>{COPY.tagExp}</label>
              <input
                id={id('tagExp')} type="date" className="pass-input" value={f.tagExp}
                onChange={e => set('tagExp', e.target.value)}
                aria-invalid={errors.tagExp ? 'true' : undefined}
                aria-describedby={[describe('tagExp'), id('tagExp-hint')].filter(Boolean).join(' ')}
              />
              {err('tagExp')}
              <div id={id('tagExp-hint')} className="pass-hint">{COPY.tagExpHint}</div>
            </div>
          )}
        </div>
      ) : step === 2 ? (
        <div className="pass-step">
          <h3 ref={headingRef} tabIndex={-1} className="pass-q">{COPY.step2}</h3>
          <div className="pass-field">
            <span className="pass-label" id={id('color-label')}>{COPY.color}</span>
            <div className="pass-chips pass-chips-4" role="group" aria-labelledby={id('color-label')} aria-describedby={describe('color')}>
              {COMMON_COLORS.map((c, i) => (
                <button
                  key={c} type="button" id={i === 0 ? id('color-first') : undefined}
                  className="pass-chip" aria-pressed={f.color === c}
                  onClick={() => set('color', c)}
                >{colorLabel(c)}</button>
              ))}
              <button
                type="button" className="pass-chip" aria-pressed={f.color === 'other'} aria-expanded={moreColors || MORE_COLORS.includes(f.color)}
                onClick={() => { setMoreColors(true); set('color', 'other'); }}
              >{colorLabel('other')}</button>
            </div>
            {(moreColors || MORE_COLORS.includes(f.color)) && (
              <div className="pass-chips pass-chips-4" role="group" aria-labelledby={id('color-label')}>
                {MORE_COLORS.map(c => (
                  <button key={c} type="button" className="pass-chip" aria-pressed={f.color === c} onClick={() => set('color', c)}>{colorLabel(c)}</button>
                ))}
              </div>
            )}
            {err('color')}
          </div>
          <fieldset className="pass-field pass-fieldset">
            <legend className="pass-label">{COPY.makeModel}</legend>
            <div className="pass-row2">
              <div>
                <label className="pass-sr" htmlFor={id('make')}>{COPY.make}</label>
                <input
                  id={id('make')} className="pass-input" value={f.make} list={id('makes')}
                  onChange={e => set('make', e.target.value)} placeholder="Honda"
                  maxLength={LIMITS.vehicle} autoComplete="off" autoCorrect="off" autoCapitalize="words" spellCheck={false}
                  enterKeyHint="next"
                  aria-invalid={errors.make ? 'true' : undefined} aria-describedby={describe('make')}
                />
                {err('make')}
              </div>
              <div>
                <label className="pass-sr" htmlFor={id('model')}>{COPY.model}</label>
                <input
                  id={id('model')} className="pass-input" value={f.model}
                  onChange={e => set('model', e.target.value)} placeholder="Civic"
                  maxLength={LIMITS.vehicle} autoComplete="off" autoCorrect="off" autoCapitalize="words" spellCheck={false}
                  enterKeyHint="next"
                  aria-invalid={errors.model ? 'true' : undefined} aria-describedby={describe('model')}
                />
                {err('model')}
              </div>
            </div>
            <datalist id={id('makes')}>{VEHICLE_MAKES.map(m => <option key={m} value={m} />)}</datalist>
          </fieldset>
        </div>
      ) : (
        <div className="pass-step">
          <h3 ref={headingRef} tabIndex={-1} className="pass-q">{COPY.step3}</h3>
          <div className="pass-field">
            <label className="pass-label" htmlFor={id('unit')}>{COPY.unit}</label>
            <input
              id={id('unit')} className="pass-input" value={f.unit} onChange={e => set('unit', e.target.value)}
              placeholder="214" maxLength={LIMITS.unit} autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
              onKeyDown={enterClosesKeyboard}
            />
          </div>
          <div className="pass-field">
            <span className="pass-label" id={id('howlong-label')}>{COPY.howLong}</span>
            <div className="pass-chips pass-chips-3" role="group" aria-labelledby={id('howlong-label')}>
              {DURATIONS.map(d => (
                <button key={d.hours} type="button" className="pass-chip" aria-pressed={Number(f.stayHours) === d.hours}
                  onClick={() => set('stayHours', d.hours)}>{d.label}</button>
              ))}
            </div>
          </div>
          <button type="button" className="pass-more" aria-expanded={contactOpen} aria-controls={id('contact')}
            onClick={() => setContactOpen(o => !o)}>
            <span aria-hidden="true">{contactOpen ? '−' : '+'}</span> {COPY.contactToggle}
          </button>
          {contactOpen && (
            <div id={id('contact')} className="pass-contact">
              <div className="pass-field">
                <label className="pass-label" htmlFor={id('name')}>{COPY.name}</label>
                <input id={id('name')} className="pass-input" value={f.name} onChange={e => set('name', e.target.value)}
                  placeholder={COPY.namePlaceholder} maxLength={LIMITS.name} autoComplete="off"
                  enterKeyHint="done" onKeyDown={enterClosesKeyboard} />
              </div>
              <div className="pass-field">
                <label className="pass-label" htmlFor={id('phone')}>{COPY.phone}</label>
                <input id={id('phone')} className="pass-input" type="tel" inputMode="tel" value={f.phone}
                  onChange={e => set('phone', e.target.value)} placeholder="(704) 555-0100" maxLength={LIMITS.phone} autoComplete="off"
                  enterKeyHint="done" onKeyDown={enterClosesKeyboard} />
              </div>
              <div className="pass-field">
                <label className="pass-label" htmlFor={id('email')}>{COPY.email}</label>
                <input id={id('email')} className="pass-input" type="email" inputMode="email" value={f.email}
                  onChange={e => set('email', e.target.value)} placeholder="name@example.com" maxLength={LIMITS.email}
                  autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  enterKeyHint="done" onKeyDown={enterClosesKeyboard}
                  aria-invalid={errors.email ? 'true' : undefined} aria-describedby={describe('email')} />
                {err('email')}
              </div>
            </div>
          )}
          <div className="pass-summary" data-testid="pass-summary">
            <span className="pass-summary-lead">{COPY.summaryLead}</span>
            <span className="pass-summary-plate">{saved}</span>
            <span className="pass-summary-line">{summaryLine(f)}</span>
          </div>
        </div>
      )}
      {formError && <div className="pass-error pass-form-error" role="alert">{formError}</div>}
    </Sheet>
  );
}
