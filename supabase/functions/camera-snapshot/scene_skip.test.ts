import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  byteaToBytes,
  bytesToBytea,
  type CameraSceneConfig,
  decide,
  emptySceneState,
  GRID_H,
  GRID_W,
  LUT,
  lumaGrid,
  observe,
  pack6,
  packState,
  parseConfig,
  prep,
  SCENE,
  type SceneState,
  sceneConfigFor,
  sceneTags,
  scorePair,
  unpack6,
  unpackState,
} from "./scene_skip.ts";
import { casUpdateScene, disableScene, loadSceneRow, sceneAfterPr, sceneBeforePr, sceneNotePlate } from "./scene_store.ts";

const ON: CameraSceneConfig = { mode: "on", maskTopRows: 1, audit: 0 };
const T0 = 1_800_000_000_000;

// A textured, bright (non-dark) static scene: mean ~128 with structure in
// every tile, like a daytime road.
function scene(seed = 1): Uint8Array {
  const g = new Uint8Array(GRID_W * GRID_H);
  let s = seed;
  for (let i = 0; i < g.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const y = Math.floor(i / GRID_W), x = i % GRID_W;
    g[i] = 80 + ((x * 7 + y * 13) % 60) + (s % 40);
  }
  return g;
}

// Paint a dark "car" rectangle with a bright bumper stripe into a copy.
function withCar(g: Uint8Array, x0: number, y0: number, w: number, h: number): Uint8Array {
  const out = g.slice();
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      out[y * GRID_W + x] = (y - y0) === Math.floor(h / 2) ? 240 : 20 + ((x * 3) % 15);
    }
  }
  return out;
}

const dim = (g: Uint8Array, k: number) => g.map((v) => Math.floor(v * k));

function stateWithRef(grid: Uint8Array, t: number, lastPlateT = -Infinity): SceneState {
  return observe({ lastPlateT, refs: [] }, grid, t, "empty");
}

Deno.test("LUT: 6-bit sqrt companding, sum 10742", () => {
  assertEquals(LUT.length, 256);
  assertEquals(LUT.reduce((a, b) => a + b, 0), 10742);
  assertEquals(LUT[0], 0);
  assertEquals(LUT[255], 63);
});

Deno.test("pack6/unpack6 and packState/unpackState round-trip", () => {
  const q = prep(scene(3)).q;
  assertEquals(unpack6(pack6(q)), q);
  const st: SceneState = {
    lastPlateT: T0 - 5000,
    refs: [
      { t: T0 - 20_000, dark: false, q: prep(scene(4)).q },
      { t: T0 - 10_000, dark: true, q: prep(dim(scene(5), 0.2)).q },
    ],
  };
  const bytes = packState(st);
  assertEquals(bytes.length, 2 + 8 + 2 * (8 + 1 + 3600));
  assertEquals(unpackState(bytes), st);
  // Through the bytea hex text form PostgREST uses.
  assertEquals(unpackState(byteaToBytes(bytesToBytea(bytes))), st);
  // Empty state, -Infinity lastPlateT.
  assertEquals(unpackState(packState(emptySceneState())), emptySceneState());
});

Deno.test("unpackState / byteaToBytes reject malformed input", () => {
  const good = packState(stateWithRef(scene(), T0));
  assertThrows(() => unpackState(good.subarray(0, good.length - 1)));
  const badFormat = good.slice(); badFormat[0] = 9;
  assertThrows(() => unpackState(badFormat));
  const badCount = good.slice(); badCount[1] = 3;
  assertThrows(() => unpackState(badCount));
  assertThrows(() => byteaToBytes("deadbeef"));
  assertThrows(() => byteaToBytes("\\xabc"));
  assertThrows(() => byteaToBytes("\\xzz"));
  assertThrows(() => byteaToBytes(null));
});

Deno.test("identical frames skip; score 0", () => {
  const g = scene();
  const st = stateWithRef(g, T0);
  const d = decide(st, g, T0 + 4000, ON);
  assertEquals(d.score, 0);
  assertEquals(d.reason, "static");
  assert(d.wouldSkip && d.skip && !d.audit);
});

