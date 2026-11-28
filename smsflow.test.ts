import { test, beforeEach } from "node:test"; import assert from "node:assert/strict";
import * as F from "./features.ts"; import * as S from "./smsflow.ts"; import * as R from "./routed.ts"; import worker from "./index.ts";
const E: any = { SUPABASE_URL: "https://sb.test", SUPABASE_PUBLISHABLE_KEY: "pub", SUPABASE_SECRET_KEY: "sec", SMSPOOL_API_KEY: "sp_SECRET", SMSPOOL_BASE_URL: "https://sp.test", SMSPOOL_WEBHOOK_SECRET: "whsec_t" };
const U: any = { id: "00000000-0000-0000-0000-000000000001", email: "a@b.c", confirmed: true };
const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
type Call = { url: string; method: string; body: any; headers: any }; let calls: Call[]; let rpcRet: Record<string, any>; let sp: (u: string, b: URLSearchParams, i: any) => Response; let smsRow: any; let inflight: boolean;
beforeEach(() => {
  calls = []; smsRow = { order_id: "ord-1", user_id: U.id, status: "waiting" }; inflight = false;
  rpcRet = { place_wallet_order: "ord-1", claim_order: true, refund_order: "refunded", sell_price: 0.3, sms_advance: { status: "code_received", changed: true } };
  sp = (u) => u.endsWith("/request/price") ? j({ pool: 7, price: "0.2400" }) : u.endsWith("/purchase/sms") ? j({ success: 1, order_id: "SP1", number: 1555000, cost: "0.2400", expiration: 1900000000 }) : j({});
  (globalThis as any).fetch = async (url: string, i: any = {}) => {
    const body = i.body && typeof i.body === "string" ? (url.startsWith("https://sp.test") ? new URLSearchParams(i.body) : JSON.parse(i.body)) : i.body; calls.push({ url, method: i.method || "GET", body, headers: i.headers });
    if (url.startsWith("https://sp.test")) return sp(url, body, i);
    const r = url.match(/rpc\/(\w+)/); if (r) return j(rpcRet[r[1]]);
    if (url.includes("provider_orders") && i.method === "POST") return j([{ id: 5 }]);
    if (url.includes("sms_orders?provider_order_id")) return j(smsRow ? [smsRow] : []);
    if (url.includes("provider_orders?provider=eq.smspool&status=eq.sending")) return j(inflight ? [{ id: 1 }] : []);
    if (url.includes("status=eq.processing") && i.method === "PATCH") return j([{ id: "ord-1" }]);
    if (url.includes("webhook_events") && i.method === "POST") return j(null, 201);
    if (url.includes("user_roles")) return j([]);
    return j([]);
  };
});
const n = (name: string) => calls.filter(c => c.url.includes("rpc/" + name)).length; const spCalls = (p: string) => calls.filter(c => c.url === "https://sp.test" + p);
const order = (o: any = {}) => ({ country: "US", service: "Telegram", expected_price_usd: 0.3, idempotency_key: "idem-12345678", ...o });

