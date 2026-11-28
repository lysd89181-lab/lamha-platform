// Multi-provider orders: product mapping (one customer-facing product -> N provider offers), Smart Routing, Bulk Epin order lifecycle,
// SMSPool webhook intake, provider health/admin endpoints. All sensitive logic server-side; customers never see provider, cost or routing.
// Mapping + routing config live in app_settings (keys product_map / routing_config) until migration 006 is reviewed against 004/005.
import type { Env, User } from "./core.ts";
import { HttpError, json, sb, rpc, audit, requireAdmin } from "./core.ts";
import { ProviderError, parseCost } from "./providers.ts";
import { rank, mayFailover, type Candidate, type RouteConfig } from "./routing.ts";
import { KINDS, KIND_SERVICE, RAW_PATHS, beFetch, beQuote, beCreateOrder, beGetOrder, classifyBulk, type Kind } from "./bulkepin.ts";
import { SmsPoolProvider, verifySmsPoolSignature, parseSmsEvent, spBalance } from "./smspool.ts";
import { processSmsEvent } from "./smsflow.ts";
import { RscError, rscFetch, orderRequest, fieldMap, pickOffer } from "./rsc.ts";
import { placeProviderOrder } from "./features.ts";

type F = typeof fetch;
const needEmail = (u: User) => { if (!u.confirmed) throw new HttpError(403, "email_not_confirmed"); };
const idemKey = (v: unknown) => { const k = String(v ?? ""); if (!/^[\w-]{8,70}$/.test(k)) throw new HttpError(400, "idempotency_key_required"); return k; };
const notify = (e: Env, user_id: string, title: string, body?: string) => sb(e, "notifications", { method: "POST", body: JSON.stringify({ user_id, title, body }) });
const PID = /^[a-z0-9_-]{3,60}$/;
const dbErr = (x: unknown): never => { const m = String((x as Error).message || ""); for (const c of ["insufficient_funds", "service_disabled", "verification_required", "out_of_limits", "bad_input"]) if (m.includes(c)) throw new HttpError(c === "insufficient_funds" ? 402 : c === "bad_input" ? 400 : 403, c); throw x; };

// ---------- mapping + routing config (app_settings jsonb) ----------
export type OfferRef = { provider: "bulkepin"; kind: Kind; input: Record<string, unknown> } | { provider: "resellcodes"; service: "gift_cards" | "game_keys" | "top_ups"; input: Record<string, unknown> };
export type ProductMap = { name: string; service: string; mode?: "auto" | "pinned" | "manual" | "disabled"; provider?: string; offers: OfferRef[]; enabled?: boolean; fields?: { key: string; label: string; required: boolean }[]; catalog?: boolean };
export type Routing = { products: Record<string, ProductMap>; cfg: RouteConfig & { meta?: Record<string, { checked_at: string; error?: string }> } };
async function setting(e: Env, key: string, def: any) { const [r] = await sb<any[]>(e, `app_settings?key=eq.${key}&select=value`).catch(() => []); return r?.value ?? def; }
const saveSetting = (e: Env, key: string, value: unknown) => sb(e, "app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates", body: JSON.stringify({ key, value }) });
export async function loadRouting(e: Env): Promise<Routing> { return { products: await setting(e, "product_map", {}), cfg: await setting(e, "routing_config", {}) }; }

// customer-supplied input: only these keys, and fixed ids from the mapping always win (a customer can never change which offer is bought)
const USER_KEYS = ["fields", "telegram_username", "quantity", "months", "steamLogin", "invite_url", "amount", "currency", "region"];
const userInput = (b: any) => Object.fromEntries(USER_KEYS.filter(k => b?.[k] !== undefined).map(k => [k, b[k]]));
const providerOf = (o: OfferRef) => o.provider;