Deno.test("a large synthetic car is called", () => {
  const g = scene();
  const st = stateWithRef(g, T0);
  const d = decide(st, withCar(g, 60, 60, 40, 20), T0 + 4000, ON);
  assert(!d.wouldSkip && !d.skip);
  assertEquals(d.reason, "changed");
  assert((d.score ?? 0) > 1, `score ${d.score}`);
});

Deno.test("a small car fully inside the masked top row is ignored by day, seen when mask is 0", () => {
  const g = scene();
  const st = stateWithRef(g, T0);
  const car = withCar(g, 60, 0, 30, 9); // rows 0..8 of 120 = within tile row 0 (q rows 0..4)
  assert(decide(st, car, T0 + 4000, ON).wouldSkip);
  assert(!decide(st, car, T0 + 4000, { ...ON, maskTopRows: 0 }).wouldSkip);
});

Deno.test("dark current frames always call, even when identical to a reference", () => {
  const night = dim(scene(), 0.3); // mean well below 50
  assert(prep(night).dark);
  const st = stateWithRef(night, T0);
  const d = decide(st, night, T0 + 4000, ON);
  assertEquals(d.reason, "dark");
  assert(!d.wouldSkip && !d.skip);
});

Deno.test("staleness is two-sided: > 600 s old and future-dated references do not count", () => {
  const g = scene();
  const st = stateWithRef(g, T0);
  assert(decide(st, g, T0 + SCENE.maxAgeMs, ON).skip, "exactly 600 s is still fresh");
  const stale = decide(st, g, T0 + SCENE.maxAgeMs + 1, ON);
  assertEquals(stale.reason, "no_fresh_reference");
  assert(!stale.skip);
  const future = decide(st, g, T0 - 1, ON); // reference newer than "now" (clock went back)
  assertEquals(future.reason, "no_fresh_reference");
  assert(!future.skip);
});

Deno.test("no state / no references: call", () => {
  assertEquals(decide(null, scene(), T0, ON).reason, "no_fresh_reference");
  assertEquals(decide(emptySceneState(), scene(), T0, ON).reason, "no_fresh_reference");
});

Deno.test("cooldown: no reference within 60 s of a plate read; plate stamps lastPlateT", () => {
  const g = scene();
  let st = observe(emptySceneState(), g, T0, "plate");
  assertEquals(st.lastPlateT, T0);
  assertEquals(st.refs.length, 0);
  const tooSoon = observe(st, g, T0 + SCENE.cooldownMs - 1, "empty");
  assertEquals(tooSoon, st);
  st = observe(st, g, T0 + SCENE.cooldownMs, "empty");
  assertEquals(st.refs.length, 1);
  assertEquals(st.refs[0].t, T0 + SCENE.cooldownMs);
  // A later plate does not touch earlier references.
  const after = observe(st, withCar(g, 10, 30, 40, 20), T0 + 70_000, "plate");
  assertEquals(after.refs, st.refs);
  assertEquals(after.lastPlateT, T0 + 70_000);
});

Deno.test("cooldown holds when a plate frame finishes after a later empty frame", () => {
  // Frame A (t=0) has a car and a slow PR call; frame B (t=4 s, car still
  // partly in view) comes back empty first and installs a reference. When A
  // lands, the reference inside A's cooldown must go, as if in arrival order.
  const g = scene();
  const base = observe(emptySceneState(), g, T0, "empty"); // old, legitimate reference
  const withB = observe(base, withCar(g, 60, 60, 40, 20), T0 + 120_000 + 4000, "empty");
  assertEquals(withB.refs.length, 2);
  const afterA = observe(withB, withCar(g, 60, 60, 40, 20), T0 + 120_000, "plate");
  assertEquals(afterA.refs.map((r) => r.t), [T0]);
  assertEquals(afterA.lastPlateT, T0 + 120_000);
  // Sequential order gives the same state.
  const seq = observe(observe(base, g, T0 + 120_000, "plate"), withCar(g, 60, 60, 40, 20), T0 + 124_000, "empty");
  assertEquals(seq.refs.map((r) => r.t), afterA.refs.map((r) => r.t));
  assertEquals(seq.lastPlateT, afterA.lastPlateT);
  // An older plate landing after a newer one still drops references in its
  // own window, and never moves lastPlateT backwards.
  const newerFirst = { lastPlateT: T0 + 200_000, refs: [{ t: T0 + 130_000, dark: false, q: prep(g).q }] };
  const late = observe(newerFirst, g, T0 + 125_000, "plate");
  assertEquals(late.refs.length, 0);
  assertEquals(late.lastPlateT, T0 + 200_000);
  // Nothing to change: same object back (no write).
  assertEquals(observe(late, g, T0 + 125_000, "plate"), late);
  // A reference exactly cooldownMs after the plate survives.
  const edge = { lastPlateT: -Infinity, refs: [{ t: T0 + SCENE.cooldownMs, dark: false, q: prep(g).q }] };
  assertEquals(observe(edge, g, T0, "plate").refs.length, 1);
});

