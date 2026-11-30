// ── "Register a parking pass": the sheet's pure half ────────────────────────
//
// src/ui/RegisterPassModal.jsx draws three steps over this model:
//   1. the plate (and a paper tag, with its optional expiry date)
//   2. the car: color, make and model (required at an apartment, rule R8)
//   3. the unit and how long, the optional name / phone / email, a summary
// then posts POST /visitor_passes/partner-register (requestBody below), the
// same endpoint and fields the old one-page form sent, plus the vehicle.
//
// Pure: scripts/passEntry.test.mjs drives every rule here.

import { normalizePlate, REGION_TOKENS } from '../shared/plate.js';
import { VEHICLE_COLORS, VEHICLE_MAKES, normalizeVehicleText, vehicleDescription } from '../shared/aptFlow.js';

export { VEHICLE_MAKES };

export const STEP_COUNT = 3;

/** The colors shown as chips first; "Other" opens the rest of the list. */
export const COMMON_COLORS = ['black', 'white', 'gray', 'silver', 'blue', 'red', 'green'];
/** The rest of the backend's list, behind "Other". */
export const MORE_COLORS = VEHICLE_COLORS.filter(c => c !== 'other' && !COMMON_COLORS.includes(c));
export const colorLabel = (c) => (c === 'other' ? 'Other' : c.charAt(0).toUpperCase() + c.slice(1));

/** How long the pass lasts. The endpoint takes 1 to 72 hours. */
export const DURATIONS = [
  { hours: 4, label: '4 hours' },
  { hours: 8, label: '8 hours' },
  { hours: 12, label: '12 hours' },
  { hours: 24, label: '1 day' },
  { hours: 48, label: '2 days' },
  { hours: 72, label: '3 days' },
];
export const DEFAULT_HOURS = 24;
export const durationLabel = (h) => (DURATIONS.find(d => d.hours === Number(h)) || {}).label || '';

export const LIMITS = { plate: 20, name: 120, unit: 60, vehicle: 40, phone: 40, email: 254 };

export const COPY = {
  title: 'Register a parking pass',
  stepLine: (n, propertyName) => [`Step ${n} of ${STEP_COUNT}`, propertyName].filter(Boolean).join(' · '),
  next: 'Next',
  submit: 'Register parking pass',
  submitting: 'Registering…',
  step1: 'What is the plate?',
  paperTag: 'It has a paper tag',
  tagExp: 'Tag expiration (optional)',
  tagExpHint: "Leave blank and we'll assume 30 days.",
  step2: 'What car is it?',
  color: 'Color',
  makeModel: 'Make and model',
  make: 'Make',
  model: 'Model',
  step3: 'Which unit, and for how long?',
  unit: 'Unit',
  howLong: 'How long',
  contactToggle: 'Add a name, phone or email',
  name: 'Name (optional)',
  namePlaceholder: 'Who is this pass for?',
  phone: 'Phone (optional)',
  email: 'Email (optional)',
  summaryLead: 'You are registering',
  registered: 'Registered',
  reference: (ref) => `Reference ${ref}`,
  another: 'Register another',
  done: 'Done',
  toast: 'Parking pass registered',
  errors: {
    plate: 'Enter the plate, like ABC1234.',
    plateState: 'That looks like a state. Enter the plate itself.',
    color: 'Pick the color.',
    make: 'Enter the make, like Honda.',
    model: 'Enter the model, like Civic.',
    email: 'Check the email address.',
    tagExp: 'Pick the date printed on the tag.',
    vehicle: 'Add the make, model and color.',
    notYours: 'This property is not on your account. Refresh the page and try again.',
    signedOut: 'You were signed out. Sign in again and try once more.',
    generic: 'Could not register the parking pass. Try again.',
  },
};

