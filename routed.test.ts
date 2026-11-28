import { test, beforeEach } from "node:test"; import assert from "node:assert/strict";
import { clearRscCache } from "./rsc.ts"; import * as F from "./features.ts"; import * as R from "./routed.ts"; import worker from "./index.ts";
const MAP = { "*": { kind_key: "kind", offers_list: "data", offer_id: "id", offer_price: "price", quote_price: "price", order_id: "id", order_status: "status", order_codes: "codes" } };
const E: any = { SUPABASE_URL: "https://sb.test", SUPABASE_PUBLISHABLE_KEY: "pub", SUPABASE_SECRET_KEY: "sec", EZONE_PAY_WEBHOOK_SECRET: "ez", RESELLCODES_API_KEY: "k", RESELLCODES_BASE_URL: "https://rsc.test/api/v1",
  RESELLCODES_FIELD_MAP: JSON.stringify({ gift_cards: { list: "data", id: "id", price: "price", order_number: "number" } }),
  BULKEPIN_API_KEY: "be_SECRET", BULKEPIN_BASE_URL: "https://be.test/api/public/v1", BULKEPIN_FIELD_MAP: JSON.stringify(MAP), SMSPOOL_WEBHOOK_SECRET: "whsec_t" };
const U: any = { id: "00000000-0000-0000-0000-000000000001", email: "a@b.c", confirmed: true };
const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
type Call = { url: string; method: string; body: any }; let calls: Call[]; let rpcRet: Record<string, any>; let be: (u: string, i: any, b: any) => Response; let rsc: (u: string) => Response; let db: Record<string, any>; let dupEvent: boolean; let eventDone: boolean;
const PRODUCT = { name: "Telegram Stars 100", service: "telegram", mode: "auto", offers: [{ provider: "bulkepin", kind: "telegram-stars", input: { quantity: 100 } }, { provider: "resellcodes", service: "gift_cards", input: { category_id: "cat", card_id: "c1" } }] };
const PM = { "tg-100": PRODUCT };
beforeEach(() => {
  clearRscCache(); calls = []; dupEvent = false; eventDone = false;
  db = { product_map: PM, routing_config: {} };
  rpcRet = { place_wallet_order: "ord-1", claim_order: true, refund_order: "refunded", sell_price: 11.0 };
  be = (u) => u.endsWith("/quote") ? j({ price: "9.0000" }) : u.endsWith("/orders") ? j({ id: "BE-1", status: "processing" }) : j({});
  rsc = (u) => u.includes("/cards") ? j({ data: [{ id: "c1", price: "10.0000", name: "Card" }] }) : j({ number: 77, status: "created" });
  (globalThis as any).fetch = async (url: string, i: any = {}) => {
    const body = i.body && typeof i.body === "string" ? JSON.parse(i.body) : i.body; calls.push({ url, method: i.method || "GET", body });
    if (url.startsWith("https://be.test")) return be(url, i, body); if (url.startsWith("https://rsc.test")) return rsc(url);
    const r = url.match(/rpc\/(\w+)/); if (r) return j(rpcRet[r[1]]);
    const s = url.match(/app_settings\?key=eq\.(\w+)/); if (s) return j(db[s[1]] === undefined ? [] : [{ value: db[s[1]] }]);
    if (url.includes("app_settings") && i.method === "POST") { for (const row of [].concat(body)) db[(row as any).key] = (row as any).value; return j(null, 201); }
    if (url.includes("provider_orders") && i.method === "POST") return j([{ id: 5 }]);
    if (url.includes("webhook_events") && i.method === "POST") return dupEvent ? new Response("dup", { status: 409 }) : j(null, 201);
    if (url.includes("webhook_events") && !i.method) return j([{ processed_at: eventDone ? "2026-01-01" : null }]);
    if (url.includes("user_roles")) return j([]);
    return j([]);
  };
});
const n = (name: string) => calls.filter(c => c.url.includes("rpc/" + name)).length;
const beOrders = () => calls.filter(c => c.url === "https://be.test/api/public/v1/orders" && c.method === "POST");
const order = (o: any = {}) => ({ product_id: "tg-100", input: { telegram_username: "abcde" }, expected_price_usd: 11, idempotency_key: "idem-12345678", ...o });