Deno.test("unknown PR outcome (error/timeout) never writes", () => {
  const st = emptySceneState();
  assertEquals(observe(st, scene(), T0, "unknown"), st);
});

Deno.test("more than 2 references keeps the newest 2; out-of-order frames are rejected", () => {
  let st = emptySceneState();
  st = observe(st, scene(1), T0, "empty");
  st = observe(st, scene(2), T0 + 1000, "empty");
  st = observe(st, scene(3), T0 + 2000, "empty");
  assertEquals(st.refs.map((r) => r.t), [T0 + 1000, T0 + 2000]);
  assertEquals(st.refs[1].q, prep(scene(3)).q);
  // A frame received before the newest reference (slow concurrent call) is dropped.
  assertEquals(observe(st, scene(4), T0 + 1500, "empty"), st);
  // The min over fresh references decides: scene(2) still matches.
  assert(decide(st, scene(2), T0 + 3000, ON).skip);
});

Deno.test("audit sampling with an injected RNG (mode on only)", () => {
  const g = scene();
  const st = stateWithRef(g, T0);
  const cfg = { ...ON, audit: 0.05 };
  const audited = decide(st, g, T0 + 4000, cfg, () => 0.01);
  assert(audited.wouldSkip && audited.audit && !audited.skip);
  const notAudited = decide(st, g, T0 + 4000, cfg, () => 0.5);
  assert(notAudited.wouldSkip && !notAudited.audit && notAudited.skip);
  let called = false;
  const changed = decide(st, withCar(g, 60, 60, 40, 20), T0 + 4000, cfg, () => { called = true; return 0; });
  assert(!changed.audit && !called, "rng only consulted for would-skip frames");
  const shadow = decide(st, g, T0 + 4000, { ...cfg, mode: "shadow" }, () => 0);
  assert(shadow.wouldSkip && !shadow.skip && !shadow.audit);
  assertEquals(sceneTags("on", audited), { _scene: { mode: "on", decision: "skip", score: 0, reason: "static" }, _scene_audit: true });
});

