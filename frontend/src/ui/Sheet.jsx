import React, { useEffect, useRef, useState } from 'react';
import { useFocusTrap, useUid } from './focusTrap.js';
import { keyboardFrame, revealDelta } from '../lib/keyboardFrame.js';

// ── Sheet: the one pop-up container ──────────────────────────
// Every sheet copies FeedbackModal's focus trap (spec §5): same trap, same ESC
// handling, same focus restore. On top of that, every sheet:
//   * locks the page behind it (useFocusTrap → ./scrollLock.js), so a text box
//     taking focus can never scroll the page underneath on iOS;
//   * puts first focus on its title, never on a text box, so opening a sheet
//     on a phone does not pop the keyboard up;
//   * follows window.visualViewport, so with the keyboard open it fits the
//     part of the screen that is still visible and its buttons stay in reach.
//
// Two layouts:
//   layout="bottom" (the default, and every older caller): rises from the
//     bottom edge, where a thumb is on a phone. Children carry their own
//     buttons.
//   layout="form": the form container. Under 640 px it fills the screen
//     (100dvh, safe-area padding) with a header (Back when `onBack` is set,
//     the title, an optional step line and progress bar, and Close whenever
//     the sheet is dismissible), a scrolling body, and `footer`, a
//     button bar that stays above the keyboard. Wider, a centred dialog.
//     With `onSubmit` the panel is a <form>, so a submit button in the footer
//     and Enter in a field both submit it (a field that must not submit on
//     Enter cancels the keydown itself; see RegisterPassModal's last step).
//
// `dismissible={false}` is the §5.9 "wall" variant: no ✕, no backdrop tap, no
// ESC. The caller is then responsible for whatever way out it does offer.
//
// Carries no copy of its own beyond the Back / Close buttons' accessible
// names, so a sheet's words all live in the component that opens it.

function useKeyboardFrame(scrollRef) {
  const [frame, setFrame] = useState(null);
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return undefined;
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const next = keyboardFrame(vv, window.innerHeight);
        setFrame(prev => {
          if (!prev && !next) return prev;
          if (prev && next && prev.top === next.top && prev.height === next.height) return prev;
          return next;
        });
      });
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      cancelAnimationFrame(raf);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);
  // The keyboard came or went: keep the focused field in view in the sheet.
  useEffect(() => { revealFocused(scrollRef.current); }, [frame, scrollRef]);
  return frame;
}

function revealFocused(box) {
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  if (!box || !el || el === box || !box.contains(el)) return;
  const d = revealDelta(box.getBoundingClientRect(), el.getBoundingClientRect());
  if (d) box.scrollTop += d;
}

const BackIcon = () => (
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M15 5l-7 7 7 7" /></svg>
);

export function Sheet({
  title,
  onClose,
  dismissible = true,
  children,
  layout = 'bottom',
  step = null,
  progress = null,
  footer = null,
  onBack = null,
  onSubmit = null,
  testId,
}) {
  const panelRef = useRef(null);
  const titleRef = useRef(null);
  const bodyRef = useRef(null);
  const titleId = useUid('sheet-title');
  const close = dismissible ? onClose : null;
  useFocusTrap(panelRef, true, close, { initialFocusRef: titleRef });
  const isForm = layout === 'form';
  const frame = useKeyboardFrame(isForm ? bodyRef : panelRef);
  const frameStyle = frame ? { top: frame.top, height: frame.height, bottom: 'auto' } : undefined;
  const onFieldFocus = () => {
    const box = isForm ? bodyRef.current : panelRef.current;
    requestAnimationFrame(() => revealFocused(box));
  };

  if (!isForm) {
    return (
      <div className="req-sheet-backdrop" style={frameStyle} onClick={dismissible ? onClose : undefined}>
        <div
          ref={panelRef}
          className="req-sheet"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-testid={testId}
          onClick={e => e.stopPropagation()}
          onFocus={onFieldFocus}
        >
          <div className="req-sheet-head">
            <div id={titleId} ref={titleRef} tabIndex={-1} className="req-sheet-title">{title}</div>
            {dismissible && (
              <button type="button" className="req-sheet-close" onClick={onClose} aria-label="Close">✕</button>
            )}
          </div>
          {children}
        </div>
      </div>
    );
  }

  const Frame = onSubmit ? 'form' : 'div';
  const frameProps = onSubmit ? { onSubmit, noValidate: true } : {};
  const pct = progress == null ? null : `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`;
  // Back on the left when there is a step to go back to; Close always, while
  // the sheet can be closed. Under 640 px the sheet is the whole screen, with
  // no backdrop to tap and no Escape key, so a later step needs its own way
  // out: Close moves to the right end of the header, next to Back.
  const closeBtn = dismissible
    ? <button type="button" className="sheet-back sheet-close" onClick={onClose} aria-label="Close"><span aria-hidden="true">✕</span></button>
    : null;
  const lead = onBack
    ? <button type="button" className="sheet-back" onClick={onBack} aria-label="Back"><BackIcon /></button>
    : closeBtn;
  const trail = onBack ? closeBtn : null;

  return (
    <div className="sheet-backdrop" style={frameStyle} onClick={dismissible ? onClose : undefined}>
      <div
        ref={panelRef}
        className="sheet-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
        onClick={e => e.stopPropagation()}
      >
        <Frame className="sheet-frame" {...frameProps}>
          <div className="sheet-head">
            {lead}
            <div className="sheet-head-text">
              <h2 id={titleId} ref={titleRef} tabIndex={-1} className="sheet-title">{title}</h2>
              {step && <div className="sheet-step">{step}</div>}
            </div>
            {trail}
          </div>
          {pct != null && <div className="sheet-progress" aria-hidden="true"><span style={{ width: pct }} /></div>}
          <div ref={bodyRef} className="sheet-body" onFocus={onFieldFocus}>{children}</div>
          {footer && <div className="sheet-foot">{footer}</div>}
        </Frame>
      </div>
    </div>
  );
}
