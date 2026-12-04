// ── The office's full control over a parking pass, pure half ──
//
// Owner, 2026-12-03: "the office should have complete control over a pass
// adding removing anything else, adding another vehicle to a resident pass".
// The leasing office (an admin or manager of the property) and LotLogic can,
// from the office dashboard:
//   * give a parking pass: a Resident's (approved at once) or a Visitor's
//     (active at once, ending when the office says);
//   * edit anything on a pass: plate, rear plate, the car, unit, name, phone,
//     email, and a Visitor's end time (longer or shorter, up to 365 days);
//   * add another vehicle to a Resident's unit, over the unit's limit when the
//     office says so after being told plainly;
//   * remove a pass (the existing void route) and restore one that was
//     removed, denied or (a Visitor's) ended.
//
// Routes (lotlogic-backend routers/office_passes.py, feat/office-pass-control):
//   GET   /apartment/passes/unit-vehicles?property_id=&unit=
//   POST  /apartment/passes/resident
//   POST  /apartment/passes/resident/{id}/vehicles
//   POST  /apartment/passes/guest
//   PATCH /apartment/passes/{kind}/{id}
//   POST  /apartment/passes/{kind}/{id}/restore
// `kind` is the API word, `resident` | `guest`; the screen says Resident /
// Visitor (the office-dashboard exception of the naming rule). Everything a
// sheet decides without a DOM lives here; scripts/officePasses.test.mjs covers it.

import { VEHICLE_COLORS } from '../shared/aptFlow.js';
import { fmtETStamp } from './holdTime.js';
import { holderName, plateText, unitLabel, unitText } from './permitsQueue.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;
/** The longest a Visitor's parking pass may run from now (the backend's hard cap). */
export const MAX_DAYS = 365;
export const MAX_HOURS = MAX_DAYS * 24;

/** What the office reads for each API kind. */
export const KIND_WORD = Object.freeze({ resident: 'Resident', guest: 'Visitor' });

/** How long a Visitor's parking pass runs from now; `null` hours is "pick a date and time". */
export const END_CHOICES = Object.freeze([
  { id: '4h', hours: 4, label: '4 hours' },
  { id: '1d', hours: 24, label: '1 day' },
  { id: '3d', hours: 72, label: '3 days' },
  { id: '1w', hours: 168, label: '1 week' },
  { id: '30d', hours: 720, label: '30 days' },
  { id: 'pick', hours: null, label: 'Pick a date' },
]);

export const FIELD_MAX = Object.freeze({ plate: 20, name: 120, unit: 60, vehicle: 40, phone: 40, email: 254 });

const str = (v) => String(v ?? '').trim();

/** `resident` | `guest` for a permits row (`kind`), a presence pass (`long_term`), or a kind word. */
export function passKind(rowOrKind) {
  if (rowOrKind === 'resident' || rowOrKind === 'guest') return rowOrKind;
  const k = rowOrKind?.kind;
  if (k === 'resident' || k === 'long_term') return 'resident';
  if (k === 'guest' || k === 'short_term') return 'guest';
  return null;
}

