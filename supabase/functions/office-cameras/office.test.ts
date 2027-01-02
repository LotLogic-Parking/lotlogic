import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { groupMotion, motionPath, officePass, officeProperty, parseMotionName, PASS_SECONDS, readClipRequest, runnerSigOk } from "./office.ts";

const P = "16eb1e60-8cea-4e1a-aed4-a92bf8200cb8";
const OTHER = "78e8c132-4fbe-4869-84a8-ba4bd5d478a3";
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
async function sign(secret: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
}

Deno.test("the office pass carries the property ids it opens, signed the way the runner checks", async () => {
  const now = Date.UTC(2026, 11, 18, 15, 0, 0);
  assertEquals(await officePass("office:k", [P], {}), null);
  const p = await officePass("office:k", [P], { url: "https://r.example/", secret: "s3cret" }, now);
  assert(p);
  assertEquals(p.url, "https://r.example");
  const [body, sig] = p.token.split(".");
  const claims = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/")));
  assertEquals(claims, { exp: now / 1000 + PASS_SECONDS, sub: "office:k", props: [P] });
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("s3cret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assertEquals(sig, want);
});

Deno.test("only an office whose /auth/me lists the property, or a platform admin, gets in", () => {
  const office = { type: "owner", is_platform_admin: false, properties: [{ id: P, name: "Norman Lofts", role: "admin" }] };
  assertEquals(officeProperty(office, P), { id: P, name: "Norman Lofts" });
  assertEquals(officeProperty({ ...office, properties: [{ id: P, role: "viewer" }] }, P)?.id, P);
  assertEquals(officeProperty({ ...office, properties: [{ id: P, role: "viewer", member_status: "active" }] }, P)?.id, P);
  assertEquals(officeProperty({ ...office, properties: [{ id: P, role: "viewer", member_status: "pending" }] }, P), null); // asked to join, not in
  assertEquals(officeProperty(office, OTHER), null);
  assertEquals(officeProperty(office, "not-a-uuid"), null);
  assertEquals(officeProperty({ type: "partner", properties: [{ id: P }] }, P), null); // a tow company: no
  assertEquals(officeProperty({ type: "owner", is_platform_admin: true, properties: [] }, OTHER)?.id, OTHER);
  assertEquals(officeProperty(null, P), null);
});

Deno.test("motion pictures are named so that name order is time order, and read back", () => {
  const at = new Date("2026-12-18T15:04:05.678Z");
  const path = motionPath(P.toUpperCase(), "18ef3c73648c", at);
  assertEquals(path, `${P}/2026-12-18T15-04-05-678Z_18ef3c73648c.jpg`);
  assertEquals(parseMotionName(path.split("/")[1]), { at: at.toISOString(), camera_id: "18ef3c73648c", ext: "jpg" });
  assertEquals(motionPath(P, "18ef3c73648c", at, "mp4"), `${P}/2026-12-18T15-04-05-678Z_18ef3c73648c.mp4`);
  assertEquals(parseMotionName(".emptyFolderPlaceholder"), null);
  assert(motionPath(P, "18ef3c73648c", new Date("2026-12-18T15:04:06Z")) > path);
});

Deno.test("a runner upload needs the runner's signature over the exact body", async () => {
  const body = JSON.stringify({ a: 1 });
  assert(await runnerSigOk("s", body, await sign("s", body)));
  assert(!(await runnerSigOk("s", body + " ", await sign("s", body))));
  assert(!(await runnerSigOk("s", body, await sign("t", body))));
  assert(!(await runnerSigOk(undefined, body, await sign("s", body))));
  assert(!(await runnerSigOk("s", body, null)));
});

Deno.test("a still and a clip with the same name are one event; a clip still uploading shows without its video", () => {
  const n = (t: string, ext: string) => `2026-12-18T15-0${t}-00-000Z_18ef3c73648c.${ext}`;
  assertEquals(groupMotion([n("5", "mp4"), n("5", "jpg"), n("4", "jpg"), "x.txt"]), [
    { at: "2026-12-18T15:05:00.000Z", camera_id: "18ef3c73648c", jpg: n("5", "jpg"), mp4: n("5", "mp4") },
    { at: "2026-12-18T15:04:00.000Z", camera_id: "18ef3c73648c", jpg: n("4", "jpg"), mp4: null },
  ]);
});

Deno.test("a request for upload links is checked: property, camera, a recent time", () => {
  const now = Date.UTC(2026, 11, 18, 15, 0, 0);
  const ok = { property_id: P, camera_id: "18ef3c73648c", detected_at: new Date(now - 200_000).toISOString() };
  const u = readClipRequest(ok, now);
  assertEquals([u.propertyId, u.cameraId], [P, "18ef3c73648c"]);
  assertThrows(() => readClipRequest({ ...ok, property_id: "x" }, now));
  assertThrows(() => readClipRequest({ ...ok, camera_id: "../../x" }, now));
  assertThrows(() => readClipRequest({ ...ok, detected_at: new Date(now - 3600_000).toISOString() }, now));
});