Deno.test("parseConfig: valid entries, defaults, malformed = off", () => {
  const m = parseConfig('{"1CC3166003D8":{"mode":"on","maskTopRows":1,"audit":0.05},"aa":{"mode":"shadow"},"bb":{"mode":"off"}}');
  assertEquals(sceneConfigFor(m, "1cc3166003d8"), { mode: "on", maskTopRows: 1, audit: 0.05 });
  assertEquals(sceneConfigFor(m, "AA"), { mode: "shadow", maskTopRows: 0, audit: 0.05 });
  assertEquals(sceneConfigFor(m, "bb"), null);
  assertEquals(sceneConfigFor(m, "zz"), null);
  for (const bad of [
    undefined, "", "not json", "[]", "null", "42", '"x"',
    '{"a":{"mode":"ON"}}', '{"a":{"mode":"on","maskTopRows":-1}}', '{"a":{"mode":"on","maskTopRows":1.5}}',
    '{"a":{"mode":"on","maskTopRows":13}}', '{"a":{"mode":"on","maskTopRows":3}}', '{"a":{"mode":"on","maskTopRows":12}}',
    '{"a":{"mode":"on","audit":2}}', '{"a":{"mode":"on","audit":"0.1"}}',
    '{"a":{"mode":"on","audit":0}}', '{"a":{"mode":"on","audit":0.005}}',
    '{"a":{"mode":"on","extra":1}}', '{"a":"on"}', '{"a":null}',
  ]) {
    assertEquals(parseConfig(bad).size, 0, `config ${bad}`);
  }
  // One bad entry does not disable a good one.
  assertEquals(parseConfig('{"a":{"mode":"bogus"},"b":{"mode":"on"}}').size, 1);
  // Mask 0..2 accepted; audit 0 is fine for shadow (no audit there).
  assertEquals(sceneConfigFor(parseConfig('{"a":{"mode":"on","maskTopRows":2}}'), "a")?.maskTopRows, 2);
  assertEquals(sceneConfigFor(parseConfig('{"a":{"mode":"shadow","audit":0}}'), "a")?.mode, "shadow");
  // The same camera twice after case-folding is ambiguous: off, in either order.
  for (const dup of [
    '{"1cc3166003d8":{"mode":"on"},"1CC3166003D8":{"mode":"off"}}',
    '{"1CC3166003D8":{"mode":"off"},"1cc3166003d8":{"mode":"on"}}',
    '{"ab":{"mode":"on"},"AB":{"mode":"bogus"}}',
    '{"ab":{"mode":"on"}," ab ":{"mode":"on"}}',
  ]) {
    assertEquals(parseConfig(dup).size, 0, `config ${dup}`);
  }
});

Deno.test("lumaGrid: Rec.601 box mean over 160x120 cells, rint ties to even", () => {
  const w = 1280, h = 960;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      rgba[p] = 200; rgba[p + 1] = 100; rgba[p + 2] = 50; rgba[p + 3] = 255;
      // Cell (0,0): half the pixels 10, half 11 -> mean 10.5 -> 10 (even).
      if (x < 8 && y < 8) { const v = x < 4 ? 10 : 11; rgba[p] = v; rgba[p + 1] = v; rgba[p + 2] = v; }
      // Cell (2,0): 11 and 12 -> 11.5 -> 12 (even).
      if (x >= 16 && x < 24 && y < 8) { const v = x < 20 ? 11 : 12; rgba[p] = v; rgba[p + 1] = v; rgba[p + 2] = v; }
    }
  }
  const g = lumaGrid(rgba, w, h);
  assertEquals(g.length, GRID_W * GRID_H);
  assertEquals(g[0], 10);
  assertEquals(g[1], Math.round(0.299 * 200 + 0.587 * 100 + 0.114 * 50)); // 124
  assertEquals(g[2], 12);
  // Non-multiple sizes use floor(i*W/160) cell bounds and still cover every pixel.
  const g2 = lumaGrid(new Uint8Array(333 * 250 * 4).fill(77), 333, 250);
  assert(g2.every((v) => v === 77));
  assertThrows(() => lumaGrid(new Uint8Array(100 * 100 * 4), 100, 100));
});

Deno.test("parity with the Python reference (structure.py, C=8): scores within 1e-9", async () => {
  const bin = await Deno.readFile(new URL("./testdata/scene_grids.bin", import.meta.url));
  const exp = JSON.parse(await Deno.readTextFile(new URL("./testdata/scene_expected.json", import.meta.url)));
  const n = GRID_W * GRID_H;
  const grids = exp.frames.map((_: unknown, i: number) => bin.subarray(i * n, (i + 1) * n));
  const P = grids.map(prep);
  P.forEach((p: { dark: boolean }, i: number) => assertEquals(p.dark, exp.dark[i], `dark ${i}`));
  let maxDiff = 0;
  for (const pr of exp.pairs) {
    const s = scorePair(P[pr.cur], P[pr.ref], pr.mask);
    maxDiff = Math.max(maxDiff, Math.abs(s - pr.score));
  }
  assert(maxDiff <= 1e-9, `max |ts - py| = ${maxDiff}`);
  // Bit order of the packed reference matches Python's pack().
  exp.packed_q_hex.forEach((hex: string, i: number) => {
    assertEquals(Array.from(pack6(P[i].q)).map((b) => b.toString(16).padStart(2, "0")).join(""), hex);
  });
});

