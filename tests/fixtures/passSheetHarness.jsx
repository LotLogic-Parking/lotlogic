// A page for tests/e2e/pass-sheet-scroll.spec.ts: a long, scrolled page with
// the real "Register a parking pass" sheet (frontend/src/ui/RegisterPassModal
// on frontend/src/ui/Sheet) over it, styled by frontend/dashboard.html's own
// stylesheet. Bundled by the spec with the frontend's esbuild; never shipped.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '../../frontend/src/ui/Toast.jsx';
import { RegisterPassModal } from '../../frontend/src/ui/RegisterPassModal.jsx';

function Rows({ from, to }) {
  const rows = [];
  for (let i = from; i < to; i += 1) {
    rows.push(<p key={i} className="harness-row" data-row={i} style={{ margin: 0, padding: '18px 16px', borderBottom: '1px solid var(--border)' }}>Row {i}</p>);
  }
  return rows;
}

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <ToastProvider>
      <div className="app theme-light" id="page">
        <Rows from={0} to={30} />
        <button id="open" type="button" onClick={() => setOpen(true)} style={{ margin: 16, minHeight: 44 }}>Register a parking pass</button>
        <Rows from={30} to={80} />
        {open && <RegisterPassModal prop={{ id: 'prop-norman', name: 'Norman Lofts' }} onClose={() => setOpen(false)} />}
      </div>
    </ToastProvider>
  );
}

createRoot(document.getElementById('root')).render(<Page />);
