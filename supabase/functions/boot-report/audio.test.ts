import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { HttpError } from "../_shared/boot.ts";
import { clipFacts, contiguous, decodeImaAdpcm, parseChunk, pcmWav } from "./audio.ts";

const code = (f: () => unknown) => {
  try { f(); } catch (e) { if (e instanceof HttpError) return e.code; throw e; }
  return null;
};
const chunk = (over: Record<string, unknown> = {}) =>
  ({ clip: 3, off: 0, n: 256 * 44, rate: 8000, ba: 256, spb: 505, d: "AAAA", ...over });

Deno.test("parseChunk takes a 0xA1 chunk header", () => {
  assertEquals(parseChunk(chunk()).clip, 3);
  assertEquals(parseChunk(chunk({ off: 512 })).off, 512);
});

Deno.test("parseChunk refuses what the puck never sends", () => {
  for (const bad of [{ clip: 0 }, { off: -256 }, { off: 100 }, { n: 0 }, { n: 200000 }, { rate: 100 }, { ba: 512 },
                     { spb: 1017 }, { d: 7 }, { clip: "x" }]) {
    assertEquals(code(() => parseChunk(chunk(bad))), "bad_audio", JSON.stringify(bad));
  }
});

Deno.test("contiguous counts bytes held in order from 0", () => {
  assertEquals(contiguous([]), 0);
  assertEquals(contiguous([{ off: 0, len: 256 }, { off: 256, len: 512 }]), 768);
  assertEquals(contiguous([{ off: 0, len: 256 }, { off: 1024, len: 256 }]), 256);   // a gap stops it
  assertEquals(contiguous([{ off: 256, len: 256 }]), 0);
});

Deno.test("decodeImaAdpcm: header sample, then silence codes hold near it", () => {
  const block = new Uint8Array(256);
  block[0] = 0xe8; block[1] = 0x03;   // first sample 1000
  block[2] = 0;                       // step index 0
  // codes 0 and 8 alternate: +step/8 then -step/8 with step 7 -> 0, so the level stays at 1000
  for (let i = 4; i < 256; i++) block[i] = 0x80;
  const pcm = decodeImaAdpcm(block, 256, 505);
  assertEquals(pcm.length, 505);
  assertEquals(pcm[0], 1000);
  assertEquals(pcm[504], 1000);
});

Deno.test("decodeImaAdpcm reads a negative first sample and ignores a partial block", () => {
  const data = new Uint8Array(256 + 100);
  data[0] = 0x18; data[1] = 0xfc;     // -1000
  assertEquals(decodeImaAdpcm(data, 256, 505)[0], -1000);
  assertEquals(decodeImaAdpcm(data, 256, 505).length, 505);
});

Deno.test("pcmWav writes a 16-bit mono header and normalises the peak", () => {
  const wav = pcmWav(Int16Array.from([0, 1000, -500]), 8000);
  const v = new DataView(wav.buffer);
  assertEquals(new TextDecoder().decode(wav.slice(0, 4)), "RIFF");
  assertEquals(v.getUint16(22, true), 1);      // mono
  assertEquals(v.getUint32(24, true), 8000);
  assertEquals(v.getUint16(34, true), 16);
  assertEquals(v.getUint32(40, true), 6);
  assertEquals(v.getInt16(46, true), 29000);   // peak 1000 -> 29000 (gain 29)
  assertEquals(v.getInt16(48, true), -14500);
});

Deno.test("pcmWav caps the gain at 32 for near-silence", () => {
  const v = new DataView(pcmWav(Int16Array.from([10]), 8000).buffer);
  assertEquals(v.getInt16(44, true), 320);
});

Deno.test("clipFacts: puck clock, trigger, marker and level", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  const f = clipFacts({ t: 1796040000, why: 1, trig: 256 * 158, max: -42 }, 505 * 475, 8000, now);
  assertEquals(f.recorded_at, new Date(1796040000 * 1000).toISOString());
  assertEquals(f.clock_known, true);
  assertEquals(f.trigger, "talking");
  assertEquals(f.trigger_at_s, 9.97);   // 158 blocks * 505 samples / 8000
  assertEquals(f.seconds, 29.98);
  assertEquals(f.max_dbfs, -42);
});

Deno.test("clipFacts: no clock yet uses the upload time; unknown trigger and bad level", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  const f = clipFacts({ t: 1234, why: 9, max: 30 }, 8000, 8000, now);
  assertEquals(f.recorded_at, now.toISOString());
  assertEquals(f.clock_known, false);
  assertEquals(f.trigger, "unknown");
  assertEquals(f.trigger_at_s, 0);
  assertEquals(f.max_dbfs, null);
  assertEquals(clipFacts({ why: 4 }, 8000, 8000, now).trigger, "motion");
});
