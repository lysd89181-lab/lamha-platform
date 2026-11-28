import { test } from "node:test"; import assert from "node:assert/strict";
import { rank, mayFailover, type Candidate } from "./routing.ts";
const c = (provider: string, cost: string, o: Partial<Candidate> = {}): Candidate => ({ provider, cost, matched: true, available: true, ...o });
test("auto picks the lowest REAL cost (exact decimals, not float/string compare)", () => {
  assert.equal(rank([c("resellcodes", "10.0000"), c("bulkepin", "9.9999")]).chosen?.provider, "bulkepin");
  assert.equal(rank([c("bulkepin", "9.5000"), c("resellcodes", "10.0000")]).chosen?.provider, "bulkepin");
  assert.equal(rank([c("a", "100.0000"), c("b", "99.0000")]).chosen?.provider, "b"); // "100" < "99" as strings: must not happen
});
test("unmatched / unavailable / disabled / down providers are never chosen", () => {
  assert.equal(rank([c("bulkepin", "1.0000", { matched: false }), c("resellcodes", "5.0000")]).chosen?.provider, "resellcodes");
  assert.equal(rank([c("bulkepin", "1.0000", { available: false }), c("resellcodes", "5.0000")]).chosen?.provider, "resellcodes");
  assert.equal(rank([c("bulkepin", "1.0000"), c("resellcodes", "5.0000")], { disabledProviders: ["bulkepin"] }).chosen?.provider, "resellcodes");
  assert.equal(rank([c("bulkepin", "1.0000"), c("resellcodes", "5.0000")], { health: { bulkepin: "down" } }).chosen?.provider, "resellcodes");
  const none = rank([c("bulkepin", "1.0000", { available: false })]); assert.equal(none.chosen, null); assert.equal(none.reason, "no_matching_available_offer");
});
test("ties: healthier, then more reliable, then admin priority, then name", () => {
  assert.equal(rank([c("a", "5.0000"), c("b", "5.0000")], { health: { a: "degraded" } }).chosen?.provider, "b");
  assert.equal(rank([c("a", "5.0000"), c("b", "5.0000")], { reliability: { a: 0.9, b: 0.99 } }).chosen?.provider, "b");
  assert.equal(rank([c("a", "5.0000"), c("b", "5.0000")], { priority: ["b", "a"] }).chosen?.provider, "b");
  assert.equal(rank([c("b", "5.0000"), c("a", "5.0000")]).chosen?.provider, "a");
});
test("pinned/manual are strict: a down target means NO route, never a silent fallback; disabled means nobody", () => {
  assert.equal(rank([c("bulkepin", "1.0000"), c("resellcodes", "5.0000")], { mode: "pinned", provider: "resellcodes" }).chosen?.provider, "resellcodes");
  assert.equal(rank([c("bulkepin", "1.0000"), c("resellcodes", "5.0000")], { mode: "manual", provider: "resellcodes" }).chosen?.provider, "resellcodes");
  const r = rank([c("bulkepin", "1.0000"), c("resellcodes", "5.0000")], { mode: "pinned", provider: "resellcodes", health: { resellcodes: "down" } }); assert.equal(r.chosen, null); assert.equal(r.reason, "target_provider_unavailable");
  assert.equal(rank([c("bulkepin", "1.0000")], { mode: "disabled" }).chosen, null);
});
test("min profit guard uses the DB sell price passed in", () => {
  const sell = (cost: string) => (Number(cost) * 1.02).toFixed(4); // 2% margin
  assert.equal(rank([c("a", "10.0000")], { minProfitUsd: "0.5000" }, sell).reason, "below_min_profit");
  assert.equal(rank([c("a", "10.0000"), c("b", "40.0000")], { minProfitUsd: "0.5000" }, sell).chosen?.provider, "b");
});
test("fail-over only when the first attempt is known-not-executed AND refunded", () => {
  assert.equal(mayFailover({ definite: true, refunded: true }), true);
  assert.equal(mayFailover({ definite: false, refunded: false }), false);
  assert.equal(mayFailover({ definite: true, refunded: false }), false);
});
