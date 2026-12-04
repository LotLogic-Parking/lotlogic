import React from 'react';

// ── The office day's small drawings (spec 2026-12-02, mockup R5) ──
// Inline stroke SVGs, all `currentColor`, all hidden from screen readers:
// the words beside them always say the same thing.

const svg = (size, sw, children, extra = {}) => (
  <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" {...extra}>{children}</svg>
);

/** The car's kind: house (resident), ticket (parking pass), triangle (no parking pass). */
export function CarGlyph({ glyph, size = 16, strokeWidth = 2.2 }) {
  if (glyph === 'house') return svg(size, strokeWidth, <><path d="M3.5 11L12 4l8.5 7" /><path d="M5.5 9.5V20h13V9.5" /><path d="M10 20v-5.5h4V20" /></>);
  if (glyph === 'ticket') return svg(size, strokeWidth, <path d="M3 8.5v-2a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v2a3.5 3.5 0 0 0 0 7v2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-2a3.5 3.5 0 0 0 0-7z" />);
  if (glyph === 'triangle') return svg(size, strokeWidth, <><path d="M10.3 4.2L2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z" /><path d="M12 9.5v4.5" /><path d="M12 17.5h.01" /></>);
  return null;
}

/** A part of the day: moon (overnight, evening), sunrise (morning), sun (afternoon), calendar (an earlier day). */
export function PeriodIcon({ icon, size = 16, strokeWidth = 2 }) {
  if (icon === 'moon') return svg(size, strokeWidth, <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.5 8.5 0 1 0 20.5 14.2z" />);
  if (icon === 'rise') return svg(size, strokeWidth, <path d="M2.5 18h19M6 21.5h12M7 18a5 5 0 0 1 10 0M12 3v6M9 6l3-3 3 3M3.8 11.8l1.4 1.4M20.2 11.8l-1.4 1.4" />);
  if (icon === 'sun') return svg(size, strokeWidth, <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></>);
  if (icon === 'past') return svg(size, strokeWidth, <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>);
  return null;
}

export const Chevron = ({ dir = 'down', size = 18 }) => {
  const d = { down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6', left: 'M15 6l-6 6 6 6', right: 'M9 6l6 6-6 6' }[dir];
  return svg(size, 2.2, <path d={d} />);
};

export const SearchIcon = () => svg(18, 2, <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>);
export const CloseIcon = () => svg(16, 2.4, <path d="M6 6l12 12M18 6L6 18" />);
export const CheckIcon = () => svg(20, 2.4, <path d="M5 12.5l4.5 4.5L19 7.5" />);