export function emptyPass() {
  return {
    plate: '', paperTag: false, tagExp: '',
    color: '', make: '', model: '',
    unit: '', stayHours: DEFAULT_HOURS, name: '', phone: '', email: '',
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The problems on one step, as {field: message}, in the order the step shows
 * its fields. Empty when the step can move on.
 */
export function stepErrors(step, f) {
  const e = {};
  if (step === 1) {
    const plate = normalizePlate(f.plate);
    if (plate.length < 2) e.plate = COPY.errors.plate;
    else if (REGION_TOKENS.has(plate)) e.plate = COPY.errors.plateState;
    if (f.paperTag && f.tagExp && !DATE_RE.test(f.tagExp)) e.tagExp = COPY.errors.tagExp;
  } else if (step === 2) {
    if (!VEHICLE_COLORS.includes(f.color)) e.color = COPY.errors.color;
    if (!normalizeVehicleText(f.make)) e.make = COPY.errors.make;
    if (!normalizeVehicleText(f.model)) e.model = COPY.errors.model;
  } else if (step === 3) {
    if (String(f.email || '').trim() && !EMAIL_RE.test(String(f.email).trim())) e.email = COPY.errors.email;
  }
  return e;
}

/** The first step (1–3) with a problem, or 0 when the whole pass is ready. */
export function firstBadStep(f) {
  for (let s = 1; s <= STEP_COUNT; s += 1) if (Object.keys(stepErrors(s, f)).length) return s;
  return 0;
}

const blank = (v) => (String(v ?? '').trim() || null);

/** The POST body. Every field the old form sent, plus the vehicle. */
export function requestBody(propertyId, f, idempotencyKey) {
  return {
    property_id: propertyId,
    plate_text: normalizePlate(f.plate),
    visitor_name: blank(f.name),
    host_unit: blank(f.unit),
    phone: blank(f.phone),
    email: blank(f.email),
    stay_hours: parseInt(f.stayHours, 10),
    is_temp_tag: !!f.paperTag,
    tag_expiration: (f.paperTag && f.tagExp) ? f.tagExp : null,
    vehicle_make: normalizeVehicleText(f.make),
    vehicle_model: normalizeVehicleText(f.model),
    vehicle_color: f.color,
    submission_idempotency_key: idempotencyKey,
  };
}

/** "black Honda Civic · Unit 214 · 1 day" for the summary card. */
export function summaryLine(f) {
  const unit = String(f.unit || '').trim();
  return [vehicleDescription(f), unit ? `Unit ${unit}` : '', durationLabel(f.stayHours)].filter(Boolean).join(' · ');
}

/** "Unit 214 · until Dec 1, 3:00 PM" on the done screen. */
export function doneLine(res, f, locale) {
  const unit = String(f.unit || '').trim();
  let until = '';
  if (res && res.valid_until) {
    const d = new Date(res.valid_until);
    if (!Number.isNaN(d.getTime())) {
      until = `until ${d.toLocaleString(locale || [], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
    }
  }
  return [unit ? `Unit ${unit}` : '', until].filter(Boolean).join(' · ');
}

const VEHICLE_FIELD = { vehicle_make: 'make', vehicle_model: 'model', vehicle_color: 'color' };
const BODY_FIELD = {
  plate_text: [1, 'plate', COPY.errors.plate],
  tag_expiration: [1, 'tagExp', COPY.errors.tagExp],
  vehicle_make: [2, 'make', COPY.errors.make],
  vehicle_model: [2, 'model', COPY.errors.model],
  vehicle_color: [2, 'color', COPY.errors.color],
  email: [3, 'email', COPY.errors.email],
};

/**
 * A failed POST as {step, field, message}: the step to go back to, the field
 * to mark (or null) and the sentence to show. Never a raw code.
 */
export function registerError(err) {
  const status = err && err.status;
  const code = err && typeof err.code === 'string' ? err.code : '';
  const body = (err && err.body) || null;
  if (code === 'vehicle_required') {
    const missing = Array.isArray(body && body.missing) ? body.missing : [];
    const field = VEHICLE_FIELD[missing[0]] || 'make';
    return { step: 2, field, message: COPY.errors.vehicle };
  }
  if (code === 'vehicle_color_invalid') return { step: 2, field: 'color', message: COPY.errors.color };
  if (code === 'plate_text too short') return { step: 1, field: 'plate', message: COPY.errors.plate };
  if (status === 404) return { step: 3, field: null, message: COPY.errors.notYours };
  if (status === 401) return { step: 3, field: null, message: COPY.errors.signedOut };
  if (status === 422 && body && Array.isArray(body.detail)) {
    for (const d of body.detail) {
      const loc = Array.isArray(d && d.loc) ? d.loc : [];
      const hit = BODY_FIELD[loc[loc.length - 1]] || BODY_FIELD[loc[1]];
      if (hit) return { step: hit[0], field: hit[1], message: hit[2] };
    }
  }
  return { step: 3, field: null, message: COPY.errors.generic };
}

/**
 * onKeyDown for the last step's text boxes. That step's form submit registers
 * the pass (auto-approved, live at once), and a phone's "done" key is Enter:
 * someone putting the keyboard away to pick how long would register a 1-day
 * pass on the spot. So Enter there only puts the keyboard away; the footer
 * button is the one way to register. Leaves an IME composition alone.
 */
export function enterClosesKeyboard(e) {
  if (!e || e.key !== 'Enter') return;
  const native = e.nativeEvent || e;
  if (native.isComposing || native.keyCode === 229) return;
  e.preventDefault();
  if (e.currentTarget && typeof e.currentTarget.blur === 'function') e.currentTarget.blur();
}
