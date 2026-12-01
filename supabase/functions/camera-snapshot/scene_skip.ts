// Static-scene skip ("structure" detector) for timed-snapshot cameras.
//
// Why: the Mayfield exit camera posts a timed 1280x960 frame every ~4 s and
// about 90% of them show an empty road, each one paying for a Plate
// Recognizer call. This module decides whether a frame is unchanged from a
// recent frame that PR confirmed EMPTY; if so the caller may skip PR.
//
// Safety posture: a missed LEAVING car leaves a resident's visit open, which
// is far worse than paying for a read. Every unclear case calls PR:
//   - no fresh reference, a dark current frame, an unreadable state, a JPEG
//     that did not decode, or any exception (the caller fails open);
//   - a reference only comes from a successful, parsed, EMPTY PR response
//     (observe), never from a skipped frame, an error or an inherit path;
//   - a random audit fraction of would-be-skipped frames still go to PR, and
//     any plate on one of them disables skipping for the camera (caller).
//
// Port of the offline-validated Python reference
// (mayfield/detectors/structure.py) with the reviewer's required changes:
// C = 8 day and night, never skip a dark current frame, two-sided staleness,
// per-camera top-row mask, references written only after an empty PR read.
// Replay on 24 h of this camera (6415 frames): 55.1% of empty frames skipped,
// 0 of 1104 plate frames skipped, 0 of 77 passes lost; 0/0 still holds at
// 0.7x and 0.5x simulated scene contrast.
//
// Everything below is pure and deterministic. The score is integer tile sums
// plus one float64 division per tile and a sequential float64 sum, in exactly
// the order of the Python reference, so the two agree bit-for-bit on the same
// luma grid (scene_skip.test.ts checks this against Python fixtures).

// ── Geometry ──────────────────────────────────────────────────────────────
export const GRID_W = 160;
export const GRID_H = 120;
export const Q_W = 80;   // after 2x2 downsample
export const Q_H = 60;
export const TILE = 5;
export const TILE_COLS = Q_W / TILE; // 16
export const TILE_ROWS = Q_H / TILE; // 12
const TILE_N = TILE * TILE;          // 25

// ── Tuning (validated offline; deliberately not env knobs) ────────────────
export const SCENE = {
  c: 8,                       // SSIM stabiliser, day
  cNight: 8,                  // SSIM stabiliser when either frame is dark
  floor: 0.25,                // per-tile dead band
  threshold: 0.3,             // skip iff min score < threshold (strict)
  darkSum: 50 * GRID_W * GRID_H, // full-grid luma sum below this = dark (mean < 50)
  maxRefs: 2,
  maxAgeMs: 600_000,          // a reference is fresh iff 0 <= now - ref.t <= this
  cooldownMs: 60_000,         // no new reference within this long after a plate read
} as const;

// 6-bit square-root companding table: LUT[v] = floor(63*sqrt(v/255) + 0.5).
// Its values sum to 10742 (port check).
export const LUT: Uint8Array = (() => {
  const t = new Uint8Array(256);
  for (let v = 0; v < 256; v++) t[v] = Math.floor(63 * Math.sqrt(v / 255) + 0.5);
  return t;
})();

// ── Luma grid ─────────────────────────────────────────────────────────────

/**
 * Rec.601 luma (0.299R + 0.587G + 0.114B) box-averaged over a 160x120 grid of
 * equal cells (8x8 px at 1280x960). Cell i spans pixels
 * floor(i*W/160) .. floor((i+1)*W/160) - 1 (same for rows). Rounded to the
 * nearest integer (ties to even), clamped to 0..255. Row-major, 120 rows of
 * 160. Throws for frames smaller than the grid (the caller then calls PR).
 */