test("routed: cheapest provider wins; Bulk Epin order placed once with idempotency key derived from OUR order id", async () => {
  const r = await R.placeRoutedOrder(E, U, order()); assert.equal(r.status, 200);
  assert.equal(n("place_wallet_order"), 1); assert.equal(n("claim_order"), 1); assert.equal(beOrders().length, 1);
  assert.equal(beOrders()[0].body.idempotency_key, "lamha-ord-1"); assert.equal(beOrders()[0].body.kind, "telegram-stars");
  assert.deepEqual(beOrders()[0].body.quantity, 100); assert.equal(calls.filter(c => c.url.endsWith("/gift-cards/order")).length, 0); // resellcodes (10.00) not used: bulkepin cost 9.00
  const debit = calls.find(c => c.url.includes("rpc/place_wallet_order"))!.body; assert.equal(debit.p_service, "telegram"); assert.equal(debit.p_unit_cost, "9.0000"); assert.equal(debit.p_product, "routed:tg-100");
});
test("customer-supplied input can never override the mapped offer (quantity fixed by mapping wins)", async () => {
  await R.placeRoutedOrder(E, U, order({ input: { telegram_username: "abcde", quantity: 9999 } })); assert.equal(beOrders()[0].body.quantity, 100);
});
test("quote + response never leak provider, cost or route", async () => {
  const q: any = await (await R.routedQuote(E, U, { product_id: "tg-100", input: { telegram_username: "abcde" } })).json(); assert.deepEqual(Object.keys(q).sort(), ["available", "price_usd"]);
  const o: any = await (await R.placeRoutedOrder(E, U, order())).json(); assert.ok(!JSON.stringify(o).match(/bulkepin|resellcodes|9\.0000|route/i));
});
test("price moved above what the customer saw -> 409 price_changed, nothing debited", async () => {
  const r = await R.placeRoutedOrder(E, U, order({ expected_price_usd: 10 })); assert.equal(r.status, 409); assert.equal(((await r.json()) as any).error, "price_changed"); assert.equal(n("place_wallet_order"), 0); assert.equal(beOrders().length, 0);
});
test("missing expected price / bad idempotency key / unknown product rejected before any provider call", async () => {
  await assert.rejects(R.placeRoutedOrder(E, U, order({ expected_price_usd: undefined })), (e: any) => e.status === 400);
  await assert.rejects(R.placeRoutedOrder(E, U, order({ idempotency_key: "x" })), (e: any) => e.status === 400);
  await assert.rejects(R.placeRoutedOrder(E, U, order({ product_id: "nope-1" })), (e: any) => e.status === 404);
  await assert.rejects(R.placeRoutedOrder(E, { ...U, confirmed: false }, order()), (e: any) => e.status === 403); assert.equal(beOrders().length, 0);
});
test("duplicate request (claim lost) never calls the provider twice", async () => { rpcRet.claim_order = false; await R.placeRoutedOrder(E, U, order()); assert.equal(beOrders().length, 0); });
test("provider 4xx on the first choice -> refunded once, then ONE fail-over to the next provider with a derived key", async () => {
  be = (u) => u.endsWith("/quote") ? j({ price: "9.0000" }) : j({ error: "invalid" }, 422);
  const r = await R.placeRoutedOrder(E, U, order({ expected_price_usd: 11 })); assert.equal(r.status, 200);
  assert.equal(beOrders().length, 1); assert.equal(n("refund_order"), 1); assert.equal(calls.filter(c => c.url.endsWith("/gift-cards/order")).length, 1);
  const keys = calls.filter(c => c.url.includes("rpc/place_wallet_order")).map(c => c.body.p_key); assert.deepEqual(keys, ["idem-12345678", "idem-12345678-f1"]);
});
test("UNKNOWN outcome (5xx) => no refund, no retry, NO other provider, admin review", async () => {
  be = (u) => u.endsWith("/quote") ? j({ price: "9.0000" }) : j({}, 500);
  const r = await R.placeRoutedOrder(E, U, order()); assert.equal(r.status, 202);
  assert.equal(n("refund_order"), 0); assert.equal(beOrders().length, 1); assert.equal(calls.filter(c => c.url.endsWith("/gift-cards/order")).length, 0);
  assert.ok(calls.some(c => c.url.includes("provider_orders") && c.method === "PATCH" && c.body?.status === "needs_review"));
});
test("network failure on create is also unknown: nothing refunded or re-ordered", async () => {
  be = (u) => { if (u.endsWith("/quote")) return j({ price: "9.0000" }); throw new Error("timeout"); };
  const r = await R.placeRoutedOrder(E, U, order()); assert.equal(r.status, 202); assert.equal(n("refund_order"), 0); assert.equal(calls.filter(c => c.url.endsWith("/gift-cards/order")).length, 0);
});
test("fail-over target pricier than what the customer agreed is NOT used", async () => {
  be = (u) => u.endsWith("/quote") ? j({ price: "9.0000" }) : j({ error: "invalid" }, 422); rpcRet.sell_price = 11.0;
  let k = 0; const orig = (globalThis as any).fetch; (globalThis as any).fetch = async (u: string, i: any = {}) => { if (u.includes("rpc/sell_price")) { calls.push({ url: u, method: "POST", body: null }); return j(++k === 1 ? 11 : 15); } return orig(u, i); };
  await assert.rejects(R.placeRoutedOrder(E, U, order()), (e: any) => e.message === "provider_rejected"); assert.equal(calls.filter(c => c.url.endsWith("/gift-cards/order")).length, 0); assert.equal(n("refund_order"), 1);
});
test("admin-pinned provider is respected; disabled provider and disabled product are never used", async () => {
  db.product_map = { "tg-100": { ...PRODUCT, mode: "pinned", provider: "resellcodes" } }; await R.placeRoutedOrder(E, U, order({ expected_price_usd: 99 })); assert.equal(beOrders().length, 0); assert.equal(calls.filter(c => c.url.endsWith("/gift-cards/order")).length, 1);
  calls = []; db.product_map = PM; db.routing_config = { disabledProviders: ["bulkepin"] }; await R.placeRoutedOrder(E, U, order({ idempotency_key: "idem-22222222", expected_price_usd: 99 })); assert.equal(beOrders().length, 0);
  calls = []; db.routing_config = {}; db.product_map = { "tg-100": { ...PRODUCT, mode: "disabled" } }; await assert.rejects(R.placeRoutedOrder(E, U, order({ idempotency_key: "idem-33333333" })), (e: any) => e.message === "product_unavailable"); assert.equal(n("place_wallet_order"), 0);
});
test("sync: Bulk Epin orders are polled at Bulk Epin only (never ReSellCodes); completed -> codes stored, order completed", async () => {
  F.registerSyncer("bulkepin", R.syncBulkEpinOrder);
  const orig = (globalThis as any).fetch; (globalThis as any).fetch = async (u: string, i: any = {}) => {
    if (u.includes("orders?id=eq.o1&select=id,user_id")) return j([{ id: "o1", user_id: U.id, status: "processing", provider_order_ref: "BE-1" }]);
    if (u.includes("provider_orders?order_id=eq.o1&select=provider")) return j([{ provider: "bulkepin" }]);
    if (u.includes("provider_orders?order_id=eq.o1&provider=eq.bulkepin&select=raw")) return j([{ raw: { kind: "giftcards" } }]);
    if (u.includes("status=eq.processing") && i.method === "PATCH") return j([{ id: "o1" }]);
    if (u === "https://be.test/api/public/v1/orders/BE-1") return j({ status: "completed", codes: ["AAA-111"] });
    return orig(u, i);
  };
  assert.equal(await F.syncOrder(E, "o1"), "completed"); assert.equal(calls.filter(c => c.url.startsWith("https://rsc.test")).length, 0);
  const st = calls.find(c => c.url.includes("provider_orders") && c.method === "PATCH" && c.body?.status === "completed"); assert.equal(st?.body.delivered_codes, JSON.stringify(["AAA-111"]));
});
test("sync: failed at Bulk Epin -> LAMHA wallet refunded once (idempotent RPC)", async () => {
  F.registerSyncer("bulkepin", R.syncBulkEpinOrder);
  const orig = (globalThis as any).fetch; (globalThis as any).fetch = async (u: string, i: any = {}) => {
    if (u.includes("orders?id=eq.o2&select=id,user_id")) return j([{ id: "o2", user_id: U.id, status: "processing", provider_order_ref: "BE-2" }]);
    if (u.includes("provider_orders?order_id=eq.o2&select=provider")) return j([{ provider: "bulkepin" }]);
    if (u.includes("&select=raw")) return j([{ raw: { kind: "giftcards" } }]);
    if (u === "https://be.test/api/public/v1/orders/BE-2") return j({ status: "failed" });
    return orig(u, i);
  };
  assert.equal(await F.syncOrder(E, "o2"), "refunded"); assert.equal(n("refund_order"), 1);
});

