import { test } from "node:test"; import assert from "node:assert/strict";
import { beFetch, beMap, orderBody, requestBody, beQuote, beCreateOrder, classifyBulk, RAW_PATHS, KIND_SERVICE } from "./bulkepin.ts"; import { ProviderError, parseCost, toUnits, fromUnits } from "./providers.ts";
const MAP = { "*": { kind_key: "kind", offers_list: "data", offer_id: "id", offer_price: "price", quote_price: "price", order_id: "id", order_status: "status", order_codes: "codes", order_charged: "charged" } };
const env = { BULKEPIN_API_KEY: "be_live_SECRET", BULKEPIN_BASE_URL: "https://be.test/api/public/v1", BULKEPIN_FIELD_MAP: JSON.stringify(MAP) };
const res = (status: number, body: unknown, h: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: h });

test("Bearer auth on the documented base URL; key never in the URL", async () => {
  let url = "", auth = ""; await beFetch(env, "/ping", {}, (async (u: string, i: any) => { url = u; auth = i.headers.authorization; return res(200, { ok: 1 }); }) as any);
  assert.equal(url, "https://be.test/api/public/v1/ping"); assert.equal(auth, "Bearer be_live_SECRET"); assert.ok(!url.includes("SECRET"));
});
test("no key configured -> 503 provider_not_configured, nothing is sent", async () => { let n = 0; await assert.rejects(beFetch({}, "/ping", {}, (async () => { n++; return res(200, {}); }) as any), (e: any) => e.status === 503 && e.type === "provider_not_configured"); assert.equal(n, 0); });
test("429 on GET: honours Retry-After once; 429 on POST is never retried and is a definite rejection", async () => {
  let n = 0; const d = await beFetch(env, "/balance", {}, (async () => (++n === 1 ? res(429, {}, { "retry-after": "0" }) : res(200, { b: 1 }))) as any); assert.equal(n, 2); assert.equal(d.b, 1);
  let m = 0; await assert.rejects(beFetch(env, "/orders", { method: "POST", body: {} }, (async () => { m++; return res(429, {}, { "retry-after": "7" }); }) as any), (e: any) => e.definite && e.retryAfter === 7 && e.type === "rate_limited"); assert.equal(m, 1);
});
test("503 is a service problem (not proof of no stock) and its outcome is unknown; network error unknown too", async () => {
  await assert.rejects(beFetch(env, "/orders", { method: "POST", body: {} }, (async () => res(503, {})) as any), (e: any) => e.type === "service_unavailable" && !e.definite);
  await assert.rejects(beFetch(env, "/orders", {}, (async () => { throw new Error("net"); }) as any), (e: any) => e.type === "network" && !e.definite);
  await assert.rejects(beFetch(env, "/orders", { method: "POST", body: {} }, (async () => res(422, { error: "invalid" })) as any), (e: any) => e.definite && e.type === "invalid");
});
test("field map is owner-supplied: missing => fails closed (501), never guessed", () => {
  assert.throws(() => beMap({ BULKEPIN_API_KEY: "k" }), (e: any) => e.status === 501 && e.type === "provider_mapping_unconfirmed");
  assert.throws(() => beMap({ BULKEPIN_FIELD_MAP: JSON.stringify({ "*": { kind_key: "kind" } }) }), (e: any) => e.status === 501);
  assert.equal(beMap(env).quote_price, "price"); assert.equal(beMap({ ...env, BULKEPIN_FIELD_MAP: JSON.stringify({ ...MAP, "telegram-stars": { quote_price: "data.total" } }) }, "telegram-stars").quote_price, "data.total");
});
test("documented body fields per kind, exactly", () => {
  assert.deepEqual(orderBody("giftcards", { category_id: "c", card_id: "k", evil: 1 }), { category_id: "c", card_id: "k" });
  assert.deepEqual(orderBody("topups", { category_id: "c", offer_id: "o", fields: { uid: "123" } }), { category_id: "c", offer_id: "o", fields: { uid: "123" } });
  assert.deepEqual(orderBody("gamekeys", { game_id: "g", key_id: "k" }), { game_id: "g", key_id: "k" });
  assert.deepEqual(orderBody("steam-gift", { app_id: "1", sub_id: "2", region: "US", invite_url: "https://s.team/p/x" }), { app_id: "1", sub_id: "2", region: "US", invite_url: "https://s.team/p/x" });
  assert.deepEqual(orderBody("steam-topup", { steamLogin: "me", currency: "USD", amount: "10" }), { steamLogin: "me", currency: "USD", amount: 10 });
  assert.deepEqual(orderBody("telegram-premium", { telegram_username: "@abcde", months: 3 }), { telegram_username: "abcde", months: 3 });
  assert.deepEqual(orderBody("manual", { manual_service_id: "m", product_id: "p", fields: { a: "b" } }), { manual_service_id: "m", product_id: "p", fields: { a: "b" } });
});
test("Telegram Stars 50..10000; username, URL, fields validated", () => {
  assert.equal((orderBody("telegram-stars", { telegram_username: "abcde", quantity: 50 }) as any).quantity, 50); assert.equal((orderBody("telegram-stars", { telegram_username: "abcde", quantity: 10000 }) as any).quantity, 10000);
  for (const q of [49, 10001, 50.5, "x"]) assert.throws(() => orderBody("telegram-stars", { telegram_username: "abcde", quantity: q }), (e: any) => e.status === 400);
  assert.throws(() => orderBody("telegram-stars", { telegram_username: "a b", quantity: 50 }), (e: any) => e.status === 400);
  assert.throws(() => orderBody("steam-gift", { app_id: "1", sub_id: "2", region: "US", invite_url: "http://x" }), (e: any) => e.status === 400);
  assert.throws(() => orderBody("topups", { category_id: "c", offer_id: "o", fields: {} }), (e: any) => e.status === 400);
  assert.throws(() => orderBody("topups", { category_id: "c", offer_id: "o", fields: { "bad key": "1" } }), (e: any) => e.status === 400);
});
test("quote body has no idempotency_key; order body has it; kind sent under the owner-confirmed key", async () => {
  assert.deepEqual(requestBody(env, "giftcards", { category_id: "c", card_id: "k" }), { kind: "giftcards", category_id: "c", card_id: "k" });
  let q: any, o: any;
  const f = (async (u: string, i: any) => { const b = JSON.parse(i.body); if (u.endsWith("/quote")) { q = b; return res(200, { price: "1.2345" }); } o = b; return res(200, { id: "BE-9", status: "pending" }); }) as any;
  assert.equal((await beQuote(env, "giftcards", { category_id: "c", card_id: "k" }, f)).cost, "1.2345"); assert.ok(!("idempotency_key" in q));
  const c = await beCreateOrder(env, "giftcards", { category_id: "c", card_id: "k" }, "lamha-abc", f); assert.equal(c.id, "BE-9"); assert.equal(o.idempotency_key, "lamha-abc");
});
test("prices: exact 4 decimals as strings; junk rejected", async () => {
  assert.equal(parseCost("12.5"), "12.5000"); assert.equal(fromUnits(toUnits("0.0001")), "0.0001");
  for (const v of ["0", "-1", "1.23456", "abc", "", null, "1e3"]) assert.throws(() => parseCost(v), (e: any) => e.type === "bad_price");
  await assert.rejects(beQuote(env, "giftcards", { category_id: "c", card_id: "k" }, (async () => res(200, { price: "0.00" })) as any), (e: any) => e.type === "bad_price");
});
test("order id missing in create response => unmapped (outcome unknown, not definite)", async () => { await assert.rejects(beCreateOrder(env, "giftcards", { category_id: "c", card_id: "k" }, "lamha-x", (async () => res(200, { nothing: 1 })) as any), (e: any) => e.type === "unmapped_response" && !e.definite); });
test("documented statuses map to wait / complete / refund; unknown never guessed", () => {
  for (const s of ["pending", "processing"]) assert.equal(classifyBulk(env, "giftcards", { status: s }).action, "wait");
  const c = classifyBulk(env, "giftcards", { status: "completed", codes: ["A-1"], charged: "9.5" }); assert.equal(c.action, "complete"); assert.deepEqual(c.codes, ["A-1"]); assert.equal(c.charged, "9.5000");
  for (const s of ["failed", "cancelled", "refunded"]) assert.equal(classifyBulk(env, "giftcards", { status: s }).action, "refund");
  assert.throws(() => classifyBulk(env, "giftcards", { status: "weird" }), (e: any) => e.type === "unknown_status");
});
test("admin raw probe whitelist: GET reads only", () => {
  for (const p of ["/ping", "/balance", "/catalog", "/products", "/offers", "/orders", "/orders/abc-1"]) assert.ok(RAW_PATHS.some(r => r.test(p)), p);
  for (const p of ["/quote", "/orders/../x", "/orders/a/b", "/anything"]) assert.ok(!RAW_PATHS.some(r => r.test(p)), p);
  assert.equal(KIND_SERVICE["telegram-stars"], "telegram");
});
