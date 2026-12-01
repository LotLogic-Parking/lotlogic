// Persistence for the static-scene skip (scene_skip.ts): one row per camera in
// public.camera_scene_state (service role only; RLS on, no policies).
//
//   camera_id uuid PK -> alpr_cameras(id), state bytea (packState layout),
//   version bigint (compare-and-set counter), disabled_reason text
//   (non-null = skipping off for this camera until a human clears it),
//   updated_at timestamptz.
//
// Writes are compare-and-set on `version`: read, apply, write where version
// still matches. One retry on conflict (re-read, re-apply); a second conflict
// drops the update. Dropping is always safe: a missing reference only means
// more PR calls, and the next PR call stamps lastPlateT again.

import {
  byteaToBytes,
  bytesToBytea,
  type CameraSceneConfig,
  decide,
  emptySceneState,
  observe,
  packState,
  type PrOutcome,
  type SceneDecision,
  type SceneState,
  unpackState,
} from "./scene_skip.ts";

export const SCENE_TABLE = "camera_scene_state";

export type LoadedScene = {
  exists: boolean;
  version: number;
  // null = the row exists but its state could not be decoded. Never skip on it.
  state: SceneState | null;
  disabledReason: string | null;
};

// deno-lint-ignore no-explicit-any
type Db = any;