// ---------- live candidates (fresh quote/offer per request; stored prices are never trusted) ----------
async function candidates(e: Env, p: ProductMap, pid: string, input: any, f: F): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const o of p.offers) {
    try {
      if (o.provider === "bulkepin") out.push({ provider: "bulkepin", ref: { o, pkey: `routed:${pid}` }, matched: true, available: true, cost: (await beQuote(e, o.kind, { ...input, ...o.input }, f)).cost });
      else {
        const body = { ...input, ...o.input, service: o.service }; const req = orderRequest(o.service, body); const m = fieldMap(e, o.service);
        const path = o.service === "gift_cards" ? `/gift-cards/categories/${encodeURIComponent(req.body.category_id)}/cards` : o.service === "game_keys" ? `/game-keys/${encodeURIComponent(req.body.game_id)}/keys` : `/top-ups/categories/${encodeURIComponent(req.body.category_id)}/offers`;
        const oid = String(req.body.card_id ?? req.body.key_id ?? req.body.offer_id);
        out.push({ provider: "resellcodes", ref: { o, pkey: `routed:${pid}` }, matched: true, available: true, cost: pickOffer(await rscFetch(e, path, {}, f), oid, m, req.quantity).cost });
      }
    } catch (x) { if (!(x instanceof ProviderError || x instanceof RscError)) throw x; /* this provider cannot serve it right now: simply not a candidate */ }
  }
  return out;
}
// price with the SAME pricing key the order path charges with (bulkepin: routed:<id>; resellcodes: <service>:<offer>) so what the customer is quoted is what the DB debits
const sellOf = async (e: Env, p: ProductMap, c: Candidate) => Number(await rpc(e, "sell_price", { p_cost: c.cost, p_service: (c.ref as any).o.service ?? KIND_SERVICE[(c.ref as any).o.kind as Kind], p_product: (c.ref as any).pkey }));
const mapOf = async (e: Env, id: unknown) => { const pid = String(id || ""); if (!PID.test(pid)) throw new HttpError(400, "bad_input"); const r = await loadRouting(e); const p = r.products[pid]; if (!p) throw new HttpError(404, "product_not_found"); return { r, p, pid }; };
const routeCfg = (r: Routing, p: ProductMap): RouteConfig => ({ ...r.cfg, mode: p.mode || r.cfg.mode || "auto", provider: p.provider || r.cfg.provider });

/** Customer quote: ONE price for the internal product, whichever provider would serve it. No provider/cost/route in the response. */
export async function routedQuote(e: Env, u: User, body: any, f: F = fetch) {
  needEmail(u); const { r, p, pid } = await mapOf(e, body?.product_id); if (p.enabled === false) return json({ available: false });
  const res = rank(await candidates(e, p, pid, userInput(body?.input), f), routeCfg(r, p));
  if (!res.chosen) return json({ available: false });
  return json({ available: true, price_usd: await sellOf(e, p, res.chosen) });
}

