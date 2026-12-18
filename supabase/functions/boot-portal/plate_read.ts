// plate_read.ts: the agent's photo of the plate, read by Plate Recognizer, so nobody types the plate or the car
// (owner, 2026-12-18: "the backend should pull plate and make of the car"). The read only fills the boot screen: the
// agent checks it, can correct it, and signs for what is placed. When nothing can be read the agent types the plate.
//
// Make, model and color need Plate Recognizer's MMC add-on. Without it the reader answers 402/403 to mmc=true: the
// plate is read again without it (camera-snapshot/mmc.ts handles the same answer for the cameras).

export type PlateRead = {
  plate: string | null; state: string | null; score: number | null;
  make: string | null; model: string | null; color: string | null;
};
export const NO_READ: PlateRead = { plate: null, state: null, score: null, make: null, model: null, color: null };
export const PLATE_READER_URL = "https://api.platerecognizer.com/v1/plate-reader/";
/** A make, model or color below this score is left for the agent rather than guessed. */
export const MMC_MIN_SCORE = 0.5;

// deno-lint-ignore no-explicit-any
type Any = any;
const word = (s: unknown) =>
  typeof s === "string" && s.trim() ? s.trim().replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : null;

/** The best plate in a Plate Recognizer answer: plate (as boot-portal stores it), US state, and the car if it was read. */
export function parsePlateRead(body: unknown): PlateRead {
  const results: Any[] = Array.isArray((body as Any)?.results) ? (body as Any).results : [];
  const best = results.filter((r) => typeof r?.plate === "string" && r.plate.trim())
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))[0];
  if (!best) return { ...NO_READ };
  const plate = String(best.plate).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  const state = /^us-([a-z]{2})$/i.exec(String(best.region?.code ?? ""))?.[1]?.toUpperCase() ?? null;
  const mm = Array.isArray(best.model_make) ? best.model_make[0] : null;
  const col = Array.isArray(best.color) ? best.color[0] : null;
  const sure = (x: Any) => x && (typeof x.score !== "number" || x.score >= MMC_MIN_SCORE);
  return {
    plate: plate || null, state, score: typeof best.score === "number" ? best.score : null,
    make: sure(mm) ? word(mm.make) : null,
    model: sure(mm) ? word(mm.model) : null,
    color: sure(col) ? word(col.color) : null,
  };
}

/** Send the photo to Plate Recognizer (US plates, make/model/color when the plan has it) and read the answer. */
export async function readPlate(
  image: Blob,
  opts: { token: string; url?: string; fetchFn?: typeof fetch; timeoutMs?: number },
): Promise<PlateRead> {
  const call = (mmc: boolean) => {
    const fd = new FormData();
    fd.append("upload", image, "plate.jpg");
    fd.append("regions", "us");
    if (mmc) fd.append("mmc", "true");
    return (opts.fetchFn ?? fetch)(opts.url ?? PLATE_READER_URL, {
      method: "POST", headers: { Authorization: `Token ${opts.token}` }, body: fd,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15000),
    });
  };
  let res = await call(true);
  if (res.status === 402 || res.status === 403) res = await call(false);
  if (!res.ok) throw new Error(`plate reader answered ${res.status}`);
  return parsePlateRead(await res.json());
}