test("sms: price live, one debit, one provider purchase with Idempotency-Key = our order id, max_price = quote", async () => {
  const r = await S.placeSmsOrder(E, U, order()); assert.equal(r.status, 200);
  assert.equal(n("place_wallet_order"), 1); assert.equal(n("claim_order"), 1); assert.equal(spCalls("/purchase/sms").length, 1);
  const p = spCalls("/purchase/sms")[0]; assert.equal(p.headers["Idempotency-Key"], "lamha-ord-1"); assert.equal(p.body.get("max_price"), "0.2400"); assert.equal(p.body.get("quantity"), "1");
  const debit = calls.find(c => c.url.includes("rpc/place_wallet_order"))!.body; assert.equal(debit.p_service, "sms"); assert.equal(debit.p_unit_cost, "0.2400");
  const row = calls.find(c => c.url.endsWith("/sms_orders") && c.method === "POST")!.body; assert.equal(row.provider_order_id, "SP1"); assert.equal(row.phone, "1555000");
});
test("sms: customer response never exposes provider or cost", async () => { const t = JSON.stringify(await (await S.placeSmsOrder(E, U, order())).json()); assert.ok(!/smspool|0\.24|SP1|sp_SECRET/i.test(t)); const q = await (await S.smsQuote(E, U, order())).json() as any; assert.deepEqual(Object.keys(q).sort(), ["available", "price_usd"]); });
test("sms: price above what the customer saw -> 409 price_changed, nothing debited or bought", async () => {
  const r = await S.placeSmsOrder(E, U, order({ expected_price_usd: 0.2 })); assert.equal(r.status, 409); assert.equal(n("place_wallet_order"), 0); assert.equal(spCalls("/purchase/sms").length, 0);
});
test("sms: duplicate request (claim lost) never buys twice; bad input rejected before any call", async () => {
  rpcRet.claim_order = false; await S.placeSmsOrder(E, U, order()); assert.equal(spCalls("/purchase/sms").length, 0);
  for (const b of [order({ idempotency_key: "x" }), order({ country: "<US>" }), order({ expected_price_usd: undefined }), order({ service: "" })]) await assert.rejects(S.placeSmsOrder(E, U, b), (e: any) => e.status === 400);
  await assert.rejects(S.placeSmsOrder(E, { ...U, confirmed: false }, order()), (e: any) => e.status === 403);
});
test("sms: OUT_OF_STOCK (422) is definite -> refunded once, customer gets out_of_stock", async () => {
  sp = (u) => u.endsWith("/request/price") ? j({ price: "0.2400" }) : j({ success: 0, type: "OUT_OF_STOCK" }, 422);
  await assert.rejects(S.placeSmsOrder(E, U, order()), (e: any) => e.status === 409 && e.message === "out_of_stock"); assert.equal(n("refund_order"), 1);
});
test("sms: UNKNOWN outcome (5xx / timeout / in-progress) => no refund, no retry, needs_review", async () => {
  for (const mk of [() => j({}, 500), () => j({ success: 0, type: "IDEMPOTENCY_IN_PROGRESS" }, 409), () => { throw new Error("t"); }]) {
    calls = []; sp = (u) => (u.endsWith("/request/price") ? j({ price: "0.2400" }) : mk()); const r = await S.placeSmsOrder(E, U, order());
    assert.equal(r.status, 202); assert.equal(n("refund_order"), 0); assert.equal(spCalls("/purchase/sms").length, 1); assert.ok(calls.some(c => c.url.includes("provider_orders") && c.method === "PATCH" && c.body?.status === "needs_review"));
  }
});
test("rental: quote/price check, purchase with Idempotency-Key, rental row saved", async () => {
  sp = (u) => u.endsWith("/rental/retrieve_pricing") ? j({ pricing: { "7": 20, "30": 30 } }) : j({ success: 1, rental_code: "RC1", phonenumber: "1555", expiry: 1900000000 });
  const q: any = await (await S.rentalQuote(E, U, { id: 5, days: 30 })).json(); assert.equal(q.available, true);
  const r = await S.placeRentalOrder(E, U, { id: 5, days: 30, expected_price_usd: 0.3, idempotency_key: "idem-12345678" }); assert.equal(r.status, 200);
  assert.equal(calls.find(c => c.url.includes("rpc/place_wallet_order"))!.body.p_service, "rentals"); assert.equal(spCalls("/purchase/rental")[0].headers["Idempotency-Key"], "lamha-ord-1");
  assert.equal(calls.find(c => c.url.endsWith("/sms_rentals") && c.method === "POST")!.body.rental_code, "RC1");
  await assert.rejects(S.rentalQuote(E, U, { id: 5, days: 9 }), (e: any) => e.status === 400 && e.message === "invalid_days"); await assert.rejects(S.rentalQuote(E, U, { id: 0, days: 30 }), (e: any) => e.status === 400);
});
function syncMock(kind: string, ref: string) {
  const orig = (globalThis as any).fetch; (globalThis as any).fetch = async (u: string, i: any = {}) => {
    if (u.includes("orders?id=eq.o1&select=id,user_id")) return j([{ id: "o1", user_id: U.id, status: "processing", provider_order_ref: ref }]);
    if (u.includes("provider_orders?order_id=eq.o1&select=provider")) return j([{ provider: "smspool" }]);
    if (u.includes("provider_orders?order_id=eq.o1&provider=eq.smspool&select=raw")) return j([{ raw: { kind } }]);
    return orig(u, i);
  };
}
test("sync: code received (status 3) -> order completed, code stored for the customer, never asks another provider", async () => {
  F.registerSyncer("smspool", S.syncSmsPoolOrder); syncMock("sms", "SP1"); sp = (u) => j({ status: 3, sms: "12345", full_sms: "Full code: 12345" });
  assert.equal(await F.syncOrder(E, "o1"), "completed"); assert.equal(calls.filter(c => c.url.includes("rsc.test") || c.url.includes("be.test")).length, 0);
  assert.equal(calls.find(c => c.url.includes("provider_orders") && c.method === "PATCH" && c.body?.delivered_codes)!.body.delivered_codes, JSON.stringify({ code: "12345", full_sms: "Full code: 12345" }));
});
test("sync: pending waits; refunded (status 6) -> customer refunded once; unknown status stays put", async () => {
  F.registerSyncer("smspool", S.syncSmsPoolOrder); syncMock("sms", "SP1");
  sp = () => j({ status: 1 }); assert.equal(await F.syncOrder(E, "o1"), "wait"); assert.equal(n("refund_order"), 0);
  sp = () => j({ status: 6 }); assert.equal(await F.syncOrder(E, "o1"), "refunded"); assert.equal(n("refund_order"), 1);
  sp = () => j({ status: 2 }); await assert.rejects(F.syncOrder(E, "o1"), (e: any) => e.type === "unknown_status");
});
test("sync rental: completes only when SMSPool says available", async () => {
  F.registerSyncer("smspool", S.syncSmsPoolOrder); syncMock("rental", "RC1");
  sp = () => j({ success: 1, status: { available: 0 } }); assert.equal(await F.syncOrder(E, "o1"), "wait");
  sp = () => j({ success: 1, status: { available: 1, phonenumber: "1555" } }); assert.equal(await F.syncOrder(E, "o1"), "completed");
});
// ---- webhook through the real worker ----
async function sig(body: string, t: number) { const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("whsec_t"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return `t=${t},v1=${[...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${body}`)))].map(x => x.toString(16).padStart(2, "0")).join("")}`; }
const hook = async (ev: string, b: any, id = "evt-1") => { const body = JSON.stringify(b); return worker.fetch(new Request("https://l/api/webhooks/smspool", { method: "POST", body, headers: { "X-SMSPool-Event": ev, "X-SMSPool-Event-Id": id, "X-SMSPool-Signature": await sig(body, Math.floor(Date.now() / 1000)) } }), E); };
test("webhook order.code: code stored, order completed once", async () => {
  const r = await hook("order.code", { order_code: "SP1", code: "999", full_code: "Your code 999" }); assert.equal(r.status, 200);
  assert.equal(calls.find(c => c.url.includes("rpc/sms_advance"))!.body.p_status, "code_received"); assert.ok(calls.some(c => c.url.includes("provider_orders") && c.body?.delivered_codes)); assert.ok(calls.some(c => c.url.includes("webhook_events") && c.method === "PATCH" && c.body?.processed_at));
});
test("webhook order.status refunded/expired/cancelled (no code) -> wallet refund; a completed order is never refunded", async () => {
  rpcRet.sms_advance = { status: "refunded", changed: true }; await hook("order.status", { order_code: "SP1", status: "refunded" }); assert.equal(n("refund_order"), 1);
  calls = []; rpcRet.sms_advance = { status: "code_received", changed: false }; await hook("order.status", { order_code: "SP1", status: "expired" }, "evt-2"); assert.equal(n("refund_order"), 0);
});
test("webhook: unknown order is acknowledged (account may be used outside LAMHA) unless a LAMHA purchase is in flight -> 503 retry", async () => {
  smsRow = null; const a = await hook("order.code", { order_code: "ELSEWHERE", code: "1" }); assert.equal(a.status, 200); assert.equal(((await a.json()) as any).ignored, "unknown_order");
  inflight = true; const b = await hook("order.code", { order_code: "RACE", code: "1" }, "evt-3"); assert.equal(b.status, 503);
});
test("webhook rental.sms stored with no money movement; auto_extend / balance.low only recorded; replay endpoint is admin-gated", async () => {
  const orig = (globalThis as any).fetch; (globalThis as any).fetch = async (u: string, i: any = {}) => u.includes("sms_rentals?rental_code") ? j([{ user_id: U.id }]) : orig(u, i);
  const r: any = await (await hook("rental.sms", { rental_code: "RC1", phonenumber: "1", full_sms: "hello" }, "evt-4")).json(); assert.equal(r.stored, true); assert.equal(n("refund_order") + n("place_wallet_order") + n("sms_advance"), 0);
  const a: any = await (await hook("rental.auto_extend", { rental_code: "RC1", phonenumber: "1", success: true }, "evt-5")).json(); assert.equal(a.recorded, true);
  await assert.rejects(R.adminRouted(E, U, new Request("https://l/api/admin/webhooks/replay", { method: "POST", body: JSON.stringify({ id: 1 }) }), "admin/webhooks/replay"), (e: any) => e.status === 403);
});

// ---- catalogs / lists (customer-facing, no cost) ----
test("catalogs: countries/services/rental types come from SMSPool, are cached, and never include prices", async () => {
  S.clearSmsCache();
  sp = (u) => u.endsWith("/country/retrieve_all") ? j([{ ID: 1, name: "United States", short_name: "US", region: "North America" }]) : u.endsWith("/service/retrieve_all") ? j([{ ID: 2, name: "Zed", favourite: 0 }, { ID: 1, name: "Telegram", favourite: 1 }]) : j({ success: 1, data: [{ ID: 6, name: "United States", region: "NA", pricing: { "30": 20, "7": 9 } }] });
  const c: any = await (await S.smsCatalog(E, U)).json(); assert.deepEqual(c.countries, [{ code: "US", name: "United States", region: "North America" }]); assert.deepEqual(c.services.map((x: any) => x.name), ["Telegram", "Zed"]);
  const r: any = await (await S.rentalCatalog(E, U)).json(); assert.deepEqual(r.items, [{ id: 6, name: "United States", region: "NA", days: [7, 30] }]); assert.ok(!JSON.stringify(r).includes("20"));
  const before = calls.length; await S.smsCatalog(E, U); assert.equal(calls.length, before); // second call served from cache
  assert.equal(calls.find(c => c.url.endsWith("/country/retrieve_all"))!.method, "GET"); await assert.rejects(S.smsCatalog(E, { ...U, confirmed: false }), (e: any) => e.status === 403);
});
test("my numbers: waiting orders are checked at SMSPool first; provider ids never returned", async () => {
  let n = 0; const orig = (globalThis as any).fetch;
  (globalThis as any).fetch = async (u: string, i: any = {}) => {
    if (u.includes("sms_orders?user_id")) return j(++n === 1 ? [{ order_id: "o1", provider_order_id: "SP1", phone: "1555", status: "waiting", code: null }] : [{ order_id: "o1", provider_order_id: "SP1", phone: "1555", status: "code_received", code: "777" }]);
    if (u.includes("provider_orders?order_id=eq.o1&provider=eq.smspool&select=raw")) return j([{ raw: { kind: "sms" } }]);
    return orig(u, i);
  };
  sp = () => j({ status: 3, sms: "777", full_sms: "code 777" }); const rows: any[] = await (await S.smsList(E, U)).json();
  assert.equal(rows[0].status, "code_received"); assert.equal(rows[0].code, "777"); assert.ok(!("provider_order_id" in rows[0])); assert.equal(spCalls("/sms/check").length, 1);
});
test("routed products: customer sees id/name/inputs only; disabled products and providers are hidden; free-form fields not listed", async () => {
  const map: any = { a1: { name: "TG Stars", service: "telegram", mode: "auto", offers: [{ provider: "bulkepin", kind: "telegram-stars", input: {} }] }, a2: { name: "Off", service: "telegram", mode: "disabled", offers: [{ provider: "bulkepin", kind: "telegram-stars", input: {} }] }, a3: { name: "Needs fields", service: "top_ups", mode: "auto", offers: [{ provider: "bulkepin", kind: "topups", input: {} }] }, a4: { name: "Gift", service: "gift_cards", mode: "auto", offers: [{ provider: "resellcodes", service: "gift_cards", input: { category_id: "c", card_id: "k" } }] }, a5: { name: "Only BE", service: "telegram", mode: "auto", offers: [{ provider: "bulkepin", kind: "telegram-premium", input: { months: 3 } }] } };
  const orig = (globalThis as any).fetch; (globalThis as any).fetch = async (u: string, i: any = {}) => u.includes("app_settings?key=eq.product_map") ? j([{ value: map }]) : u.includes("app_settings?key=eq.routing_config") ? j([{ value: { disabledProviders: ["bulkepin"] } }]) : orig(u, i);
  let out: any = await (await R.routedProducts(E, U)).json(); assert.deepEqual(out.items.map((x: any) => x.id), ["a4"]); assert.ok(!/bulkepin|resellcodes|kind|cost/i.test(JSON.stringify(out)));
  (globalThis as any).fetch = async (u: string, i: any = {}) => u.includes("app_settings?key=eq.product_map") ? j([{ value: map }]) : u.includes("app_settings?key=eq.routing_config") ? j([{ value: {} }]) : orig(u, i);
  out = await (await R.routedProducts(E, U)).json(); assert.deepEqual(out.items.map((x: any) => [x.id, x.ask]), [["a1", ["telegram_username", "quantity"]], ["a4", []], ["a5", ["telegram_username"]]]);
});