/** Place an order for an internal product. Price is re-quoted live; if it moved since the customer saw it -> 409 price_changed (nothing charged). */
export async function placeRoutedOrder(e: Env, u: User, body: any, f: F = fetch) {
  needEmail(u); const idem = idemKey(body?.idempotency_key); const { r, p, pid } = await mapOf(e, body?.product_id);
  const expected = Number(body?.expected_price_usd); if (!Number.isFinite(expected) || expected <= 0) throw new HttpError(400, "expected_price_required");
  const input = userInput(body?.input); if (p.enabled === false) throw new HttpError(409, "product_unavailable");
  const res = rank(await candidates(e, p, pid, input, f), routeCfg(r, p));
  if (!res.chosen) throw new HttpError(409, "product_unavailable");
  let last: HttpError | null = null;
  for (let i = 0; i < res.ranked.length; i++) {
    const c = res.ranked[i]; const price = await sellOf(e, p, c);
    if (price > expected + 1e-9) { if (i === 0) return json({ error: "price_changed", price_usd: price }, 409); break; } // never charge more than the customer agreed (also for any fail-over target)
    const key = i === 0 ? idem : `${idem}-f${i}`; const o = (c.ref as { o: OfferRef }).o;
    try {
      const resp = o.provider === "bulkepin"
        ? await placeBulkEpinOrder(e, u, { kind: o.kind, input: { ...input, ...o.input }, cost: c.cost, product_id: pid, name: p.name, idempotency_key: key, route: res.ranked.map(x => ({ provider: x.provider, cost: x.cost })) }, f)
        : await placeProviderOrder(e, u, { ...input, ...o.input, service: o.service, quantity: input.quantity ?? 1, idempotency_key: key }, f, { pricingKey: `routed:${pid}`, name: p.name });
      try { const j: any = await resp.clone().json(); if (j?.order_id) await audit(e, u.id, "route.decision", String(j.order_id), { product: pid, chosen: c.provider, cost: c.cost, sell: price, reason: res.reason, candidates: res.ranked.map(x => ({ provider: x.provider, cost: x.cost })) }); } catch { /* audit is best-effort */ }
      return resp;
    } catch (x) {
      // fail over ONLY when the first provider definitely did not execute AND the customer was refunded; anything else stops here
      if (x instanceof HttpError && (x.message === "provider_rejected" || x.message === "provider_busy_retry_later") && mayFailover({ definite: true, refunded: true })) { last = x; continue; }
      throw x;
    }
  }
  throw last || new HttpError(409, "provider_rejected");
}

/** Customer-facing catalog of mapped products: id, name, which inputs the customer must type. Never provider, cost or routing. */
const KIND_USER: Record<string, string[]> = { topups: ["fields"], giftcards: [], gamekeys: [], "steam-gift": ["invite_url"], "steam-topup": ["steamLogin", "amount"], "telegram-stars": ["telegram_username", "quantity"], "telegram-premium": ["telegram_username", "months"], manual: ["fields"] };
const RSC_USER: Record<string, string[]> = { gift_cards: [], game_keys: [], top_ups: ["fields"] };
export async function routedProducts(e: Env, u: User) {
  needEmail(u); const r = await loadRouting(e); const off = new Set(r.cfg.disabledProviders || []); const out: { id: string; name: string; service: string; ask: string[] }[] = [];
  for (const [id, p] of Object.entries(r.products)) {
    if (p.mode === "disabled" || p.enabled === false) continue; const live = p.offers.filter(o => !off.has(o.provider)); if (!live.length) continue;
    const ask = new Set<string>(); for (const o of live) for (const k of (o.provider === "bulkepin" ? KIND_USER[o.kind] : RSC_USER[o.service]) || []) if (!(k in o.input)) ask.add(k);
    if (ask.has("fields") && !p.fields?.length) continue; // player fields can be rendered only when the published product carries their definitions
    out.push({ id, name: p.name, service: p.service, ask: [...ask], ...(ask.has("fields") ? { fields: p.fields } : {}) });
  }
  return json({ items: out });
}