// ---- SMSPool webhook through the real worker entry ----
async function sig(body: string, t: number, secret = "whsec_t") {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `t=${t},v1=${[...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${body}`)))].map(x => x.toString(16).padStart(2, "0")).join("")}`;
}
const hook = async (body: string, h: Record<string, string>) => worker.fetch(new Request("https://l/api/webhooks/smspool", { method: "POST", body, headers: h }), E);
const now = () => Math.floor(Date.now() / 1000); const stored = () => calls.filter(c => c.url.includes("webhook_events") && c.method === "POST").length;
test("webhook: valid signed event is stored once and acknowledged (unknown order = not ours, ignored)", async () => {
  const b = JSON.stringify({ order_code: "O1", code: "123" }); const r = await hook(b, { "X-SMSPool-Event": "order.code", "X-SMSPool-Event-Id": "evt-1", "X-SMSPool-Signature": await sig(b, now()) });
  assert.equal(r.status, 200); assert.equal(((await r.json()) as any).ignored, "unknown_order"); assert.equal(stored(), 1);
});
test("webhook: bad signature / stale timestamp / wrong secret => 401 and NOTHING stored", async () => {
  const b = JSON.stringify({ a: 1 }); const h = (s: string) => ({ "X-SMSPool-Event": "order.code", "X-SMSPool-Event-Id": "evt-2", "X-SMSPool-Signature": s });
  assert.equal((await hook(b, h("t=1,v1=00"))).status, 401); assert.equal((await hook(b, h(await sig(b, now() - 600)))).status, 401); assert.equal((await hook(b, h(await sig(b, now(), "whsec_wrong")))).status, 401); assert.equal((await hook(b, {})).status, 401); assert.equal(stored(), 0);
});
test("webhook: replayed event id already processed => duplicate, not processed again", async () => {
  dupEvent = true; eventDone = true; const b = JSON.stringify({ order_code: "O1" }); const r = await hook(b, { "X-SMSPool-Event": "order.code", "X-SMSPool-Event-Id": "evt-1", "X-SMSPool-Signature": await sig(b, now()) });
  assert.equal(r.status, 200); assert.equal(((await r.json()) as any).duplicate, true);
});
test("webhook.test is acknowledged and marked processed without touching orders or wallet", async () => {
  const b = JSON.stringify({}); const r = await hook(b, { "X-SMSPool-Event": "webhook.test", "X-SMSPool-Event-Id": "evt-t", "X-SMSPool-Signature": await sig(b, now()) });
  assert.equal(((await r.json()) as any).test, true); assert.equal(n("place_wallet_order") + n("wallet_apply") + n("refund_order"), 0);
  assert.ok(calls.some(c => c.url.includes("webhook_events") && c.method === "PATCH" && c.body?.processed_at));
});
test("webhook without configured secret => 503 (never accepts unsigned traffic)", async () => {
  const r = await worker.fetch(new Request("https://l/api/webhooks/smspool", { method: "POST", body: "{}" }), { ...E, SMSPOOL_WEBHOOK_SECRET: undefined }); assert.equal(r.status, 503);
});

// ---- admin ----
const adm = (path: string, method = "GET", body?: any) => R.adminRouted(E, U, new Request("https://l/api/" + path, { method, body: body ? JSON.stringify(body) : undefined }), path.split("?")[0]);
test("admin endpoints need the right role (no role => 403); mapping/raw/health are not reachable by customers", async () => {
  for (const [p, m] of [["admin/providers", "GET"], ["admin/providers/check", "POST"], ["admin/bulkepin/raw?path=/ping", "GET"], ["admin/routing", "GET"], ["admin/routing/product", "PUT"], ["admin/webhooks/logs", "GET"]] as const)
    await assert.rejects(adm(p, m, m === "GET" ? undefined : {}), (e: any) => e.status === 403, p);
});
const asAdmin = () => { const orig = (globalThis as any).fetch; (globalThis as any).fetch = async (u: string, i: any = {}) => u.includes("user_roles") ? j([{ role: "super_admin", permissions: [] }]) : orig(u, i); };
test("admin: provider status never contains a key; check stores health; raw probe is whitelisted", async () => {
  asAdmin(); const st = JSON.stringify(await (await adm("admin/providers"))!.json()); assert.ok(!st.includes("be_SECRET") && !st.includes("whsec_") && !st.includes("sec")); assert.match(st, /"configured":true/);
  be = (u) => u.endsWith("/ping") ? j({ ok: true }) : j({ balance: "5.00" }); const ck: any = await (await adm("admin/providers/check", "POST", { provider: "bulkepin" }))!.json(); assert.equal(ck.health, "up"); assert.equal(db.routing_config.health.bulkepin, "up");
  await assert.rejects(adm("admin/bulkepin/raw?path=/quote"), (e: any) => e.status === 400); const raw: any = await (await adm("admin/bulkepin/raw?path=/products&kind=giftcards"))!.json(); assert.ok(raw.data !== undefined); assert.ok(!JSON.stringify(raw).includes("be_SECRET"));
});
test("admin: a failed check marks the provider down (so routing skips it)", async () => { asAdmin(); be = () => j({}, 500); const ck: any = await (await adm("admin/providers/check", "POST", { provider: "bulkepin" }))!.json(); assert.equal(ck.health, "down"); assert.equal(db.routing_config.health.bulkepin, "down"); });
test("admin: product mapping validated (bad kind/offer/pinned target rejected) and saved", async () => {
  asAdmin(); const ok = { id: "pubg-60", name: "PUBG 60 UC", service: "top_ups", mode: "auto", offers: [{ provider: "bulkepin", kind: "topups", input: { category_id: "c", offer_id: "o" } }] };
  assert.equal((await adm("admin/routing/product", "PUT", ok))!.status, 200); assert.equal(db.product_map["pubg-60"].offers[0].kind, "topups");
  for (const bad of [{ ...ok, offers: [{ provider: "bulkepin", kind: "evil", input: {} }] }, { ...ok, offers: [{ provider: "x", input: {} }] }, { ...ok, service: "nope" }, { ...ok, mode: "pinned", provider: "resellcodes" }, { ...ok, id: "BAD ID" }, { ...ok, offers: [] }])
    await assert.rejects(adm("admin/routing/product", "PUT", bad), (e: any) => e.status === 400);
});
test("old ReSellCodes ordering is untouched (still routes through POST /api/orders logic)", async () => {
  const r = await F.placeProviderOrder(E, U, { service: "gift_cards", category_id: "cat", card_id: "c1", quantity: 1, idempotency_key: "idem-99999999" }); assert.equal(r.status, 200); assert.equal(calls.filter(c => c.url.endsWith("/gift-cards/order")).length, 1); assert.equal(beOrders().length, 0);
});
