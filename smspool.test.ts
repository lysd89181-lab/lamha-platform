import { test } from "node:test"; import assert from "node:assert/strict";
import { verifySmsPoolSignature, parseSmsEvent, nextOrderState, isTerminal  , SmsPoolProvider, spFetch, spPurchaseSms, spCheckSms, spRentalPrice, spPurchaseRental, spRentalMessages, spPrice } from "./smspool.ts";
const SECRET = "whsec_unit_test_secret"; const NOW = 1_800_000_000_000; const T = NOW / 1000;
async function sign(body: string, t = T, secret = SECRET, enc: "hex" | "b64" = "hex") {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const m = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${body}`)));
  return `t=${t},v1=${enc === "hex" ? [...m].map(x => x.toString(16).padStart(2, "0")).join("") : btoa(String.fromCharCode(...m))}`;
}
const body = JSON.stringify({ order_code: "ABC", code: "123456" });
test("valid signature (whole secret incl. whsec_ prefix) accepted", async () => { assert.deepEqual(await verifySmsPoolSignature(SECRET, body, await sign(body), NOW), { ok: true, ts: T }); assert.equal((await verifySmsPoolSignature(SECRET, body, await sign(body, T, SECRET, "b64"), NOW)).ok, false); }); // OpenAPI: hex only
test("rejected: wrong secret, tampered body, bad/missing header, secret without prefix", async () => {
  assert.deepEqual(await verifySmsPoolSignature(SECRET, body, await sign(body, T, "whsec_other"), NOW), { ok: false, reason: "mismatch" });
  assert.deepEqual(await verifySmsPoolSignature(SECRET, body + " ", await sign(body), NOW), { ok: false, reason: "mismatch" });
  assert.deepEqual(await verifySmsPoolSignature(SECRET, body, await sign(body, T, "unit_test_secret"), NOW), { ok: false, reason: "mismatch" });
  assert.deepEqual(await verifySmsPoolSignature(SECRET, body, "garbage", NOW), { ok: false, reason: "malformed" });
  assert.deepEqual(await verifySmsPoolSignature(SECRET, body, null, NOW), { ok: false, reason: "missing" });
  assert.deepEqual(await verifySmsPoolSignature(undefined, body, await sign(body), NOW), { ok: false, reason: "missing" });
});
test("timestamp older/newer than 5 minutes is rejected (replay), 4 minutes is fine", async () => {
  assert.deepEqual(await verifySmsPoolSignature(SECRET, body, await sign(body, T - 301), NOW), { ok: false, reason: "stale" });
  assert.deepEqual(await verifySmsPoolSignature(SECRET, body, await sign(body, T + 301), NOW), { ok: false, reason: "stale" });
  assert.equal((await verifySmsPoolSignature(SECRET, body, await sign(body, T - 240), NOW)).ok, true);
});
test("events parse with the documented field names, legacy names included", () => {
  assert.deepEqual(parseSmsEvent("order.code", { order_code: "O1", code: "111", full_code: "Your code 111", unix_timestamp: 5 }), { type: "order.code", orderCode: "O1", code: "111", fullCode: "Your code 111", at: 5 });
  assert.deepEqual(parseSmsEvent("order.code", { orderid: "O2", sms: "222", full_sms: "x 222", timestamp: 6 }), { type: "order.code", orderCode: "O2", code: "222", fullCode: "x 222", at: 6 });
  assert.deepEqual(parseSmsEvent("order.status", { order_code: "O3", status: "refunded" }), { type: "order.status", orderCode: "O3", status: "refunded" });
  assert.deepEqual(parseSmsEvent("rental.sms", { rental_code: "R1", phonenumber: "+1", full_sms: "hi", unix_timestamp: 7 }), { type: "rental.sms", rentalCode: "R1", phone: "+1", fullSms: "hi", at: 7 });
  assert.deepEqual(parseSmsEvent("rental.auto_extend", { rental_code: "R1", phonenumber: "+1", success: true }), { type: "rental.auto_extend", rentalCode: "R1", phone: "+1", success: true });
  assert.deepEqual(parseSmsEvent("webhook.test", {}), { type: "webhook.test" }); assert.equal(parseSmsEvent("balance.low", {}).type, "balance.low"); assert.equal(parseSmsEvent("subaccount.spend_limit", {}).type, "subaccount.spend_limit"); assert.equal(parseSmsEvent("nope", {}).type, "unknown");
});
test("out-of-order events can never move a state backwards", () => {
  assert.equal(nextOrderState("waiting", "code_received"), "code_received"); assert.equal(nextOrderState("code_received", "waiting"), "code_received"); assert.equal(nextOrderState("code_received", "refunded"), "code_received"); // a delivered code is never turned into a refund
  assert.equal(nextOrderState("refunded", "code_received"), "refunded"); assert.equal(nextOrderState("expired", "refunded"), "expired"); assert.equal(nextOrderState("waiting", "garbage"), "waiting");
  assert.ok(isTerminal("cancelled") && isTerminal("code_received") && !isTerminal("waiting"));
});
test("health: /up 200 up, 503 degraded; /up", async () => {
  assert.equal(await SmsPoolProvider.health({}, (async () => new Response("", { status: 200 })) as any), "up");
  assert.equal(await SmsPoolProvider.health({}, (async () => new Response("", { status: 503 })) as any), "degraded");
  assert.equal(await SmsPoolProvider.health({}, (async () => { throw new Error("x"); }) as any), "down");
});

// ---- client, per SMSPool_API.json ----
const E = { SMSPOOL_API_KEY: "sp_SECRET", SMSPOOL_BASE_URL: "https://sp.test" }; const rs = (s: number, b: unknown, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: s, headers: h });
test("form-encoded POST, Bearer header, Idempotency-Key header, key never in URL/body", async () => {
  let u = "", i: any; await spPurchaseSms(E, { country: "US", service: "Telegram", max_price: "0.2400" }, "lamha-ord-1", (async (a: string, b: any) => { u = a; i = b; return rs(200, { success: 1, order_id: "ABCD", number: 1234567890, cost: "0.24", expiration: 1705309968 }); }) as any);
  assert.equal(u, "https://sp.test/purchase/sms"); assert.equal(i.headers.authorization, "Bearer sp_SECRET"); assert.equal(i.headers["Idempotency-Key"], "lamha-ord-1"); assert.equal(i.headers["content-type"], "application/x-www-form-urlencoded");
  const f = new URLSearchParams(i.body); assert.equal(f.get("quantity"), "1"); assert.equal(f.get("max_price"), "0.2400"); assert.ok(!i.body.includes("SECRET") && !u.includes("SECRET"));
});
test("purchase result parsed (exact cost string); success:0 / 422 / 4xx are DEFINITE; 409 in-progress and 5xx/network are UNKNOWN", async () => {
  const r = await spPurchaseSms(E, { country: "US", service: "S", max_price: "1" }, "k", (async () => rs(200, { success: 1, order_id: "O1", number: 1555, cost: "0.2400" })) as any); assert.deepEqual(r, { orderId: "O1", phone: "1555", cost: "0.2400", expiresAt: null });
  await assert.rejects(spFetch(E, "/purchase/sms", {}, (async () => rs(422, { success: 0, type: "OUT_OF_STOCK" })) as any), (x: any) => x.definite && x.type === "OUT_OF_STOCK");
  await assert.rejects(spFetch(E, "/purchase/sms", {}, (async () => rs(200, { success: 0, message: "no", type: "OUT_OF_STOCK" })) as any), (x: any) => x.definite && x.type === "OUT_OF_STOCK");
  await assert.rejects(spFetch(E, "/purchase/sms", {}, (async () => rs(409, { success: 0, type: "IDEMPOTENCY_IN_PROGRESS" })) as any), (x: any) => !x.definite && x.type === "IDEMPOTENCY_IN_PROGRESS");
  await assert.rejects(spFetch(E, "/purchase/sms", {}, (async () => rs(500, {})) as any), (x: any) => !x.definite);
  await assert.rejects(spFetch(E, "/purchase/sms", {}, (async () => { throw new Error("n"); }) as any), (x: any) => !x.definite && x.type === "network");
  await assert.rejects(spPurchaseSms(E, { country: "US", service: "S", max_price: "1" }, "k", (async () => rs(200, { success: 1 })) as any), (x: any) => x.type === "unmapped_response" && !x.definite);
});
test("429 honours Retry-After: reads retry once, purchases never", async () => {
  let n = 0; await spFetch(E, "/sms/check", { read: true }, (async () => (++n === 1 ? rs(429, {}, { "retry-after": "0" }) : rs(200, { status: 1 }))) as any); assert.equal(n, 2);
  let m = 0; await assert.rejects(spFetch(E, "/purchase/sms", {}, (async () => { m++; return rs(429, {}, { "retry-after": "9" }); }) as any), (x: any) => x.definite && x.retryAfter === 9 && x.type === "RATE_LIMITED"); assert.equal(m, 1);
  await assert.rejects(spFetch({}, "/sms/check"), (x: any) => x.status === 503);
});
test("sms/check: 1 wait, 3 complete, 6 refund, anything else is not guessed", async () => {
  const chk = (b: any) => spCheckSms(E, "O1", (async () => rs(200, b)) as any);
  assert.equal((await chk({ status: 1 })).action, "wait"); assert.deepEqual(await chk({ status: 3, sms: "12345", full_sms: "Full code: 12345" }), { action: "complete", code: "12345", fullSms: "Full code: 12345" }); assert.equal((await chk({ status: 6 })).action, "refund");
  await assert.rejects(chk({ status: 2 }), (x: any) => x.type === "unknown_status");
});
test("price, rental price/purchase/messages follow the documented shapes", async () => {
  assert.equal((await spPrice(E, { country: "US", service: "S" }, (async () => rs(200, { pool: 7, price: "0.24" })) as any)).cost, "0.2400");
  assert.equal((await spRentalPrice(E, { id: 5, days: 14 }, (async () => rs(200, { pricing: { "7": 20, "14": 26, "30": 30 } })) as any)).cost, "26.0000");
  await assert.rejects(spRentalPrice(E, { id: 5, days: 9 }, (async () => rs(200, { pricing: { "7": 20 } })) as any), (x: any) => x.type === "invalid_days");
  assert.deepEqual(await spPurchaseRental(E, { id: 5, days: 30 }, "k", (async () => rs(200, { success: 1, rental_code: "R1", phonenumber: "123", expiry: 1707153885 })) as any), { rentalCode: "R1", phone: "123", expiry: 1707153885 });
  assert.deepEqual(await spRentalMessages(E, "R1", (async () => rs(200, { success: 1, messages: [{ ID: 1, message: "code 1", sender: "TG", timestamp: "2024-01-06 17:37:53" }] })) as any), [{ id: "1", message: "code 1", sender: "TG", at: "2024-01-06 17:37:53" }]);
});