// ---------- Bulk Epin order lifecycle (same safety model as ReSellCodes) ----------
export async function placeBulkEpinOrder(e: Env, u: User, a: { kind: Kind; input: any; cost: string; product_id: string; name: string; idempotency_key: string; route?: unknown }, f: F = fetch) {
  if (!KINDS.includes(a.kind)) throw new HttpError(400, "bad_input"); const cost = parseCost(a.cost);
  let orderId: string; // atomic: debit wallet + create order; DB computes the sell price from cost (product > service > global)
  try { orderId = await rpc(e, "place_wallet_order", { p_user: u.id, p_service: KIND_SERVICE[a.kind], p_product: `routed:${a.product_id}`, p_name: a.name, p_qty: 1, p_unit_cost: cost, p_key: a.idempotency_key }); } catch (x) { dbErr(x); }
  if (!(await rpc(e, "claim_order", { p_order: orderId! }))) return json({ order_id: orderId!, status: "already_processing" }); // duplicate request: provider never called twice
  const [po] = await sb<any[]>(e, "provider_orders", { method: "POST", prefer: "return=representation", body: JSON.stringify({ order_id: orderId!, provider: "bulkepin", status: "sending", raw: { kind: a.kind, product: a.product_id, cost, route: a.route ?? null } }) });
  try {
    const created = await beCreateOrder(e, a.kind, a.input, `lamha-${orderId!}`, f); // provider-side idempotency_key derived from OUR order id: a retry can never double-charge
    await sb(e, `provider_orders?id=eq.${po.id}`, { method: "PATCH", body: JSON.stringify({ external_ref: created.id, status: "created" }) });
    await sb(e, `orders?id=eq.${orderId!}`, { method: "PATCH", body: JSON.stringify({ provider_order_ref: created.id }) });
    try { await applyBulk(e, orderId!, u.id, a.kind, created.raw); } catch { /* status not in the create response: the cron poller finishes it */ }
    return json({ order_id: orderId!, status: "processing" });
  } catch (x) {
    if (x instanceof ProviderError && x.definite) { // rejected before execution -> refund the customer once
      await sb(e, `provider_orders?id=eq.${po.id}`, { method: "PATCH", body: JSON.stringify({ status: "rejected" }) });
      await rpc(e, "refund_order", { p_order: orderId!, p_reason: `provider_rejected:${x.type}` });
      throw new HttpError(409, x.type === "rate_limited" ? "provider_busy_retry_later" : "provider_rejected");
    }
    // unknown outcome (5xx / network / unmapped): NO refund, NO retry, NO other provider. Admin reviews.
    await sb(e, `provider_orders?id=eq.${po.id}`, { method: "PATCH", body: JSON.stringify({ status: "needs_review" }) });
    await audit(e, u.id, "provider.needs_review", orderId!, { provider: "bulkepin", reason: (x as Error).message });
    return json({ order_id: orderId!, status: "processing", note: "under_review" }, 202);
  }
}
export async function applyBulk(e: Env, orderId: string, userId: string, kind: string, providerOrder: any) {
  const o = classifyBulk(e, kind, providerOrder);
  if (o.action === "wait") return "wait";
  if (o.action === "complete") {
    if (o.charged) await sb(e, `orders?id=eq.${orderId}`, { method: "PATCH", body: JSON.stringify({ cost_usd: o.charged }) });
    await sb(e, `provider_orders?order_id=eq.${orderId}&provider=eq.bulkepin`, { method: "PATCH", body: JSON.stringify({ status: "completed", delivered_codes: o.codes == null ? null : JSON.stringify(o.codes) }) });
    const done = await sb<any[]>(e, `orders?id=eq.${orderId}&status=eq.processing`, { method: "PATCH", prefer: "return=representation", body: JSON.stringify({ status: "completed", updated_at: new Date().toISOString() }) });
    if (done?.length) { await sb(e, "order_status_history", { method: "POST", body: JSON.stringify({ order_id: orderId, status: "completed" }) }); await notify(e, userId, "اكتمل طلبك", o.codes ? "أكوادك جاهزة في صفحة الطلب" : "تم التسليم"); }
    return "completed";
  }
  await sb(e, `provider_orders?order_id=eq.${orderId}&provider=eq.bulkepin`, { method: "PATCH", body: JSON.stringify({ status: o.status }) });
  await rpc(e, "refund_order", { p_order: orderId, p_reason: `provider:${o.status}` }); // idempotent in DB
  await notify(e, userId, "فشل الطلب", "تعذّر تنفيذ الطلب وتم إرجاع المبلغ إلى محفظتك");
  return "refunded";
}
/** Registered into features.syncOrder (cron + order page + admin sync). */
export async function syncBulkEpinOrder(e: Env, o: { id: string; user_id: string; provider_order_ref: string }, f: F = fetch) {
  const [po] = await sb<any[]>(e, `provider_orders?order_id=eq.${o.id}&provider=eq.bulkepin&select=raw`);
  const kind = po?.raw?.kind; if (!kind) return "skip";
  return applyBulk(e, o.id, o.user_id, kind, await beGetOrder(e, o.provider_order_ref, f));
}

