import { assert, assertEquals } from "jsr:@std/assert@1";
import { alertRequest, cameraFor, isAccountMail } from "./logic.ts";

const CAMS = '{"dumpster-3027": "18EF3C11CE77", "dumpster-norman": "18ef3c73648c", "bad": "nope"}';

Deno.test("cameraFor maps the address's local part, any case, ignoring +tags", () => {
  assertEquals(cameraFor("Dumpster-3027@LotLogicParking.com", CAMS), "18ef3c11ce77");
  assertEquals(cameraFor("dumpster-norman+okam@lotlogicparking.com", CAMS), "18ef3c73648c");
  assertEquals(cameraFor("someone@lotlogicparking.com", CAMS), null);
  assertEquals(cameraFor("bad@lotlogicparking.com", CAMS), null);
  assertEquals(cameraFor("dumpster-3027@lotlogicparking.com", "not json"), null);
});

Deno.test("isAccountMail passes on binding codes, not alerts", () => {
  assert(isAccountMail("Your verification code is 123456"));
  assert(isAccountMail("Email binding"));
  assert(!isAccountMail("Motion detected on Dumpster"));
  assert(!isAccountMail("Alarm message"));
});

Deno.test("alertRequest signs the body like the runner checks it (hex HMAC-SHA256)", async () => {
  const { body, signature } = await alertRequest("18ef3c11ce77", "s3cret", 1_766_300_000_000);
  assertEquals(body, '{"camera":"18ef3c11ce77","sent":1766300000}');
  // python: hmac.new(b"s3cret", body, hashlib.sha256).hexdigest()
  assertEquals(signature, "bf3e2053df7a55fddbc360064538311cd991c49662d0dcc62dcea088984dd20e");
});