export function lumaGrid(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < GRID_W || height < GRID_H) {
    throw new Error(`lumaGrid: frame ${width}x${height} smaller than ${GRID_W}x${GRID_H}`);
  }
  if (rgba.length < width * height * 4) throw new Error("lumaGrid: rgba buffer too short");
  const xs = new Int32Array(GRID_W + 1);
  for (let i = 0; i <= GRID_W; i++) xs[i] = Math.floor((i * width) / GRID_W);
  const out = new Uint8Array(GRID_W * GRID_H);
  // Integer luma x1000 (299R + 587G + 114B): exact sums, so the mean and its
  // rounding are exact too (float64 holds these integers exactly).
  const acc = new Float64Array(GRID_W);
  for (let j = 0; j < GRID_H; j++) {
    const y0 = Math.floor((j * height) / GRID_H);
    const y1 = Math.floor(((j + 1) * height) / GRID_H);
    acc.fill(0);
    for (let y = y0; y < y1; y++) {
      const rowBase = y * width * 4;
      for (let i = 0; i < GRID_W; i++) {
        let s = 0;
        const pEnd = rowBase + xs[i + 1] * 4;
        for (let p = rowBase + xs[i] * 4; p < pEnd; p += 4) {
          s += 299 * rgba[p] + 587 * rgba[p + 1] + 114 * rgba[p + 2];
        }
        acc[i] += s;
      }
    }
    const rows = y1 - y0;
    for (let i = 0; i < GRID_W; i++) {
      const den = rows * (xs[i + 1] - xs[i]) * 1000;
      out[j * GRID_W + i] = roundDivHalfEven(acc[i], den);
    }
  }
  return out;
}

// round(num / den) with ties to even (np.rint), for non-negative integers.
function roundDivHalfEven(num: number, den: number): number {
  const q = Math.floor(num / den);
  const twiceRem = 2 * (num - q * den);
  const v = twiceRem > den ? q + 1 : twiceRem < den ? q : (q % 2 === 0 ? q : q + 1);
  return v > 255 ? 255 : v;
}

// ── Features ──────────────────────────────────────────────────────────────

export type Prepped = { q: Uint8Array; dark: boolean }; // q: 60x80 values 0..63

/** 2x2 downsample with rounding, sqrt companding, dark flag from the full grid. */
export function prep(grid: Uint8Array): Prepped {
  if (grid.length !== GRID_W * GRID_H) throw new Error(`prep: grid length ${grid.length}`);
  const q = new Uint8Array(Q_W * Q_H);
  for (let y = 0; y < Q_H; y++) {
    const r0 = 2 * y * GRID_W, r1 = r0 + GRID_W;
    for (let x = 0; x < Q_W; x++) {
      const c = 2 * x;
      const s = grid[r0 + c] + grid[r1 + c] + grid[r0 + c + 1] + grid[r1 + c + 1];
      q[y * Q_W + x] = LUT[(s + 2) >> 2];
    }
  }
  let sum = 0;
  for (let i = 0; i < grid.length; i++) sum += grid[i];
  return { q, dark: sum < SCENE.darkSum };
}

/**
 * Change score of `cur` vs `ref`: sum over 5x5 tiles of
 * max(0, 1 - (2cov+C)/(va+vb+C) - floor), from exact integer tile sums.
 * In day mode (neither frame dark) the top `maskTopRows` tile rows count 0.
 * Higher = more change. Bit-exact with structure.py for the same inputs.
 */
export function scorePair(cur: Prepped, ref: Prepped, maskTopRows: number): number {
  const a = cur.q, b = ref.q;
  const eitherDark = cur.dark || ref.dark;
  const C = eitherDark ? SCENE.cNight : SCENE.c;
  const n = TILE_N;
  const nnC = n * n * C;
  const masked = eitherDark ? 0 : maskTopRows;
  let s = 0.0;
  for (let ty = 0; ty < TILE_ROWS; ty++) {
    for (let tx = 0; tx < TILE_COLS; tx++) {
      if (ty < masked) continue; // f = 0; adding 0.0 would not change s
      let Sa = 0, Sb = 0, Saa = 0, Sbb = 0, Sab = 0;
      for (let dy = 0; dy < TILE; dy++) {
        const row = (ty * TILE + dy) * Q_W + tx * TILE;
        for (let dx = 0; dx < TILE; dx++) {
          const va = a[row + dx], vb = b[row + dx];
          Sa += va; Sb += vb; Saa += va * va; Sbb += vb * vb; Sab += va * vb;
        }
      }
      const num = 2 * (n * Sab - Sa * Sb) + nnC;
      const den = (n * Saa - Sa * Sa) + (n * Sbb - Sb * Sb) + nnC;
      const f = 1.0 - num / den - SCENE.floor;
      if (f > 0) s += f;
    }
  }
  return s;
}

