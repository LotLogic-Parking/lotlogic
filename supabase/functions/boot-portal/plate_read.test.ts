import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { NO_READ, parsePlateRead, readPlate } from "./plate_read.ts";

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
