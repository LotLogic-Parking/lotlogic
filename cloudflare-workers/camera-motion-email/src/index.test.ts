import { assertEquals } from "jsr:@std/assert@1";
import worker from "./index.ts";

const ENV = {
  RUNNER_URL: "https://runner.test/",
  RUNNER_SECRET: "s3cret",
  CAMERAS: '{"dumpster-norman": "18ef3c73648c"}',
  FORWARD_TO: "person@example.com",
  FORWARD_ALERTS: "0",
};

/** Runs one email through the worker with a fake runner; returns the runner calls and the forwards. */
async function deliver(over: Partial<typeof ENV>, subject: string, status: number, to = "dumpster-norman@lotlogicparking.com") {
  const calls: string[] = [];
  const forwards: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((url: string) => {
    calls.push(String(url));
    return Promise.resolve(new Response("{}", { status }));
  }) as typeof fetch;
  try {
    await worker.email({
      from: "alerts@okam.test", to, headers: new Headers({ subject }), raw: new ReadableStream(), rawSize: 0,
      setReject() {}, forward(a: string) { forwards.push(a); return Promise.resolve(); },
    }, { ...ENV, ...over }, { waitUntil() {}, passThroughOnException() {} });
  } finally {
    globalThis.fetch = real;
  }
  return { calls, forwards };
}

Deno.test("a motion alert asks the runner to record, and is not forwarded", async () => {
  assertEquals(await deliver({}, "Motion detected", 200), { calls: ["https://runner.test/motion/alert"], forwards: [] });
});

Deno.test("an alert copy goes to FORWARD_TO while FORWARD_ALERTS is 1", async () => {
  assertEquals((await deliver({ FORWARD_ALERTS: "1" }, "Motion detected", 200)).forwards, ["person@example.com"]);
});

Deno.test("an alert the runner refuses, or that can't be signed, still reaches a person, once", async () => {
  assertEquals((await deliver({}, "Motion detected", 401)).forwards, ["person@example.com"]);
  assertEquals((await deliver({ FORWARD_ALERTS: "1" }, "Motion detected", 500)).forwards, ["person@example.com"]);
  assertEquals(await deliver({ RUNNER_SECRET: "" }, "Motion detected", 200), { calls: [], forwards: ["person@example.com"] });
});

Deno.test("a binding code and mail to an unknown address are forwarded, never recorded", async () => {
  assertEquals(await deliver({}, "Your verification code", 200), { calls: [], forwards: ["person@example.com"] });
  assertEquals(await deliver({}, "Motion detected", 200, "other@lotlogicparking.com"), { calls: [], forwards: ["person@example.com"] });
});
