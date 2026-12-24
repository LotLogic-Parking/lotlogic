import React from 'react';
import { Sheet } from '../../ui/Sheet.jsx';
import { lazyPage } from '../../lib/lazyPage.js';
import { getOfficePass } from '../../lib/cameras.js';
import { CameraMotion } from '../CameraMotion.jsx';

// ── A property office's PTZ camera: live view, pan/tilt, and its motion recordings ──
// Today's camera button (e.g. "Dumpster" at Norman Lofts) opens this. The live view is
// LotLogic's own (LiveCameras), on a pass that opens only this property's cameras.
// Below it, the property's motion recordings (CameraMotion).

const LiveCameras = lazyPage(() => import('../LiveCameras.jsx'));

export function OfficeCameraSheet({ property, title, onClose }) {
  return (
    <Sheet title={title} onClose={onClose} testId="office-camera-sheet">
      <React.Suspense fallback={<p className="ocs-note">Loading the camera…</p>}>
        <LiveCameras propertyId={property?.id} passFor={getOfficePass} />
      </React.Suspense>
      <CameraMotion propertyId={property?.id} />
    </Sheet>
  );
}
