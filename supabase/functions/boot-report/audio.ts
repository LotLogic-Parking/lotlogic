// Sensor puck audio (puck firmware 0xA1+, docs/boot-00-sensor-puck.md "Audio upload").
// The puck records a 30 s clip (10 s before the trigger, 20 s after) as 8 kHz IMA-ADPCM and uploads it in chunks.
// Each chunk is an ordinary signed POST /boot-report (the relay forwards only that path) whose JSON has "audio"
// instead of "report_seq":
//   {"nonce":"<32 hex>","fw":161,"audio":{clip,t,up,rate,ba,spb,n,trig,gain,why,max,off,d}}
//   clip  clip number, 1 and up, never reused on this boot
//   t     unix time of the trigger by the puck's clock (0 if it has no clock yet: the server uses the upload time)
//   rate  sample rate; ba = 256 (bytes per ADPCM block), spb = 505 (samples per block), n = clip size in bytes
//   trig  byte offset of the trigger in the clip; why = 1 talking, 2 loud, 3 test, 4 motion; max = peak dBFS
//   off   byte offset of this chunk; d = base64 of whole 256-byte blocks
// The signed reply says how many bytes the server holds in order from 0 ("have"), so an interrupted upload resumes:
//   {"sig":"…","reply":{"ok":true,"have":8192,"done":false,"nonce":"…"}}
// A chunk sent twice is stored once. When the clip is whole the server decodes it to a volume-normalised 16-bit PCM
// WAV (plays in every browser) at boot-audio/<boot>/<clip>.wav, writes boot_audio_clips and drops the chunks.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import { AUDIO_BUCKET, b64ToBytes, bytesToBytea, byteaToBytes, HttpError } from "../_shared/boot.ts";

export const MAX_CLIP = 131072;
export const BLOCK_ALIGN = 256;
export const SAMPLES_PER_BLOCK = 505;
export const WHY: Record<number, string> = { 1: "talking", 2: "loud", 3: "test", 4: "motion" };

const STEP = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107,
  118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
  1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894,
  6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
  32767,
];
const IDX = [-1, -1, -1, -1, 2, 4, 6, 8];

/** IMA-ADPCM (WAV layout, mono) to 16-bit samples. Each block: 2-byte first sample, 1-byte step index, 1 pad byte,
 *  then two 4-bit codes per byte, low nibble first. */
export function decodeImaAdpcm(data: Uint8Array, blockAlign: number, spb: number): Int16Array {
  const nBlocks = Math.floor(data.length / blockAlign);
  const out = new Int16Array(nBlocks * spb);
  let o = 0;
  for (let b = 0; b < nBlocks; b++) {
    const p = b * blockAlign;
    let pred = (data[p] | (data[p + 1] << 8)) << 16 >> 16;
    let idx = Math.min(88, data[p + 2]);
    out[o++] = pred;
    for (let i = 0; i < spb - 1; i++) {
      const byte = data[p + 4 + (i >> 1)];
      const code = i & 1 ? byte >> 4 : byte & 15;
      const step = STEP[idx];
      let vp = step >> 3;
      if (code & 4) vp += step;
      if (code & 2) vp += step >> 1;
      if (code & 1) vp += step >> 2;
      pred += code & 8 ? -vp : vp;
      pred = Math.max(-32768, Math.min(32767, pred));
      idx = Math.max(0, Math.min(88, idx + IDX[code & 7]));
      out[o++] = pred;
    }
  }
  return out;
}

/** 16-bit mono PCM WAV, peak-normalised to about -1 dBFS (the puck records quietly on purpose), gain capped at 32x. */
export function pcmWav(pcm: Int16Array, rate: number): Uint8Array {
  let peak = 1;
  for (const s of pcm) peak = Math.max(peak, Math.abs(s));
  const g = Math.min(32, 29000 / peak);
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(pcm[i] * g))), true);
  return new Uint8Array(buf);
}

const int = (x: unknown) => (x !== null && x !== "" && Number.isInteger(Number(x)) ? Number(x) : NaN);

export type ChunkMeta = { clip: number; off: number; n: number; rate: number; ba: number; spb: number; d: string };

/** The "audio" object of a chunk, checked. Throws HttpError(400). */
export function parseChunk(a: Record<string, unknown>): ChunkMeta {
  const m = { clip: int(a.clip), off: int(a.off), n: int(a.n), rate: int(a.rate), ba: int(a.ba), spb: int(a.spb), d: a.d as string };
  if (!(m.clip > 0) || !(m.off >= 0) || !(m.n > 0 && m.n <= MAX_CLIP) || !(m.rate >= 4000 && m.rate <= 48000)
      || m.ba !== BLOCK_ALIGN || m.spb !== SAMPLES_PER_BLOCK || typeof a.d !== "string" || m.off % BLOCK_ALIGN) {
    throw new HttpError(400, "bad_audio");
  }
  return m;
}