// ── State ─────────────────────────────────────────────────────────────────

export type SceneRef = { t: number; dark: boolean; q: Uint8Array }; // t = server ms
export type SceneState = {
  lastPlateT: number; // server ms of the last PR read with any result; -Infinity = never
  refs: SceneRef[];   // oldest first, at most SCENE.maxRefs
};

export const emptySceneState = (): SceneState => ({ lastPlateT: -Infinity, refs: [] });

// Packed layout (little-endian):
//   [0]      format = 1
//   [1]      reference count (0..2)
//   [2..10)  lastPlateT, float64 ms (-Infinity = never)
//   per reference: float64 t ms, 1 byte dark (0/1), 3600 bytes of 4800 6-bit
//   values as a bit stream (value i occupies bits 6i..6i+5; bit k is bit
//   k&7 of byte k>>3) -- the same bit order as structure.py's pack().
// Two references = 2 + 8 + 2 * 3609 = 7228 bytes.
const FORMAT = 1;
const HEADER = 10;
const Q_BYTES = (Q_W * Q_H * 6) / 8; // 3600
const REF_BYTES = 8 + 1 + Q_BYTES;

export function pack6(q: Uint8Array): Uint8Array {
  const out = new Uint8Array(Q_BYTES);
  for (let i = 0; i < q.length; i++) {
    const v = q[i] & 63;
    for (let k = 0; k < 6; k++) {
      if ((v >> k) & 1) {
        const pos = i * 6 + k;
        out[pos >> 3] |= 1 << (pos & 7);
      }
    }
  }
  return out;
}

export function unpack6(b: Uint8Array): Uint8Array {
  const q = new Uint8Array(Q_W * Q_H);
  for (let i = 0; i < q.length; i++) {
    let v = 0;
    for (let k = 0; k < 6; k++) {
      const pos = i * 6 + k;
      v |= ((b[pos >> 3] >> (pos & 7)) & 1) << k;
    }
    q[i] = v;
  }
  return q;
}

export function packState(s: SceneState): Uint8Array {
  if (s.refs.length > SCENE.maxRefs) throw new Error("packState: too many references");
  const out = new Uint8Array(HEADER + s.refs.length * REF_BYTES);
  const dv = new DataView(out.buffer);
  out[0] = FORMAT;
  out[1] = s.refs.length;
  dv.setFloat64(2, s.lastPlateT, true);
  let off = HEADER;
  for (const r of s.refs) {
    dv.setFloat64(off, r.t, true);
    out[off + 8] = r.dark ? 1 : 0;
    out.set(pack6(r.q), off + 9);
    off += REF_BYTES;
  }
  return out;
}

/** Throws on anything malformed; the caller then never skips on it. */
export function unpackState(b: Uint8Array): SceneState {
  if (b.length < HEADER || b[0] !== FORMAT) throw new Error("scene state: bad header");
  const count = b[1];
  if (count > SCENE.maxRefs || b.length !== HEADER + count * REF_BYTES) throw new Error("scene state: bad length");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const lastPlateT = dv.getFloat64(2, true);
  if (!(Number.isFinite(lastPlateT) || lastPlateT === -Infinity)) throw new Error("scene state: bad last_plate_t");
  const refs: SceneRef[] = [];
  let off = HEADER;
  for (let i = 0; i < count; i++) {
    const t = dv.getFloat64(off, true);
    const darkByte = b[off + 8];
    if (!Number.isFinite(t) || darkByte > 1) throw new Error("scene state: bad reference");
    refs.push({ t, dark: darkByte === 1, q: unpack6(b.subarray(off + 9, off + 9 + Q_BYTES)) });
    off += REF_BYTES;
  }
  return { lastPlateT, refs };
}

