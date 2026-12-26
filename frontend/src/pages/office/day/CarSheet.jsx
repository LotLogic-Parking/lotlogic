import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sheet } from '../../../ui/Sheet.jsx';
import { useMediaQuery } from '../../permits/docs.js';
import { CarPanel } from './CarPanel.jsx';

// ── The car panel on a phone: a full-screen sheet (spec 2026-12-02 §5) ──
// Under 768 px the picked car opens over the page (ui/Sheet.jsx, layout
// "form": the whole screen with Close, the focus trapped and given back to
// the row that opened it). Wider, the panel sits inline under the picked
// car's section. Both are the same CarPanel.

export const PHONE_QUERY = '(max-width: 767px)';

export function usePhone() {
  return useMediaQuery(PHONE_QUERY);
}

export function CarSheet({ onClose, ...panel }) {
  const ref = useRef(null);
  const [layer, setLayer] = useState(null);
  useEffect(() => { setLayer(ref.current?.closest('.app') || document.body); }, []);
  return (
    <span ref={ref} hidden>
      {layer && createPortal(
        <Sheet layout="form" title={panel.car.plate || 'Car'} onClose={onClose} testId="car-sheet">
          <div className="od od-sheet-body">
            <CarPanel {...panel} headingId="od-sheet-plate" />
          </div>
        </Sheet>,
        layer,
      )}
    </span>
  );
}

export default CarSheet;
