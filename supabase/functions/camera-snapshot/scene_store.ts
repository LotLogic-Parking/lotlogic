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
  emptySceneState,
  packState,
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