// PostgREST serialises bytea as the "\x<hex>" text form and accepts the same
// string on write, so state crosses the wire as hex text.
export function bytesToBytea(b: Uint8Array): string {
  let s = "\\x";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

export function byteaToBytes(v: unknown): Uint8Array {
  if (typeof v !== "string" || !v.startsWith("\\x") || (v.length - 2) % 2 !== 0) {
    throw new Error("scene state: bytea is not \\x hex text");
  }
  const n = (v.length - 2) / 2;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const byte = parseInt(v.substr(2 + 2 * i, 2), 16);
    if (Number.isNaN(byte)) throw new Error("scene state: bad hex");
    out[i] = byte;
  }
  return out;
}

// ── Config ────────────────────────────────────────────────────────────────

export type SceneMode = "off" | "shadow" | "on";
export type CameraSceneConfig = { mode: SceneMode; maskTopRows: number; audit: number };

const CONFIG_KEYS = new Set(["mode", "maskTopRows", "audit"]);
// Validated on this camera at 1 masked row; a large mask hides the road and
// makes every daytime frame score 0 (static), so anything above 2 is refused.
export const MAX_MASK_ROWS = 2;
// Mode "on" needs a live audit: 0 would switch the kill switch off.
export const MIN_AUDIT_ON = 0.01;

/**
 * SCENE_SKIP_CAMERAS, e.g. '{"1cc3166003d8":{"mode":"on","maskTopRows":1,"audit":0.05}}'.
 * Keys are camera api_keys (devMac), matched case-insensitively. Returns only
 * cameras whose entry is fully valid and not "off"; anything malformed (bad
 * JSON, unknown mode, unknown key, out-of-range number) leaves that camera
 * (or, for bad JSON, every camera) off. A key that appears more than once
 * after case-folding is ambiguous and also off, whatever its entries say.
 * maskTopRows defaults to 0 (no mask; at most MAX_MASK_ROWS), audit to 0.05
 * (mode "on" requires at least MIN_AUDIT_ON).
 */
