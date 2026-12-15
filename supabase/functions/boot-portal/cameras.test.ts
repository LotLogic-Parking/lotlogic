import { assert, assertEquals } from "jsr:@std/assert@1";
import { cameraPass, PASS_SECONDS, signPass } from "./cameras.ts";

Deno.test("no pass when the runner isn't configured", async () => {
  assertEquals(await cameraPass("x", {}), null);
  assertEquals(await cameraPass("x", { url: "https://r.example" }), null);
});

Deno.test("the pass verifies the way the runner checks it (HMAC-SHA256 over the base64url body)", async () => {
  const now = Date.UTC(2026, 11, 14, 22, 0, 0);
  const p = await cameraPass("member:1", { url: "https://r.example/", secret: "s3cret" }, now);
  assert(p);
  assertEquals(p.url, "https://r.example");
  const [body, sig] = p.token.split(".");
  const claims = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/")));
  assertEquals(claims, { exp: now / 1000 + PASS_SECONDS, sub: "member:1" });
  assertEquals(p.expires_at, new Date((now / 1000 + PASS_SECONDS) * 1000).toISOString());
  // Same input, same signature; another secret, another signature.
  assertEquals((await signPass("s3cret", claims)).split(".")[1], sig);
  assert((await signPass("other", claims)).split(".")[1] !== sig);
});