/** Upper-case letters and digits, as the backend stores a plate. */
export function cleanPlate(text) {
  return String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ── The datetime-local box (the browser's own time zone, as the office reads it) ──

const pad = (n) => String(n).padStart(2, '0');

/** `ms` → `"2026-11-17T15:30"` for an <input type="datetime-local">; '' when unknown. */
export function toLocalInput(ms) {
  const t = typeof ms === 'number' ? ms : Date.parse(ms ?? '');
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `"2026-11-17T15:30"` → ms in the browser's zone; null when it is not a full date and time. */
export function fromLocalInput(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return Number.isFinite(d.getTime()) ? d.getTime() : null;
}

// ── The form ──────────────────────────────────────────────────

/**
 * The fields every sheet edits. `seed` pre-fills them: a permits row (a pass
 * to edit, or the ended pass of a car that is back), or `{plate}` from a car.
 */
export function formFrom(seed = {}, { kind = null, nowMs = Date.now() } = {}) {
  const k = passKind(kind) || passKind(seed) || 'resident';
  const until = Date.parse(seed?.valid_until ?? '');
  const live = Number.isFinite(until) && until > nowMs;
  return {
    kind: k,
    plate: cleanPlate(seed?.plate_text ?? seed?.plate),
    backPlate: cleanPlate(seed?.back_plate),
    color: VEHICLE_COLORS.includes(str(seed?.vehicle_color).toLowerCase()) ? str(seed?.vehicle_color).toLowerCase() : '',
    make: str(seed?.vehicle_make),
    model: str(seed?.vehicle_model),
    name: str(seed?.holder_name ?? seed?.visitor_name ?? seed?.name),
    unit: str(seed?.unit_number ?? seed?.host_unit ?? seed?.unit),
    phone: str(seed?.phone),
    email: str(seed?.email),
    // A live pass keeps its own end on the date box; anything else starts at 1 day.
    end: live ? 'pick' : '1d',
    until: live ? toLocalInput(until) : '',
  };
}

/** The end of a Visitor's pass the form names, as ms; null when it names none. */
export function endMs(f, nowMs = Date.now()) {
  const choice = END_CHOICES.find(c => c.id === f?.end);
  if (choice && choice.hours) return nowMs + choice.hours * HOUR;
  return fromLocalInput(f?.until);
}

const ERR = {
  plate: 'Enter the plate: at least 2 letters or numbers.',
  backPlate: 'The rear plate has to be different from the front plate.',
  color: 'Choose the car’s color.',
  make: 'Enter the make, like Honda.',
  model: 'Enter the model, like Civic.',
  name: 'Enter a name.',
  unit: 'Enter the unit.',
  email: 'Check the email address.',
  endMissing: 'Choose when the parking pass ends.',
  endPast: 'That time has already passed. Choose a later one.',
  endFar: `A parking pass can run at most ${MAX_DAYS} days from now.`,
};

/**
 * `{field: sentence}` for what is missing or wrong. `mode` is `give`, `edit`
 * or `vehicle` (add another vehicle: only the car's own fields). On `edit`,
 * pass the pass being edited as `row`: a pass registered before the car's
 * color, make and model were kept apart has none of them, so they are asked
 * for only when the office changes one of them (as the server does).
 */
export function formErrors(mode, f, nowMs = Date.now(), { row = null } = {}) {
  const e = {};
  const plate = cleanPlate(f?.plate);
  if (plate.length < 2) e.plate = ERR.plate;
  if (f?.backPlate && cleanPlate(f.backPlate) === plate && plate) e.backPlate = ERR.backPlate;
  let carChanged = true;
  if (mode === 'edit' && row) {
    const before = formFrom(row, { kind: passKind(row), nowMs });
    carChanged = f?.color !== before.color || str(f?.make) !== before.make || str(f?.model) !== before.model;
  }
  if (carChanged) {
    if (!VEHICLE_COLORS.includes(f?.color)) e.color = ERR.color;
    if (!str(f?.make)) e.make = ERR.make;
    if (!str(f?.model)) e.model = ERR.model;
  }
  if (mode === 'vehicle') return e;
  if (!str(f?.name)) e.name = ERR.name;
  if (!str(f?.unit)) e.unit = ERR.unit;
  if (str(f?.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str(f.email))) e.email = ERR.email;
  if (f?.kind === 'guest') {
    const end = endMs(f, nowMs);
    if (end === null) e.end = ERR.endMissing;
    else if (end <= nowMs) e.end = ERR.endPast;
    else if (end - nowMs > MAX_DAYS * DAY) e.end = ERR.endFar;
  }
  return e;
}

const vehicleOf = (f) => ({ vehicle_make: str(f.make), vehicle_model: str(f.model), vehicle_color: f.color });
const optional = (v) => (str(v) ? str(v) : undefined);

/** The body of POST /apartment/passes/resident or /guest. */
export function giveBody(propertyId, f, { override = false, nowMs = Date.now() } = {}) {
  const common = {
    property_id: propertyId,
    plate_text: cleanPlate(f.plate),
    back_plate: optional(cleanPlate(f.backPlate)),
    ...vehicleOf(f),
    phone: optional(f.phone),
    email: optional(f.email),
  };
  if (f.kind === 'guest') {
    const choice = END_CHOICES.find(c => c.id === f.end);
    const end = choice?.hours ? { hours: choice.hours } : { valid_until: new Date(endMs(f, nowMs)).toISOString() };
    return { ...common, visitor_name: str(f.name), host_unit: str(f.unit), ...end };
  }
  return { ...common, holder_name: str(f.name), unit_number: str(f.unit), ...(override ? { override_unit_limit: true } : {}) };
}

/** The body of POST /apartment/passes/resident/{id}/vehicles. */
export function vehicleBody(f, { override = false } = {}) {
  return {
    plate_text: cleanPlate(f.plate),
    back_plate: optional(cleanPlate(f.backPlate)),
    ...vehicleOf(f),
    ...(override ? { override_unit_limit: true } : {}),
  };
}

/**
 * The PATCH body: only what the office changed against `row`. A cleared rear
 * plate, phone or email is sent as null (the server clears it). `{}` means
 * nothing changed (the server would answer 422 no_changes).
 */
export function editBody(row, f, { override = false, nowMs = Date.now() } = {}) {
  const kind = passKind(row);
  const before = formFrom(row, { kind, nowMs });
  const out = {};
  const plate = cleanPlate(f.plate);
  if (plate !== cleanPlate(row?.plate_text)) out.plate_text = plate;
  const back = cleanPlate(f.backPlate);
  if (back !== cleanPlate(row?.back_plate)) out.back_plate = back || null;
  if (f.color !== before.color) out.vehicle_color = f.color;
  if (str(f.make) !== before.make) out.vehicle_make = str(f.make);
  if (str(f.model) !== before.model) out.vehicle_model = str(f.model);
  if (str(f.phone) !== before.phone) out.phone = str(f.phone) || null;
  if (str(f.email) !== before.email) out.email = str(f.email) || null;
  if (kind === 'resident') {
    if (str(f.name) !== before.name) out.holder_name = str(f.name);
    if (str(f.unit) !== before.unit) out.unit_number = str(f.unit);
  } else {
    if (str(f.name) !== before.name) out.visitor_name = str(f.name);
    if (str(f.unit) !== before.unit) out.host_unit = str(f.unit);
    const end = endMs(f, nowMs);
    const was = Date.parse(row?.valid_until ?? '');
    // The date box shows minutes, so an untouched end compares to the minute.
    const same = f.end === 'pick' && Number.isFinite(was) && toLocalInput(was) === f.until;
    if (end !== null && !same) out.valid_until = new Date(end).toISOString();
  }
  if (Object.keys(out).length && override) out.override_unit_limit = true;
  return out;
}

// ── Which actions a pass has ──────────────────────────────────

const RESIDENT_RESTORABLE = new Set(['void', 'voided', 'rejected']);
const GUEST_RESTORABLE = new Set(['void', 'voided', 'rejected', 'cancelled', 'expired']);

/** A pass still in service (live or waiting): it can be edited and removed. */
export function isLive(row, nowMs = Date.now()) {
  const kind = passKind(row);
  if (kind === 'resident') return row?.active !== false && (row?.status === 'approved' || row?.status === 'pending');
  if (kind === 'guest') {
    if (row?.status === 'pending') return true;
    const until = Date.parse(row?.valid_until ?? '');
    return row?.status === 'active' && !(Number.isFinite(until) && until <= nowMs);
  }
  return false;
}

/**
 * Removed, denied or (a Visitor's) ended: the office can bring it back. Towed and revoked stay.
 * A Visitor's pass past its end that the expiry sweep has not marked yet (still `active`)
 * counts as ended: the server's restore takes it, with a new end.
 */
export function canRestore(row, nowMs = Date.now()) {
  const kind = passKind(row);
  if (kind === 'resident') return RESIDENT_RESTORABLE.has(row?.status) || row?.active === false;
  if (kind === 'guest') {
    if (GUEST_RESTORABLE.has(row?.status)) return true;
    const until = Date.parse(row?.valid_until ?? '');
    return row?.status === 'active' && Number.isFinite(until) && until <= nowMs;
  }
  return false;
}

/** A Visitor's pass whose own end has passed must be given a new one to come back. */
export function restoreNeedsEnd(row, nowMs = Date.now()) {
  if (passKind(row) !== 'guest') return false;
  const until = Date.parse(row?.valid_until ?? '');
  return !(Number.isFinite(until) && until > nowMs);
}

/** The body of POST …/restore. */
export function restoreBody(row, f, { override = false, nowMs = Date.now() } = {}) {
  const out = {};
  if (restoreNeedsEnd(row, nowMs)) {
    const choice = END_CHOICES.find(c => c.id === f?.end);
    if (choice?.hours) out.hours = choice.hours;
    else out.valid_until = new Date(endMs(f, nowMs)).toISOString();
  }
  if (override) out.override_unit_limit = true;
  return out;
}

// ── Paths ─────────────────────────────────────────────────────

const enc = encodeURIComponent;
export const paths = Object.freeze({
  unitVehicles: (propertyId, unit) => `/apartment/passes/unit-vehicles?property_id=${enc(propertyId)}&unit=${enc(unit)}`,
  give: (kind) => `/apartment/passes/${kind === 'guest' ? 'guest' : 'resident'}`,
  vehicle: (id) => `/apartment/passes/resident/${enc(id)}/vehicles`,
  edit: (row) => `/apartment/passes/${passKind(row)}/${enc(row.id)}`,
  restore: (row) => `/apartment/passes/${passKind(row)}/${enc(row.id)}/restore`,
});

// ── The unit's limit ──────────────────────────────────────────

const vehicles = (n) => `${n} ${n === 1 ? 'vehicle' : 'vehicles'}`;

/**
 * The question the office answers before going over a unit's limit:
 * "Unit 214 already has 1 of 1 vehicle. Add this one anyway?"
 * `limit` is the 409's `{unit, registered, limit}` (registered before this one).
 */
export function limitQuestion(limit, action = 'add') {
  const unit = unitLabel(limit?.unit);
  const has = Number(limit?.registered) || 0;
  const cap = Number(limit?.limit);
  const count = Number.isFinite(cap) && cap > 0 ? `${has} of ${vehicles(cap)}` : vehicles(has);
  const ask = { add: 'Add this one anyway?', move: 'Move this one there anyway?', restore: 'Restore this one anyway?' }[action] || 'Add this one anyway?';
  return `${unit} already has ${count}. ${ask}`;
}

/** The yes button under that question. */
export function limitYes(action = 'add') {
  return { add: 'Add anyway', move: 'Move anyway', restore: 'Restore anyway' }[action] || 'Add anyway';
}

/**
 * Before adding a vehicle: what the unit has now, from GET unit-vehicles.
 * "Unit 214 has 1 of 1 vehicle. This one will go over its limit." / "Unit 214 has 1 of 2 vehicles."
 */
export function unitNowLine(uv) {
  if (!uv) return null;
  const unit = unitLabel(uv.unit);
  const has = Number(uv.registered) || 0;
  const cap = Number(uv.limit);
  if (!Number.isFinite(cap) || cap <= 0 || uv.limit == null) return { text: `${unit} has ${vehicles(has)}.`, over: false };
  const over = has >= cap;
  return { text: `${unit} has ${has} of ${vehicles(cap)}.${over ? ' This one will go over its limit.' : ''}`, over };
}

/** After a write: the unit's count when it is now over its limit, else ''. */
export function overLimitAfter(uv) {
  if (!uv || !uv.over_limit) return '';
  return `${unitLabel(uv.unit)} now has ${vehicles(Number(uv.registered) || 0)}; its limit is ${Number(uv.limit)}.`;
}

// ── Errors ────────────────────────────────────────────────────

const VEHICLE_FIELD = { vehicle_make: 'make', vehicle_model: 'model', vehicle_color: 'color' };

/**
 * One failure in plain words: `{text, field?, limit?, refresh?}`.
 *   * `limit`: the unit is full; ask the office, then resend with the override.
 *   * `field`: the form field the sentence belongs beside.
 *   * `refresh`: the pass changed or left under the office; the list reads again.
 */
export function passError(err) {
  const status = err?.status;
  const body = err?.body || {};
  const code = typeof err?.code === 'string' ? err.code : typeof body.detail === 'string' ? body.detail : '';
  if (!status) return { text: 'Couldn’t reach LotLogic. Check the connection and try again.' };
  if (code === 'unit_vehicle_limit') {
    return { limit: { unit: body.unit ?? '', registered: body.registered ?? 0, limit: body.limit ?? null }, text: limitQuestion(body) };
  }
  if (code.startsWith('PLATE_HOLD')) return { field: 'plate', text: 'This plate can’t get a new parking pass yet: it is on a 24-hour hold after its last one.' };
  switch (code) {
    case 'plate_invalid': return { field: 'plate', text: ERR.plate };
    case 'back_plate_invalid': return { field: 'backPlate', text: 'Check the rear plate: letters and numbers only.' };
    case 'back_plate_same_as_front': return { field: 'backPlate', text: ERR.backPlate };
    case 'vehicle_required': {
      const first = Array.isArray(body.missing) ? VEHICLE_FIELD[body.missing[0]] : null;
      return { field: first || 'make', text: 'Enter the car’s color, make and model.' };
    }
    case 'vehicle_color_invalid': return { field: 'color', text: ERR.color };
    case 'holder_name_required':
    case 'visitor_name_required': return { field: 'name', text: ERR.name };
    case 'unit_required': return { field: 'unit', text: ERR.unit };
    case 'end_time_required':
    case 'end_time_ambiguous': return { field: 'end', text: ERR.endMissing };
    case 'valid_until_in_past': return { field: 'end', text: ERR.endPast };
    case 'valid_until_too_far':
    case 'hours_out_of_range': return { field: 'end', text: ERR.endFar };
    case 'plate_already_active': {
      const unit = str(body.unit_number);
      const who = str(body.holder_name);
      const whose = [unit ? unitLabel(unit) : '', who].filter(Boolean).join(', ');
      return { field: 'plate', text: `This plate already has a parking pass${whose ? ` (${whose})` : ''}. Change that one instead.` };
    }
    case 'visitor_pass_active': {
      const until = fmtETStamp(body.valid_until);
      return { field: 'plate', text: `This plate already has a parking pass${until ? ` until ${until}` : ''}. Change that one instead.` };
    }
    case 'no_changes': return { text: 'Nothing changed.' };
    case 'pass_is_void': return { refresh: true, text: 'This parking pass was removed. Restore it first, then change it.' };
    case 'pass_not_removed': return { refresh: true, text: 'This parking pass is already in use, so there is nothing to restore.' };
    case 'pass_not_restorable': return { refresh: true, text: 'A parking pass that ended in a tow or was revoked can’t be restored.' };
    case 'pass_not_editable': return { refresh: true, text: 'A parking pass that ended in a tow or was revoked can’t be changed.' };
    case 'pass_pending': return { field: 'end', text: 'This parking pass is still waiting for approval. Approve it first, then change when it ends.' };
    case 'source_pass_not_active': return { refresh: true, text: 'This parking pass isn’t active. Restore or approve it first, then add another vehicle.' };
    case 'valid_until_timezone_required': return { field: 'end', text: ERR.endMissing };
    case 'field_not_editable': return { text: 'That can’t be changed on this parking pass.' };
    default: break;
  }
  if (status === 404) return { refresh: true, text: 'This parking pass is gone or you can no longer change it. The list has been read again.' };
  if (status === 422) return { text: `Something in the form isn’t right${err?.message ? `: ${err.message}` : '.'}` };
  if (status === 403) return { text: 'Only an admin or manager of the property can change parking passes.' };
  return { text: 'Couldn’t save. Try again.' };
}

// ── What the office is told after it worked ────────────────────

/** "VIS4821 · Unit 214 · Pat Example" for the top of a sheet. */
export function passLine(row) {
  const unit = unitText(row);
  return [plateText(row), unit ? unitLabel(unit) : null, holderName(row) || null].filter(Boolean).join(' · ');
}

/** The sentence after a give, an edit, an added vehicle or a restore. */
export function doneText(action, out, { plate = '' } = {}) {
  const pass = out?.pass || {};
  const kind = passKind(out?.kind) || passKind(pass);
  const p = str(pass.plate_text) || cleanPlate(plate) || 'The car';
  const unit = str(pass.unit_number ?? pass.host_unit);
  const until = kind === 'guest' ? fmtETStamp(pass.valid_until) : '';
  const over = overLimitAfter(out?.unit_vehicles);
  const tail = over ? ` ${over}` : '';
  if (action === 'give') {
    if (kind === 'guest') return `${p} has a parking pass${until ? ` until ${until}` : ''}${unit ? `, visiting ${unitLabel(unit)}` : ''}.`;
    return `${p} has a parking pass${unit ? ` for ${unitLabel(unit)}` : ''}.${tail}`;
  }
  if (action === 'vehicle') return `${p} added to ${unit ? unitLabel(unit) : 'the unit'}.${tail}`;
  if (action === 'restore') return `${p} has its parking pass back${until ? ` until ${until}` : ''}.${tail}`;
  return `Saved. ${p}’s parking pass is up to date.${tail}`;
}