// ── scene_store: compare-and-set against a tiny fake of the PostgREST client ──

function fakeDb(row: { state: string; version: number; disabled_reason: string | null } | null) {
  const db = {
    row,
    bumpBeforeWrite: 0, // simulate N concurrent writers landing first
    writes: 0,
    from(_t: string) {
      // deno-lint-ignore no-explicit-any
      const q: any = { op: "select", filters: {} as Record<string, unknown>, payload: null };
      const exec = () => {
        if (q.op === "select") return { data: db.row ? { ...db.row, camera_id: "c" } : null, error: null };
        if (q.op === "insert") {
          if (db.row) return { data: null, error: { code: "23505", message: "duplicate" } };
          db.row = { state: q.payload.state, version: q.payload.version, disabled_reason: q.payload.disabled_reason ?? null };
          db.writes++;
          return { data: null, error: null };
        }
        // update
        if (db.bumpBeforeWrite > 0 && db.row) { db.bumpBeforeWrite--; db.row.version++; }
        if (!db.row) return { data: [], error: null };
        if ("version" in q.filters && q.filters.version !== db.row.version) return { data: [], error: null };
        if ("disabled_reason" in q.filters && db.row.disabled_reason !== null) return { data: [], error: null };
        Object.assign(db.row, q.payload);
        delete (db.row as Record<string, unknown>).updated_at;
        db.writes++;
        return { data: [{ camera_id: "c" }], error: null };
      };
      q.select = () => q;
      q.eq = (k: string, v: unknown) => { if (k !== "camera_id") q.filters[k] = v; return q; };
      q.is = (k: string, v: unknown) => { q.filters[k] = v; return q; };
      q.maybeSingle = () => Promise.resolve(exec());
      q.update = (p: unknown) => { q.op = "update"; q.payload = p; return q; };
      q.insert = (p: unknown) => { q.op = "insert"; q.payload = p; return Promise.resolve(exec()); };
      q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(exec()).then(res, rej);
      return q;
    },
  };
  return db;
}

Deno.test("scene_store: first write inserts; CAS update bumps version; unchanged writes nothing", async () => {
  const db = fakeDb(null);
  const loaded = await loadSceneRow(db, "c");
  assertEquals(loaded.exists, false);
  assertEquals(await casUpdateScene(db, "c", loaded, (s) => observe(s, scene(), T0, "empty")), "written");
  assertEquals(db.row!.version, 1);
  const again = await loadSceneRow(db, "c");
  assertEquals(again.state!.refs.length, 1);
  assertEquals(await casUpdateScene(db, "c", again, (s) => observe(s, scene(), T0 + 1000, "unknown")), "unchanged");
  assertEquals(await casUpdateScene(db, "c", again, (s) => observe(s, scene(), T0 + 1000, "plate")), "written");
  assertEquals(db.row!.version, 2);
});

Deno.test("scene_store: one conflict retries on fresh state; two conflicts drop the update", async () => {
  const db = fakeDb({ state: bytesToBytea(packState(emptySceneState())), version: 5, disabled_reason: null });
  const loaded = await loadSceneRow(db, "c");
  db.bumpBeforeWrite = 1;
  assertEquals(await casUpdateScene(db, "c", loaded, (s) => observe(s, scene(), T0, "plate")), "written");
  assertEquals(db.row!.version, 7);
  const l2 = await loadSceneRow(db, "c");
  db.bumpBeforeWrite = 2;
  assertEquals(await casUpdateScene(db, "c", l2, (s) => observe(s, scene(), T0 + 1, "plate")), "conflict_dropped");
});

Deno.test("scene_store: undecodable state loads as null and is reset on the next write", async () => {
  const db = fakeDb({ state: "\\x0102", version: 3, disabled_reason: null });
  const loaded = await loadSceneRow(db, "c");
  assertEquals(loaded.state, null);
  assertEquals(await casUpdateScene(db, "c", loaded, (s) => observe(s, scene(), T0, "unknown")), "written");
  assertEquals(unpackState(byteaToBytes(db.row!.state)), emptySceneState());
});

