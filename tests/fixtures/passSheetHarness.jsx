// A page for tests/e2e/pass-sheet-scroll.spec.ts: a long, scrolled page with
// the real "Register a parking pass" sheet (frontend/src/ui/RegisterPassModal
// on frontend/src/ui/Sheet) over it, styled by frontend/dashboard.html's own
// stylesheet. Bundled by the spec with the frontend's esbuild; never shipped.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '../../frontend/src/ui/Toast.jsx';
import { RegisterPassModal } from '../../frontend/src/ui/RegisterPassModal.jsx';
import { ConfirmActionModal } from '../../frontend/src/ui/Dialog.jsx';

function Rows({ from, to }) {
  const rows = [];
  for (let i = from; i < to; i += 1) {
    rows.push(<p key={i} className="harness-row" data-row={i} style={{ margin: 0, padding: '18px 16px', borderBottom: '1px solid var(--border)' }}>Row {i}</p>);
  }
  return rows;
}

// ?pop=decline: the tow company's "Decline this request" dialog
// (ConfirmActionModal), drawn inside a .page-enter wrapper as the dashboard's
// tabs are, whose filled entrance animation makes it the containing block of
// a position: fixed child.
const POP = new URLSearchParams(window.location.search).get('pop');

function Page() {
  const [open, setOpen] = useState(false);
  const pop = POP === 'decline'
    ? <ConfirmActionModal plate="PNX4821" actionLabel="Decline this request" description="Tell the office why." confirmLabel="Decline request" confirmColor="#dc2626" requireReason reasonPlaceholder="Reason" onConfirm={() => setOpen(false)} onCancel={() => setOpen(false)} />
    : <RegisterPassModal prop={{ id: 'prop-norman', name: 'Norman Lofts' }} onClose={() => setOpen(false)} />;
  return (
    <ToastProvider>
      <div className="app theme-light" id="page">
        <div className={POP ? 'page-enter' : undefined}>
          <Rows from={0} to={30} />
          <button id="open" type="button" onClick={() => setOpen(true)} style={{ margin: 16, minHeight: 44 }}>{POP ? 'Decline' : 'Register a parking pass'}</button>
          <Rows from={30} to={80} />
          {open && pop}
        </div>
      </div>
    </ToastProvider>
  );
}

createRoot(document.getElementById('root')).render(<Page />);