// ---------- SMSPool webhook (server-to-server; no CORS). Verified -> stored once -> acknowledged fast. ----------
// Every verified event is stored first (replayable), then processed by smsflow.processSmsEvent; a processing error answers 5xx so SMSPool retries (15/45/90s).
export async function smspoolWebhook(e: Env, req: Request, now = Date.now()) {
  if (!e.SMSPOOL_WEBHOOK_SECRET) throw new HttpError(503, "webhook_not_configured");
  const raw = await req.text(); const sig = await verifySmsPoolSignature(e.SMSPOOL_WEBHOOK_SECRET, raw, req.headers.get("X-SMSPool-Signature"), now);
  if (!sig.ok) throw new HttpError(401, "bad_signature"); // wrong/missing/stale signature: nothing is stored
  let body: any; try { body = JSON.parse(raw); } catch { throw new HttpError(400, "bad_json"); }
  const name = String(req.headers.get("X-SMSPool-Event") || body?.event || "").slice(0, 40);
  const eventId = String(req.headers.get("X-SMSPool-Event-Id") || "").slice(0, 120) || [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)))].map(b => b.toString(16).padStart(2, "0")).join("");
  const ev = parseSmsEvent(name, body);
  try { await sb(e, "webhook_events", { method: "POST", body: JSON.stringify({ provider: "smspool", event_id: eventId, payload: { event: name, attempt: req.headers.get("X-SMSPool-Delivery-Attempt"), body } }) }); }
  catch (x) { if (!(x instanceof HttpError && x.status === 409)) throw x; const [d] = await sb<any[]>(e, `webhook_events?provider=eq.smspool&event_id=eq.${encodeURIComponent(eventId)}&select=processed_at`); if (d?.processed_at) return json({ ok: true, duplicate: true }); }
  const done = () => sb(e, `webhook_events?provider=eq.smspool&event_id=eq.${encodeURIComponent(eventId)}`, { method: "PATCH", body: JSON.stringify({ processed_at: new Date().toISOString() }) });
  if (ev.type === "webhook.test") { await done(); return json({ ok: true, test: true }); } // no order, no balance change
  const result = await processSmsEvent(e, ev, eventId); await done(); return json({ ok: true, ...result });
}