Deno.test("scene_store: disableScene sets a reason once and never overwrites it", async () => {
  const db = fakeDb({ state: bytesToBytea(packState(emptySceneState())), version: 1, disabled_reason: null });
  await disableScene(db, "c", "first");
  assertEquals(db.row!.disabled_reason, "first");
  await disableScene(db, "c", "second");
  assertEquals(db.row!.disabled_reason, "first");
  const fresh = fakeDb(null);
  await disableScene(fresh, "c", "audit");
  assertEquals(fresh.row!.disabled_reason, "audit");
  assertEquals((await loadSceneRow(fresh, "c")).disabledReason, "audit");
});

Deno.test("sceneBeforePr/sceneAfterPr: empty read becomes a reference, then the same frame skips", async () => {
  const db = fakeDb(null);
  const g = scene();
  const r1 = await sceneBeforePr(db, "c", ON, g, T0);
  assertEquals(r1!.decision!.reason, "no_fresh_reference");
  assertEquals(await sceneAfterPr(db, "c", r1!, T0, "empty"), { disabled: null, hit: false, write: "written" });
  const r2 = await sceneBeforePr(db, "c", ON, g, T0 + 4000);
  assert(r2!.decision!.skip);
});

Deno.test("sceneAfterPr: an audited would-skip frame with a plate disables the camera and alerts", async () => {
  const db = fakeDb(null);
  const g = scene();
  await sceneAfterPr(db, "c", (await sceneBeforePr(db, "c", ON, g, T0))!, T0, "empty");
  const run = (await sceneBeforePr(db, "c", { ...ON, audit: 1 }, g, T0 + 4000, () => 0))!;
  assert(run.decision!.audit && !run.decision!.skip);
  const errs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { errs.push(a.join(" ")); };
  try {
    const res = await sceneAfterPr(db, "c", run, T0 + 4000, "plate");
    assert(res.disabled?.startsWith("audit:"));
  } finally {
    console.error = orig;
  }
  assert(errs.some((e) => e.startsWith("SCENE_SKIP_DISABLED")), errs.join("|"));
  assert(db.row!.disabled_reason?.startsWith("audit:"));
  // The same write cleared every reference and stamped the plate time.
  const st = unpackState(byteaToBytes(db.row!.state));
  assertEquals(st.refs.length, 0);
  assertEquals(st.lastPlateT, T0 + 4000);
  // Disabled: the camera runs the normal path untouched from now on.
  assertEquals(await sceneBeforePr(db, "c", ON, g, T0 + 8000), null);
});

Deno.test("sceneAfterPr: shadow would-skip with a plate logs SCENE_SHADOW_HIT and never disables", async () => {
  const SHADOW: CameraSceneConfig = { mode: "shadow", maskTopRows: 1, audit: 0.05 };
  const db = fakeDb(null);
  const g = scene();
  await sceneAfterPr(db, "c", (await sceneBeforePr(db, "c", SHADOW, g, T0))!, T0, "empty");
  const changed = (await sceneBeforePr(db, "c", SHADOW, withCar(g, 60, 60, 40, 20), T0 + 4000))!;
  const rc = await sceneAfterPr(db, "c", changed, T0 + 4000, "plate");
  assertEquals([rc.disabled, rc.hit], [null, false]);
  assertEquals(db.row!.disabled_reason, null);
  const errs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { errs.push(a.join(" ")); };
  try {
    const run = (await sceneBeforePr(db, "c", SHADOW, g, T0 + 8000))!;
    assert(run.decision!.wouldSkip && !run.decision!.skip);
    const r = await sceneAfterPr(db, "c", run, T0 + 8000, "plate", { source: "openalpr" });
    assertEquals([r.disabled, r.hit], [null, true]);
  } finally {
    console.error = orig;
  }
  assert(errs.some((e) => e.startsWith("SCENE_SHADOW_HIT") && e.includes("via openalpr")), errs.join("|"));
  assert(!errs.some((e) => e.startsWith("SCENE_SKIP_DISABLED")));
  assertEquals(db.row!.disabled_reason, null);
  // The shadow run keeps going.
  assert((await sceneBeforePr(db, "c", SHADOW, g, T0 + 12_000)) !== null);
});

