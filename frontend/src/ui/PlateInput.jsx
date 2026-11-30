import React, { useLayoutEffect, useRef } from 'react';
import { PLATE_HINT, plateDescribedBy, plateDisplay, plateSaved } from '../lib/plateEntry.js';

// ── PlateInput: the one plate box ────────────────────────────
// Large (64 px tall, 30 px bold, letter-spaced), always in capitals, with
// every phone keyboard aid that fights a plate switched off (no autocorrect,
// no spell check, no autofill) and capitals on. The font is at least 16 px so
// iOS never zooms the page when the box takes focus.
//
// Controlled: `value` is what the box shows (capitals, as typed);
// `onChange(shown, saved)` hands back both what to show and what to save
// (src/lib/plateEntry.js). The caret stays where it was when the capitals
// replace what was typed mid-plate.
//
// The lines under the box: `error` (wins), else `note` (e.g. "Checked as
// ABC1234"), then `hint` (defaults to PLATE_HINT; pass null to leave it out).
// All of them are tied to the box with aria-describedby.
//
// `label` is optional: pass it to get a <label for>, or label the box from
// outside with your own <label htmlFor={id}>.
export function PlateInput({
  id,
  value,
  onChange,
  label = null,
  labelClassName = 'plate-field-label',
  hint = PLATE_HINT,
  note = null,
  error = null,
  inputRef = null,
  onEnter = null,
  enterKeyHint = 'done',
  placeholder = 'ABC 1234',
  maxLength = 20,
  centered = false,
  className = '',
  errorClassName = 'plate-field-error',
  noteClassName = 'plate-field-note',
  ...rest
}) {
  const ownRef = useRef(null);
  const caret = useRef(null);
  const setRef = (el) => {
    ownRef.current = el;
    if (typeof inputRef === 'function') inputRef(el);
    else if (inputRef) inputRef.current = el;
  };

  useLayoutEffect(() => {
    const el = ownRef.current;
    const at = caret.current;
    caret.current = null;
    if (!el || !at || el !== document.activeElement) return;
    try { el.setSelectionRange(at[0], at[1]); } catch { /* type without selection */ }
  }, [value]);

  const describedBy = plateDescribedBy(id, { error, note, hint });
  return (
    <div className="plate-field">
      {label && <label htmlFor={id} className={labelClassName}>{label}</label>}
      <input
        {...rest}
        id={id}
        ref={setRef}
        className={`plate-input${centered ? ' plate-input-center' : ''}${className ? ` ${className}` : ''}`}
        type="text"
        inputMode="text"
        value={value}
        onChange={e => {
          caret.current = [e.target.selectionStart, e.target.selectionEnd];
          const shown = plateDisplay(e.target.value);
          onChange(shown, plateSaved(shown));
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); }
          if (rest.onKeyDown) rest.onKeyDown(e);
        }}
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint={enterKeyHint}
        placeholder={placeholder}
        maxLength={maxLength}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy}
      />
      {error && <div id={`${id}-error`} className={errorClassName}>{error}</div>}
      {!error && note && <div id={`${id}-note`} className={noteClassName}>{note}</div>}
      {hint && <div id={`${id}-hint`} className="plate-field-hint">{hint}</div>}
    </div>
  );
}