// ---------- admin ----------
const OFFER_KEYS = /^[A-Za-z0-9_]{1,40}$/;
function cleanProduct(b: any): ProductMap {
  const name = String(b?.name || "").trim().slice(0, 120); if (name.length < 2) throw new HttpError(400, "bad_input");
  if (!["gift_cards", "game_keys", "top_ups", "steam", "telegram", "manual"].includes(b?.service)) throw new HttpError(400, "bad_service");
  const mode = b?.mode ?? "auto"; if (!["auto", "pinned", "manual", "disabled"].includes(mode)) throw new HttpError(400, "bad_mode");
  const offers = Array.isArray(b?.offers) ? b.offers : []; if (!offers.length || offers.length > 6) throw new HttpError(400, "bad_offers");
  const clean: OfferRef[] = offers.map((o: any) => {
    const input = o?.input && typeof o.input === "object" && !Array.isArray(o.input) ? o.input : {}; const ks = Object.keys(input);
    if (ks.length > 20 || !ks.every(k => OFFER_KEYS.test(k) && ["string", "number"].includes(typeof input[k]) && String(input[k]).length <= 200)) throw new HttpError(400, "bad_offer_input");
    if (o?.provider === "bulkepin" && KINDS.includes(o.kind)) return { provider: "bulkepin", kind: o.kind, input };
    if (o?.provider === "resellcodes" && ["gift_cards", "game_keys", "top_ups"].includes(o.service)) return { provider: "resellcodes", service: o.service, input };
    throw new HttpError(400, "bad_offer");
  });
  const provider = b?.provider ? String(b.provider) : undefined;
  if ((mode === "pinned" || mode === "manual") && !clean.some(o => providerOf(o) === provider)) throw new HttpError(400, "target_provider_not_in_offers");
  return { name, service: b.service, mode, ...(provider ? { provider } : {}), offers: clean };
}
const ENV_KEY: Record<string, (e: Env) => boolean> = { bulkepin: e => !!e.BULKEPIN_API_KEY, smspool: e => !!e.SMSPOOL_API_KEY, resellcodes: e => !!e.RESELLCODES_API_KEY };
export async function adminRouted(e: Env, u: User, req: Request, path: string, f: F = fetch): Promise<Response | null> {
  let m: RegExpMatchArray | null;
  if (path === "admin/providers" && req.method === "GET") { // status only: NEVER a key, never a secret
    await requireAdmin(e, u, "settings"); const r = await loadRouting(e); const rows = await sb<any[]>(e, "provider_orders?select=provider,status&limit=20000");
    return json(Object.keys(ENV_KEY).map(p => { const mine = rows.filter(x => x.provider === p); return { provider: p, configured: ENV_KEY[p](e), health: r.cfg.health?.[p] ?? null, checked_at: r.cfg.meta?.[p]?.checked_at ?? null, last_error: r.cfg.meta?.[p]?.error ?? null, disabled: !!r.cfg.disabledProviders?.includes(p), orders: mine.length, completed: mine.filter(x => x.status === "completed").length, failed: mine.filter(x => ["rejected", "failed", "cancelled", "refunded", "failed_check_refund"].includes(x.status)).length, needs_review: mine.filter(x => x.status === "needs_review").length }; }));
  }
  if (path === "admin/providers/check" && req.method === "POST") {
    await requireAdmin(e, u, "settings"); const p = String(((await req.json().catch(() => ({}))) as any).provider || ""); if (!ENV_KEY[p]) throw new HttpError(400, "bad_provider");
    let health: "up" | "degraded" | "down" = "up"; let error: string | undefined; let balance: unknown = null;
    try {
      if (!ENV_KEY[p](e) && p !== "smspool") throw new ProviderError(p, 503, "provider_not_configured");
      if (p === "bulkepin") { await beFetch(e, "/ping", {}, f); balance = await beFetch(e, "/balance", {}, f).catch(() => null); }
      else if (p === "smspool") { health = await SmsPoolProvider.health(e, f); if (e.SMSPOOL_API_KEY) balance = await spBalance(e, f).catch(() => null); }
      else await rscFetch(e, "/gift-cards/categories", { query: { limit: 1 } }, f);
    } catch (x) { health = x instanceof ProviderError && x.status === 503 && x.type !== "provider_not_configured" ? "degraded" : "down"; error = x instanceof ProviderError || x instanceof RscError ? x.type : "check_failed"; }
    const cfg = (await setting(e, "routing_config", {})) as any; cfg.health = { ...(cfg.health || {}), [p]: health }; cfg.meta = { ...(cfg.meta || {}), [p]: { checked_at: new Date().toISOString(), ...(error ? { error } : {}) } };
    await saveSetting(e, "routing_config", cfg); await audit(e, u.id, "provider.check", p, { health, error });
    return json({ provider: p, health, error: error ?? null, balance });
  }
  if (path === "admin/bulkepin/raw" && req.method === "GET") { // lets the owner copy REAL responses to fill BULKEPIN_FIELD_MAP (admin only, GET whitelist, key never echoed)
    await requireAdmin(e, u, "settings"); const url = new URL(req.url); const p = url.searchParams.get("path") || ""; if (!RAW_PATHS.some(r => r.test(p))) throw new HttpError(400, "path_not_allowed");
    const query: Record<string, string> = {}; for (const k of ["kind", "id", "search", "limit", "offset", "status"]) { const v = url.searchParams.get(k); if (v) query[k] = v.slice(0, 60); }
    try { return json({ path: p, data: await beFetch(e, p, { query }, f) }); } catch (x) { if (x instanceof ProviderError) throw new HttpError(x.status === 429 ? 503 : x.status >= 500 || x.status === 0 ? 502 : 400, x.type); throw x; }
  }
  if (path === "admin/routing" && req.method === "GET") { await requireAdmin(e, u, "pricing"); return json(await loadRouting(e)); }
  if (path === "admin/routing/product" && req.method === "PUT") {
    await requireAdmin(e, u, "pricing"); const b: any = await req.json(); const pid = String(b?.id || ""); if (!PID.test(pid)) throw new HttpError(400, "bad_input");
    const prod = cleanProduct(b); const all = await setting(e, "product_map", {}); all[pid] = prod; await saveSetting(e, "product_map", all); await audit(e, u.id, "routing.product", pid, { mode: prod.mode, providers: prod.offers.map(providerOf) }); return json({ ok: true });
  }
  if (path === "admin/routing/product/remove" && req.method === "POST") {
    await requireAdmin(e, u, "pricing"); const pid = String(((await req.json()) as any)?.id || ""); if (!PID.test(pid)) throw new HttpError(400, "bad_input");
    const all = await setting(e, "product_map", {}); delete all[pid]; await saveSetting(e, "product_map", all); await audit(e, u.id, "routing.product.remove", pid, {}); return json({ ok: true });
  }
  if (path === "admin/routing/config" && req.method === "PUT") {
    await requireAdmin(e, u, "pricing"); const b: any = await req.json(); const cur = (await setting(e, "routing_config", {})) as any; const provs = Object.keys(ENV_KEY); const next = { ...cur };
    if (b.disabledProviders !== undefined) { if (!Array.isArray(b.disabledProviders) || !b.disabledProviders.every((x: string) => provs.includes(x))) throw new HttpError(400, "bad_input"); next.disabledProviders = b.disabledProviders; }
    if (b.priority !== undefined) { if (!Array.isArray(b.priority) || !b.priority.every((x: string) => provs.includes(x))) throw new HttpError(400, "bad_input"); next.priority = b.priority; }
    if (b.reliability !== undefined) { const r = b.reliability; if (!r || !Object.entries(r).every(([k, v]) => provs.includes(k) && Number(v) >= 0 && Number(v) <= 1)) throw new HttpError(400, "bad_input"); next.reliability = r; }
    if (b.minProfitUsd !== undefined) { if (b.minProfitUsd !== "" && !/^\d{1,5}(\.\d{1,4})?$/.test(String(b.minProfitUsd))) throw new HttpError(400, "bad_input"); next.minProfitUsd = String(b.minProfitUsd) || undefined; }
    await saveSetting(e, "routing_config", next); await audit(e, u.id, "routing.config", "routing_config", b); return json({ ok: true });
  }
  if (path === "admin/webhooks/replay" && req.method === "POST") { // re-run a stored (unprocessed/failed) event; safe because every step is idempotent
    await requireAdmin(e, u, "settings"); const id = Number(((await req.json()) as any)?.id); if (!Number.isInteger(id) || id < 1) throw new HttpError(400, "bad_input");
    const [w] = await sb<any[]>(e, `webhook_events?id=eq.${id}&provider=eq.smspool&select=event_id,payload`); if (!w) throw new HttpError(404, "not_found");
    const result = await processSmsEvent(e, parseSmsEvent(String(w.payload?.event || ""), w.payload?.body), w.event_id);
    await sb(e, `webhook_events?id=eq.${id}`, { method: "PATCH", body: JSON.stringify({ processed_at: new Date().toISOString() }) }); await audit(e, u.id, "webhook.replay", String(id), result); return json({ ok: true, result });
  }
  if (path === "admin/webhooks/logs" && req.method === "GET") { await requireAdmin(e, u, "settings"); const prov = new URL(req.url).searchParams.get("provider") || "smspool"; if (!/^[a-z]{3,20}$/.test(prov)) throw new HttpError(400, "bad_input"); return json(await sb(e, `webhook_events?provider=eq.${prov}&select=id,event_id,processed_at,payload&order=id.desc&limit=100`)); }
  return null;
}
