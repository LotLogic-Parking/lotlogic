import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { plateVerdict, type ResidentRow, type VisitorRow } from "./plate_check.ts";

const NOW = new Date("2027-01-02T18:00:00Z");
const P = "prop-1";
const h = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const base = { plate: "ABC1234", propertyId: P, now: NOW, doNotTow: false, requests: [], residents: [] as ResidentRow[], visitors: [] as VisitorRow[] };
const res = (o: Partial<ResidentRow>): ResidentRow => ({ id: "r1", property_id: P, plate_text: "abc-1234", status: "approved", active: true, created_at: h(-500), ...o });
const vis = (o: Partial<VisitorRow>): VisitorRow => ({ id: "v1", property_id: P, plate_text: "ABC 1234", status: "active", valid_until: h(3), ...o });
const req = (kind: string, o = {}) => ({ property_id: P, kind, status: "active", normalized_plate: "ABC1234", normalized_back_plate: null, created_at: h(-1), expires_at: null, ...o });

Deno.test("no parking pass at all is a violation", () => {
  assertEquals(plateVerdict(base), { violation: true, code: "no_pass" });
});

Deno.test("an approved resident plate, typed with a dash, is a resident", () => {
  assertEquals(plateVerdict({ ...base, residents: [res({})] }), { violation: false, code: "resident", resident_id: "r1" });
});

Deno.test("a resident plate at another property does not cover this one", () => {
  assertEquals(plateVerdict({ ...base, residents: [res({ property_id: "prop-2" })] }).code, "no_pass");
});

Deno.test("a pending resident request protects for 72 hours, then not", () => {
  assertEquals(plateVerdict({ ...base, residents: [res({ status: "pending", created_at: h(-10) })] }).code, "resident_pending");
  assertEquals(plateVerdict({ ...base, residents: [res({ status: "pending", created_at: h(-80) })] }).code, "no_pass");
});

Deno.test("a live visitor pass is a visitor; an ended one is the violation's reason", () => {
  assertEquals(plateVerdict({ ...base, visitors: [vis({})] }), { violation: false, code: "visitor", visitor_id: "v1" });
  assertEquals(plateVerdict({ ...base, visitors: [vis({ status: "expired", valid_until: h(-2) })] }), { violation: true, code: "visitor_ended", visitor_id: "v1" });
  assertEquals(plateVerdict({ ...base, visitors: [vis({ status: "active", valid_until: h(-1) })] }).code, "visitor_ended");
});

Deno.test("a visitor pass that ended weeks ago is just no pass", () => {
  assertEquals(plateVerdict({ ...base, visitors: [vis({ status: "expired", valid_until: h(-24 * 30) })] }).code, "no_pass");
});

Deno.test("the back plate matches too", () => {
  assertEquals(plateVerdict({ ...base, visitors: [vis({ plate_text: "ZZZ9", normalized_back_plate: "ABC1234" })] }).code, "visitor");
});

Deno.test("do-not-tow and an office hold protect; an office tow request is a violation", () => {
  assertEquals(plateVerdict({ ...base, doNotTow: true }).code, "do_not_tow");
  assertEquals(plateVerdict({ ...base, requests: [req("hold")] }).code, "hold");
  assertEquals(plateVerdict({ ...base, requests: [req("tow")] }), { violation: true, code: "tow_requested" });
  assertEquals(plateVerdict({ ...base, requests: [req("hold", { expires_at: h(-1) })] }).code, "no_pass");
});

Deno.test("a resident outranks an office tow request; a rejected registration is the reason when nothing else", () => {
  assertEquals(plateVerdict({ ...base, residents: [res({})], requests: [req("tow")] }).code, "resident");
  assertEquals(plateVerdict({ ...base, residents: [res({ status: "rejected" })] }), { violation: true, code: "resident_rejected", resident_id: "r1" });
});