Deno.test("sceneAfterPr: auditHit is separate from the state outcome", async () => {
  // A sidecar-only plate (PR empty) stamps lastPlateT but is not an audit hit.
  const db = fakeDb(null);
  const g = scene();
  await sceneAfterPr(db, "c", (await sceneBeforePr(db, "c", ON, g, T0))!, T0, "empty");
  const run = (await sceneBeforePr(db, "c", { ...ON, audit: 1 }, g, T0 + 4000, () => 0))!;
  assert(run.decision!.audit);
  const r = await sceneAfterPr(db, "c", run, T0 + 4000, "plate", { auditHit: false });
  assertEquals([r.disabled, r.hit, r.write], [null, false, "written"]);
  assertEquals(db.row!.disabled_reason, null);
  assertEquals(unpackState(byteaToBytes(db.row!.state)).lastPlateT, T0 + 4000);
});

Deno.test("sceneAfterPr: a failed disable is retried once, and the references are cleared anyway", async () => {
  const db = fakeDb(null);
  const g = scene();
  await sceneAfterPr(db, "c", (await sceneBeforePr(db, "c", ON, g, T0))!, T0, "empty");
  const run = (await sceneBeforePr(db, "c", { ...ON, audit: 1 }, g, T0 + 4000, () => 0))!;
  // Fail the disable's first read and the retry's first read: never persists.
  const realFrom = db.from.bind(db);
  let failReads = 2;
  // deno-lint-ignore no-explicit-any
  (db as any).from = (t: string) => {
    const q = realFrom(t);
    const ms = q.maybeSingle;
    q.maybeSingle = () => {
      // sceneAfterPr's first two maybeSingle reads are disableScene's
      // existence checks (attempt 1 and the retry); fail both.
      if (q.op === "select" && failReads > 0) {
        failReads--;
        return Promise.resolve({ data: null, error: { message: "transient" } });
      }
      return ms();
    };
    return q;
  };
  const errs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { errs.push(a.join(" ")); };
  try {
    const r = await sceneAfterPr(db, "c", run, T0 + 4000, "plate");
    assert(r.disabled?.startsWith("audit:"));
    assertEquals(r.write, "written");
  } finally {
    console.error = orig;
  }
  assertEquals(errs.filter((e) => e.includes("persist failed")).length, 2);
  assertEquals(db.row!.disabled_reason, null);
  // Not persisted, but no reference survives: the next frame cannot skip.
  assertEquals(unpackState(byteaToBytes(db.row!.state)).refs.length, 0);
  const next = (await sceneBeforePr(db, "c", ON, g, T0 + 8000))!;
  assertEquals(next.decision!.reason, "no_fresh_reference");
});

Deno.test("sceneNotePlate: stamps lastPlateT, drops a reference inside its cooldown, no-op when disabled", async () => {
  const db = fakeDb(null);
  const g = scene();
  await sceneAfterPr(db, "c", (await sceneBeforePr(db, "c", ON, g, T0))!, T0, "empty");
  await sceneAfterPr(db, "c", (await sceneBeforePr(db, "c", ON, scene(7), T0 + 100_000))!, T0 + 100_000, "empty");
  assertEquals(await sceneNotePlate(db, "c", T0 + 90_000), "written");
  const st = unpackState(byteaToBytes(db.row!.state));
  assertEquals(st.lastPlateT, T0 + 90_000);
  assertEquals(st.refs.map((r) => r.t), [T0]);
  await disableScene(db, "c", "manual");
  assertEquals(await sceneNotePlate(db, "c", T0 + 95_000), "disabled");
});

Deno.test("sceneAfterPr: an unknown PR outcome writes nothing", async () => {
  const db = fakeDb(null);
  const run = (await sceneBeforePr(db, "c", ON, scene(), T0))!;
  assertEquals((await sceneAfterPr(db, "c", run, T0, "unknown")).write, "unchanged");
  assertEquals(db.writes, 0);
});
