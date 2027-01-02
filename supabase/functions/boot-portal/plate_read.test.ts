import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { NO_READ, parsePlateBox, parsePlateRead, readPlate, readPlateAndBox, SCAN_FRAME_MAX_CHARS, scanFrame } from "./plate_read.ts";

const PR = {
  results: [
    { plate: "kmd4821", score: 0.91, region: { code: "us-nc" },
      model_make: [{ make: "toyota", model: "camry", score: 0.8 }], color: [{ color: "white", score: 0.9 }] },
    { plate: "zz1", score: 0.4, region: { code: "us-sc" } },
  ],
};

Deno.test("parsePlateRead: the best plate, its state, and the car", () => {
  assertEquals(parsePlateRead(PR), { plate: "KMD4821", state: "NC", score: 0.91, make: "Toyota", model: "Camry", color: "White" });
});

Deno.test("parsePlateRead: no plate, a foreign region, an unsure make", () => {
  assertEquals(parsePlateRead({ results: [] }), NO_READ);
  assertEquals(parsePlateRead(null), NO_READ);
  const r = parsePlateRead({ results: [{ plate: "ab-12", score: 0.7, region: { code: "ca-on" },
    model_make: [{ make: "ford", model: "f_150", score: 0.2 }], color: [{ color: "dark_blue", score: 0.6 }] }] });
  assertEquals(r, { plate: "AB12", state: null, score: 0.7, make: null, model: null, color: "Dark Blue" });
});

Deno.test("readPlate: asks for make/model/color, and reads the plate alone when the plan has no MMC", async () => {
  const sent: string[] = [];
  const fetchFn = (async (_u: string, init: RequestInit) => {
    const mmc = (init.body as FormData).get("mmc");
    sent.push(String(mmc));
    if (mmc) return new Response("{}", { status: 403 });
    return Response.json({ results: [{ plate: "kmd4821", score: 0.9, region: { code: "us-nc" } }] });
  }) as typeof fetch;
  const r = await readPlate(new Blob([new Uint8Array([1])], { type: "image/jpeg" }), { token: "t", fetchFn });
  assertEquals(sent, ["true", "null"]);
  assertEquals(r.plate, "KMD4821");
  assertEquals(r.make, null);
});

Deno.test("readPlate: a reader error is thrown, for the route to answer 'type it'", async () => {
  const fetchFn = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
  await assertRejects(() => readPlate(new Blob([]), { token: "t", fetchFn }));
});

Deno.test("parsePlateBox: the best plate's box, or null", () => {
  const body = { results: [
    { plate: "zz1", score: 0.4, box: { xmin: 1, ymin: 2, xmax: 3, ymax: 4 } },
    { plate: "kmd4821", score: 0.91, box: { xmin: 310, ymin: 220, xmax: 520, ymax: 300 } },
  ] };
  assertEquals(parsePlateBox(body), { xmin: 310, ymin: 220, xmax: 520, ymax: 300 });
  assertEquals(parsePlateBox({ results: [{ plate: "kmd4821", score: 0.9 }] }), null);
  assertEquals(parsePlateBox({ results: [{ plate: "kmd4821", box: { xmin: 5, ymin: 5, xmax: 5, ymax: 9 } }] }), null);
  assertEquals(parsePlateBox(null), null);
});

Deno.test("readPlateAndBox: the read and the box from one call", async () => {
  const fetchFn = (async () => Response.json({ results: [{ plate: "kmd4821", score: 0.9, region: { code: "us-nc" },
    box: { xmin: 10, ymin: 20, xmax: 110, ymax: 60 } }] })) as unknown as typeof fetch;
  const r = await readPlateAndBox(new Blob([new Uint8Array([1])]), { token: "t", fetchFn });
  assertEquals(r.read.plate, "KMD4821");
  assertEquals(r.box, { xmin: 10, ymin: 20, xmax: 110, ymax: 60 });
});

Deno.test("scanFrame: a base64 JPEG within the size limit, nothing else", () => {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(120).fill(7)));
  assertEquals(scanFrame(b64)?.length, 120);
  assertEquals(scanFrame(`data:image/jpeg;base64,${b64}`)?.length, 120);
  assertEquals(scanFrame("short"), null);
  assertEquals(scanFrame(b64.replace("B", "!")), null);
  assertEquals(scanFrame("A".repeat(SCAN_FRAME_MAX_CHARS + 4)), null);
  assertEquals(scanFrame(undefined), null);
});