/** Bytes held in order from 0, given the stored chunks sorted by offset. */
export function contiguous(rows: { off: number; len: number }[]): number {
  let have = 0;
  for (const r of rows) if (r.off <= have) have = Math.max(have, r.off + r.len);
  return have;
}

/** What the boot_audio_clips row says about the clip, from the chunk header and the decoded length. */
export function clipFacts(a: Record<string, unknown>, samples: number, rate: number, now: Date) {
  const t = int(a.t), trig = int(a.trig), max = int(a.max);
  const clockKnown = t > 1_600_000_000;
  return {
    recorded_at: new Date(clockKnown ? t * 1000 : now.getTime()).toISOString(),
    clock_known: clockKnown,
    trigger: WHY[int(a.why)] ?? "unknown",
    seconds: Math.round((samples / rate) * 100) / 100,
    trigger_at_s: trig >= 0 ? Math.round(((trig / BLOCK_ALIGN) * SAMPLES_PER_BLOCK / rate) * 100) / 100 : 0,
    max_dbfs: Number.isFinite(max) && max >= -150 && max <= 0 ? max : null,
  };
}

/** Store one chunk; build the WAV when the clip is whole. Returns the reply fields (the caller adds the nonce). */
export async function ingestAudio(db: SupabaseClient, bootId: string, a: Record<string, unknown>, now = new Date()) {
  const m = parseChunk(a);
  const done = await db.from("boot_audio_clips").select("id").eq("boot_id", bootId).eq("clip_seq", m.clip).maybeSingle();
  if (done.error) throw done.error;
  if (done.data) return { ok: true, have: m.n, done: true };   // a repeat of a finished clip

  const data = b64ToBytes(m.d);
  if (data.length === 0 || m.off + data.length > m.n || data.length % m.ba) throw new HttpError(400, "bad_audio_chunk");
  const { error: insErr } = await db.from("boot_audio_chunks")
    .upsert({ boot_id: bootId, clip: m.clip, off: m.off, len: data.length, data: bytesToBytea(data) },
            { onConflict: "boot_id,clip,off", ignoreDuplicates: true });
  if (insErr) throw insErr;

  const { data: rows, error } = await db.from("boot_audio_chunks").select("off, len")
    .eq("boot_id", bootId).eq("clip", m.clip).order("off");
  if (error) throw error;
  const have = contiguous(rows ?? []);
  if (have < m.n) return { ok: true, have, done: false };

  // Whole: join, decode, store the WAV, write the row, drop the chunks.
  const { data: full, error: e2 } = await db.from("boot_audio_chunks").select("off, data")
    .eq("boot_id", bootId).eq("clip", m.clip).order("off");
  if (e2) throw e2;
  const adpcm = new Uint8Array(m.n);
  for (const r of full ?? []) {
    const b = byteaToBytes(r.data as string);
    if (r.off + b.length <= m.n) adpcm.set(b, r.off);
  }
  const pcm = decodeImaAdpcm(adpcm, m.ba, m.spb);
  const wav = pcmWav(pcm, m.rate);
  const path = `${bootId}/${m.clip}.wav`;
  const up = await db.storage.from(AUDIO_BUCKET).upload(path, wav, { contentType: "audio/wav", upsert: true });
  if (up.error) throw up.error;

  const facts = clipFacts(a, pcm.length, m.rate, now);
  const { error: rowErr } = await db.from("boot_audio_clips").upsert({
    boot_id: bootId, clip_seq: m.clip, deployment_id: await deploymentAt(db, bootId, facts.recorded_at),
    ...facts, sample_rate: m.rate, storage_path: `${AUDIO_BUCKET}/${path}`, bytes: wav.length,
  }, { onConflict: "boot_id,clip_seq" });
  if (rowErr) throw rowErr;
  await db.from("boot_audio_chunks").delete().eq("boot_id", bootId).eq("clip", m.clip);
  return { ok: true, have: m.n, done: true };
}

/** The placement the boot was on at `at`: the latest one put on by then and not yet taken off or cancelled. */
async function deploymentAt(db: SupabaseClient, bootId: string, at: string): Promise<string | null> {
  const { data: d } = await db.from("boot_deployments").select("id, unlocked_at, cancelled_at")
    .eq("boot_id", bootId).lte("applied_at", at).order("applied_at", { ascending: false }).limit(1).maybeSingle();
  if (!d) return null;
  const ended = [d.unlocked_at, d.cancelled_at].some((x) => x && x < at);
  return ended ? null : d.id;
}