export function parseConfig(env: string | undefined | null): Map<string, CameraSceneConfig> {
  const out = new Map<string, CameraSceneConfig>();
  if (!env || !env.trim()) return out;
  let raw: unknown;
  try { raw = JSON.parse(env); } catch { return out; }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return out;
  const entries = Object.entries(raw as Record<string, unknown>);
  const seen = new Map<string, number>();
  for (const [key] of entries) {
    const k = key.trim().toLowerCase();
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  for (const [key, val] of entries) {
    const k = key.trim().toLowerCase();
    if (!k || seen.get(k) !== 1) continue;
    if (val === null || typeof val !== "object" || Array.isArray(val)) continue;
    const e = val as Record<string, unknown>;
    if (Object.keys(e).some((x) => !CONFIG_KEYS.has(x))) continue;
    if (e.mode !== "off" && e.mode !== "shadow" && e.mode !== "on") continue;
    const mask = e.maskTopRows ?? 0;
    if (typeof mask !== "number" || !Number.isInteger(mask) || mask < 0 || mask > MAX_MASK_ROWS) continue;
    const audit = e.audit ?? 0.05;
    if (typeof audit !== "number" || !Number.isFinite(audit) || audit < 0 || audit > 1) continue;
    if (e.mode === "on" && audit < MIN_AUDIT_ON) continue;
    if (e.mode === "off") continue;
    out.set(k, { mode: e.mode, maskTopRows: mask, audit });
  }
  return out;
}

export function sceneConfigFor(cfg: Map<string, CameraSceneConfig>, apiKey: unknown): CameraSceneConfig | null {
  if (typeof apiKey !== "string") return null;
  return cfg.get(apiKey.trim().toLowerCase()) ?? null;
}

// ── Decide / observe ──────────────────────────────────────────────────────

export type SceneReason = "dark" | "no_fresh_reference" | "changed" | "static";
export type SceneDecision = {
  wouldSkip: boolean; // the detector calls this frame static
  skip: boolean;      // final: mode "on", wouldSkip, and not audit-sampled
  audit: boolean;     // a would-skip frame sampled to go to PR anyway (mode "on")
  score: number | null; // min score over fresh references (null if none compared)
  reason: SceneReason;
  freshRefs: number;
};

export function isFresh(refT: number, nowMs: number): boolean {
  const age = nowMs - refT;
  return age >= 0 && age <= SCENE.maxAgeMs;
}

/**
 * Pure decision for one frame. nowMs is the server receive time (Date.now()),
 * the one clock used for every timestamp in the state. `rng` is injectable
 * for tests and only consulted for a would-skip frame in mode "on".
 */
export function decide(
  state: SceneState | null,
  grid: Uint8Array,
  nowMs: number,
  cfg: CameraSceneConfig,
  rng: () => number = Math.random,
): SceneDecision {
  const call = (reason: SceneReason, score: number | null, freshRefs: number): SceneDecision =>
    ({ wouldSkip: false, skip: false, audit: false, score, reason, freshRefs });
  const cur = prep(grid);
  if (cur.dark) return call("dark", null, 0);
  const fresh = (state?.refs ?? []).filter((r) => isFresh(r.t, nowMs));
  if (fresh.length === 0) return call("no_fresh_reference", null, 0);
  let score = Infinity;
  for (const r of fresh) {
    const s = scorePair(cur, { q: r.q, dark: r.dark }, cfg.maskTopRows);
    if (s < score) score = s;
  }
  if (!(score < SCENE.threshold)) return call("changed", score, fresh.length);
  const audit = cfg.mode === "on" && rng() < cfg.audit;
  return { wouldSkip: true, skip: cfg.mode === "on" && !audit, audit, score, reason: "static", freshRefs: fresh.length };
}

/**
 * What a completed PR call says about the frame:
 *   "plate"   - PR returned at least one result (raw, before any plausibility
 *               filter), or USDOT/MC OCR found a number, or another reader
 *               (sidecar, an inherit tier, the request itself) saw a plate;
 *   "empty"   - PR returned a parsed response with results.length === 0 and
 *               no USDOT/MC synthesis;
 *   "unknown" - anything else (error, timeout, unparsed): never a reference.
 */
export type PrOutcome = "plate" | "empty" | "unknown";

/**
 * New state after a PR call on this frame (never called for skipped frames).
 * A plate read stamps lastPlateT (forward only) and drops any reference taken
 * within cooldownMs after it (out-of-order completion). An empty read becomes the newest reference
 * only if the last plate read is at least cooldownMs old and the frame is not
 * older than the newest stored reference (out-of-order concurrent writes).
 * Returns the same object when nothing changes.
 */
export function observe(state: SceneState, grid: Uint8Array, nowMs: number, outcome: PrOutcome): SceneState {
  if (outcome === "plate") {
    // Requests overlap, so a later empty frame can finish first and install a
    // reference inside this plate's cooldown. Drop any such reference: the
    // result is the same as if the frames had finished in arrival order.
    const refs = state.refs.filter((r) => !(r.t >= nowMs && r.t - nowMs < SCENE.cooldownMs));
    const lastPlateT = Math.max(state.lastPlateT, nowMs);
    if (lastPlateT === state.lastPlateT && refs.length === state.refs.length) return state;
    return { lastPlateT, refs };
  }
  if (outcome !== "empty") return state;
  if (!(nowMs - state.lastPlateT >= SCENE.cooldownMs)) return state;
  const newest = state.refs[state.refs.length - 1];
  if (newest && nowMs <= newest.t) return state;
  const p = prep(grid);
  const refs = [...state.refs, { t: nowMs, dark: p.dark, q: p.q }];
  while (refs.length > SCENE.maxRefs) refs.shift();
  return { lastPlateT: state.lastPlateT, refs };
}

/** raw_data tags for rows the normal path writes. */
export function sceneTags(mode: SceneMode, d: SceneDecision | null, note?: string): Record<string, unknown> {
  return {
    _scene: {
      mode,
      decision: d ? (d.wouldSkip ? "skip" : "call") : "call",
      score: d?.score ?? null,
      reason: d?.reason ?? note ?? null,
    },
    ...(d?.audit ? { _scene_audit: true } : {}),
  };
}