/** One select by camera_id. Throws on a database error (caller fails open). */
export async function loadSceneRow(db: Db, cameraId: string): Promise<LoadedScene> {
  const q = await db.from(SCENE_TABLE)
    .select("state,version,disabled_reason")
    .eq("camera_id", cameraId)
    .maybeSingle();
  if (q.error) throw new Error(`scene state read failed: ${q.error.message}`);
  if (!q.data) return { exists: false, version: 0, state: emptySceneState(), disabledReason: null };
  let state: SceneState | null = null;
  try {
    state = unpackState(byteaToBytes(q.data.state));
  } catch (e) {
    console.warn(`scene state undecodable camera=${cameraId}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const version = Number(q.data.version);
  return {
    exists: true,
    version: Number.isFinite(version) ? version : 0,
    state,
    disabledReason: (q.data.disabled_reason as string | null) ?? null,
  };
}

export type WriteOutcome = "written" | "unchanged" | "conflict_dropped";

/**
 * Apply `next` to the camera's state with compare-and-set on version.
 * An undecodable stored state is replaced by next(empty) — an empty state
 * never skips, so resetting it is safe. Throws on non-conflict DB errors.
 */
export async function casUpdateScene(
  db: Db,
  cameraId: string,
  loaded: LoadedScene,
  next: (s: SceneState) => SceneState,
): Promise<WriteOutcome> {
  let cur = loaded;
  for (let attempt = 0; attempt < 2; attempt++) {
    const base = cur.state ?? emptySceneState();
    const updated = next(base);
    if (updated === base && cur.state !== null) return "unchanged";
    const stateHex = bytesToBytea(packState(updated));
    if (cur.exists) {
      const u = await db.from(SCENE_TABLE)
        .update({ state: stateHex, version: cur.version + 1, updated_at: new Date().toISOString() })
        .eq("camera_id", cameraId)
        .eq("version", cur.version)
        .select("camera_id");
      if (u.error) throw new Error(`scene state write failed: ${u.error.message}`);
      if ((u.data ?? []).length === 1) return "written";
    } else {
      const ins = await db.from(SCENE_TABLE)
        .insert({ camera_id: cameraId, state: stateHex, version: 1 });
      if (!ins.error) return "written";
      if (ins.error.code !== "23505") throw new Error(`scene state insert failed: ${ins.error.message}`);
    }
    // Lost the race: someone else wrote first. Re-read and try once more.
    if (attempt === 0) cur = await loadSceneRow(db, cameraId);
  }
  return "conflict_dropped";
}

/**
 * Turn skipping off for the camera with a reason (audit hit). Never
 * overwrites an existing reason. Creates the row if it does not exist.
 */
export async function disableScene(db: Db, cameraId: string, reason: string): Promise<void> {
  const setReason = async (): Promise<void> => {
    const u = await db.from(SCENE_TABLE)
      .update({ disabled_reason: reason, updated_at: new Date().toISOString() })
      .eq("camera_id", cameraId)
      .is("disabled_reason", null)
      .select("camera_id");
    if (u.error) throw new Error(`scene disable failed: ${u.error.message}`);
  };
  const existing = await db.from(SCENE_TABLE).select("camera_id").eq("camera_id", cameraId).maybeSingle();
  if (existing.error) throw new Error(`scene disable read failed: ${existing.error.message}`);
  if (existing.data) return await setReason(); // matches nothing if a reason is already set
  const ins = await db.from(SCENE_TABLE).insert({
    camera_id: cameraId,
    state: bytesToBytea(packState(emptySceneState())),
    version: 1,
    disabled_reason: reason,
  });
  if (!ins.error) return;
  if (ins.error.code !== "23505") throw new Error(`scene disable insert failed: ${ins.error.message}`);
  await setReason(); // the row appeared concurrently
}

// ── Request-level glue used by index.ts ───────────────────────────────────

export type SceneRun = {
  cfg: CameraSceneConfig;
  loaded: LoadedScene;
  grid: Uint8Array;
  // null when no decision could be made (state unreadable): the frame is
  // called, and the next write resets the state.
  decision: SceneDecision | null;
  note: string | null;
};

/**
 * Before any sidecar/PR work: load the camera's state (one select) and
 * decide. Returns null when skipping is disabled for the camera (the frame
 * then runs the normal path untouched). Throws on a DB error; the caller
 * catches and calls PR.
 */
export async function sceneBeforePr(
  db: Db,
  cameraId: string,
  cfg: CameraSceneConfig,
  grid: Uint8Array,
  nowMs: number,
  rng: () => number = Math.random,
): Promise<SceneRun | null> {
  const loaded = await loadSceneRow(db, cameraId);
  if (loaded.disabledReason !== null) return null;
  if (loaded.state === null) return { cfg, loaded, grid, decision: null, note: "state_unreadable" };
  return { cfg, loaded, grid, decision: decide(loaded.state, grid, nowMs, cfg, rng), note: null };
}

/**
 * After a completed PR call on a frame that went through sceneBeforePr.
 * A would-skip frame (audit-sampled in mode "on", every one in "shadow")
 * that came back with any plate disables skipping for the camera until a
 * human clears camera_scene_state.disabled_reason. Then the state is
 * updated (reference / lastPlateT) under compare-and-set. Each step logs and
 * swallows its own failure: nothing here may break ingest.
 */
export async function sceneAfterPr(
  db: Db,
  cameraId: string,
  run: SceneRun,
  nowMs: number,
  outcome: PrOutcome,
): Promise<{ disabled: string | null; write: WriteOutcome | "failed" }> {
  let disabled: string | null = null;
  if (outcome === "plate" && run.decision?.wouldSkip) {
    disabled = `${run.cfg.mode === "on" ? "audit" : "shadow"}: plate read on a frame scored static ` +
      `(score=${run.decision.score?.toFixed(4)}, refs=${run.decision.freshRefs}) at ${new Date(nowMs).toISOString()}`;
    console.error(`SCENE_SKIP_DISABLED camera=${cameraId} reason="${disabled}"`);
    try {
      await disableScene(db, cameraId, disabled);
    } catch (e) {
      console.error(`SCENE_SKIP_DISABLED persist failed camera=${cameraId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  let write: WriteOutcome | "failed";
  try {
    write = await casUpdateScene(db, cameraId, run.loaded, (s) => observe(s, run.grid, nowMs, outcome));
    if (write === "conflict_dropped") console.warn(`scene state update dropped after CAS conflict camera=${cameraId}`);
  } catch (e) {
    write = "failed";
    console.warn(`scene state update failed camera=${cameraId}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { disabled, write };
}
