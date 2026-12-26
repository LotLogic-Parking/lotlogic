import React, { useEffect, useState } from 'react';
import { CloseIcon, SearchIcon } from './Glyphs.jsx';

// ── Filters, search and the first-visit tip (spec 2026-12-02 §3.2, §5.1) ──
// Three chips ("Visitors 7" first and on by default, "No parking pass 3",
// "Everyone"), a plate / unit search, and a tip shown once per viewer per
// tab (browser storage, a convenience only: no storage, the tip shows).

const readTip = (key) => {
  try { return window.localStorage.getItem(key) === 'off'; } catch { return false; }
};
const writeTip = (key) => {
  try { window.localStorage.setItem(key, 'off'); } catch { /* private mode: the tip just comes back */ }
};

export function useTip(key) {
  const [off, setOff] = useState(() => readTip(key));
  useEffect(() => { setOff(readTip(key)); }, [key]);
  return [off, () => { writeTip(key); setOff(true); }];
}

// `showFind={false}`: Today, where the search sits at the top of the page
// ("Find a plate, unit or name") and drives this list from there.
export function FilterBar({ chips, filter, onFilter, q, onQuery, tip = '', onTipOff, idPrefix = 'od', showFind = true }) {
  return (
    <div className="od-filterbar">
      <div className="od-filter-row">
        <div className="od-chips" role="group" aria-label="Show">
          {chips.map(c => (
            <button key={c.key} type="button" className="od-chip" aria-pressed={filter === c.key} onClick={() => onFilter(c.key)}>{c.label}</button>
          ))}
        </div>
        {showFind && <div className="od-find">
          <SearchIcon />
          <label htmlFor={`${idPrefix}-find`} className="pq-sr">Find a plate or unit</label>
          <input id={`${idPrefix}-find`} type="search" value={q} maxLength={40} placeholder="Find a plate or unit"
            onChange={e => onQuery(e.target.value)} autoComplete="off" spellCheck={false} enterKeyHint="search" />
          {q && (
            <button type="button" className="od-find-clear" aria-label="Clear search" onClick={() => onQuery('')}><CloseIcon /></button>
          )}
        </div>}
      </div>
      {tip && (
        <div className="od-tip">
          <p>{tip}</p>
          <button type="button" className="od-btn is-soft" onClick={onTipOff}>Got it</button>
        </div>
      )}
    </div>
  );
}

/** "No car matches “…”." with the way back. */
export function NoMatch({ q, onClear }) {
  return (
    <div className="od-nomatch">
      <p className="od-nomatch-title">No car matches “{String(q).trim()}”.</p>
      <p className="od-muted">Search by plate, like HJV3325, or by unit, like 4916.</p>
      <button type="button" className="od-btn" onClick={onClear}>Clear the search</button>
    </div>
  );
}

export default FilterBar;
