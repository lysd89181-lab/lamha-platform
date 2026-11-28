// Bulk Epin client — ONLY what the supplied docs state: Base URL https://bulkepin.com/api/public/v1, Bearer auth (secret BULKEPIN_API_KEY),
// endpoints /ping /balance /transactions /catalog /products /offers /quote /orders /orders/{id}, 8 product kinds, idempotency_key, 60 req/min, Retry-After on 429.
// The docs do NOT show any RESPONSE shape (field names), nor how the product kind is sent in the order body, so those come from BULKEPIN_FIELD_MAP
// (owner-supplied after seeing real responses; see /api/admin/bulkepin/raw). Until set, quoting/ordering fails closed with provider_mapping_unconfirmed (501).
import { ProviderError, getPath, parseCost, sleep } from "./providers.ts";

export interface BulkEpinEnv { BULKEPIN_API_KEY?: string; BULKEPIN_BASE_URL?: string; BULKEPIN_FIELD_MAP?: string }
type F = typeof fetch;
const P = "bulkepin";
export const DEFAULT_BASE = "https://bulkepin.com/api/public/v1";
export const KINDS = ["topups", "giftcards", "gamekeys", "steam-gift", "steam-topup", "telegram-stars", "telegram-premium", "manual"] as const;
export type Kind = typeof KINDS[number];
// LAMHA service each kind is booked under (services table keys already exist in schema.sql)
export const KIND_SERVICE: Record<Kind, string> = { topups: "top_ups", giftcards: "gift_cards", gamekeys: "game_keys", "steam-gift": "steam", "steam-topup": "steam", "telegram-stars": "telegram", "telegram-premium": "telegram", manual: "manual" };

const base = (e: BulkEpinEnv) => (e.BULKEPIN_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
export interface BeRequest { method?: "GET" | "POST"; query?: Record<string, string | number | undefined>; body?: unknown }

export async function beFetch(e: BulkEpinEnv, path: string, init: BeRequest = {}, f: F = fetch): Promise<any> {
  if (!e.BULKEPIN_API_KEY) throw new ProviderError(P, 503, "provider_not_configured");
  const method = init.method || "GET"; const q = new URLSearchParams();
  for (const [k, v] of Object.entries(init.query || {})) if (v !== undefined && v !== "") q.set(k, String(v));
  const url = `${base(e)}${path}${q.size ? "?" + q : ""}`;
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try { r = await f(url, { method, headers: { authorization: `Bearer ${e.BULKEPIN_API_KEY}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined }); }
    catch { throw new ProviderError(P, 0, "network", "network_error"); }
    if (r.status === 429) { // 60/min per key, polling included: honour Retry-After; reads retry once if short; writes are rejected-not-executed (caller may retry with the SAME idempotency_key)
      const ra = Number(r.headers.get("retry-after")) || 1;
      if (method === "GET" && attempt === 0 && ra <= 3) { await sleep(ra * 1000); continue; }
      throw new ProviderError(P, 429, "rate_limited", "rate_limited", ra);
    }
    const text = await r.text(); let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    // 503 = possible service problem, NOT proof of "out of stock" (docs). 5xx => outcome unknown for writes.
    if (!r.ok) throw new ProviderError(P, r.status, r.status === 503 ? "service_unavailable" : (typeof data?.error === "string" ? data.error : data?.error?.type) || "http_" + r.status, "provider_error");
    return data;
  }
}

// ---- owner-supplied response mapping (dotted paths allowed). Never guessed. ----
export type BeMap = { kind_key: string; offers_list: string; offer_id: string; offer_price: string; offer_name?: string; offer_stock?: string; quote_price: string; order_id: string; order_status: string; order_codes?: string; order_charged?: string };
const REQUIRED: (keyof BeMap)[] = ["kind_key", "offers_list", "offer_id", "offer_price", "quote_price", "order_id", "order_status"];
export function beMap(e: BulkEpinEnv, kind?: string): BeMap {
  let all: any = {}; try { all = JSON.parse(e.BULKEPIN_FIELD_MAP || "{}"); } catch { /* ignore */ }
  const m = { ...(all["*"] || {}), ...(kind ? all[kind] || {} : {}) } as BeMap;
  for (const k of REQUIRED) if (!m[k] || typeof m[k] !== "string") throw new ProviderError(P, 501, "provider_mapping_unconfirmed");
  return m;
}

// ---- order bodies: ONLY the documented fields per kind; values validated; no invented names ----
const S = (v: unknown, n: string, max = 200) => { if (typeof v !== "string" || !v.trim() || v.length > max || /[\u0000-\u001f<>]/.test(v)) throw new ProviderError(P, 400, "invalid_request", "bad_" + n); return v.trim(); };
const ID = (v: unknown, n: string) => { const s = S(v, n, 100); if (!/^[\w.:-]+$/.test(s)) throw new ProviderError(P, 400, "invalid_request", "bad_" + n); return s; };
const INT = (v: unknown, n: string, lo: number, hi: number) => { const x = Number(v); if (!Number.isInteger(x) || x < lo || x > hi) throw new ProviderError(P, 400, "invalid_request", "bad_" + n); return x; };
const TG = (v: unknown) => { const s = S(v, "telegram_username", 40).replace(/^@/, ""); if (!/^[A-Za-z0-9_]{4,32}$/.test(s)) throw new ProviderError(P, 400, "invalid_request", "bad_telegram_username"); return s; };
const FIELDS = (v: unknown) => { const o: Record<string, string> = {}; for (const [k, x] of Object.entries((v as any) || {})) { if (!/^[A-Za-z0-9_]{1,40}$/.test(k) || typeof x !== "string" || !/^[^\u0000-\u001f<>]{1,100}$/.test(x)) throw new ProviderError(P, 400, "invalid_request", "bad_field_" + k.slice(0, 20)); o[k] = x.trim(); } if (!Object.keys(o).length) throw new ProviderError(P, 400, "invalid_request", "fields_required"); return o; };
export function orderBody(kind: Kind, i: any): Record<string, unknown> {
  switch (kind) {
    case "topups": return { category_id: ID(i.category_id, "category_id"), offer_id: ID(i.offer_id, "offer_id"), fields: FIELDS(i.fields) };
    case "giftcards": return { category_id: ID(i.category_id, "category_id"), card_id: ID(i.card_id, "card_id") };
    case "gamekeys": return { game_id: ID(i.game_id, "game_id"), key_id: ID(i.key_id, "key_id") };
    case "steam-gift": { const u = S(i.invite_url, "invite_url", 300); try { if (new URL(u).protocol !== "https:") throw 0; } catch { throw new ProviderError(P, 400, "invalid_request", "bad_invite_url"); }
      return { app_id: ID(i.app_id, "app_id"), sub_id: ID(i.sub_id, "sub_id"), region: S(i.region, "region", 10), invite_url: u }; }
    case "steam-topup": { const amt = String(i.amount ?? ""); if (!/^\d{1,7}(\.\d{1,2})?$/.test(amt) || Number(amt) <= 0) throw new ProviderError(P, 400, "invalid_request", "bad_amount");
      return { steamLogin: S(i.steamLogin, "steamLogin", 64), currency: S(i.currency, "currency", 8), amount: Number(amt) }; }
    case "telegram-stars": return { telegram_username: TG(i.telegram_username), quantity: INT(i.quantity, "quantity", 50, 10000) }; // 50..10000 per provided docs
    case "telegram-premium": return { telegram_username: TG(i.telegram_username), months: INT(i.months, "months", 1, 36) }; // allowed month values come from the offer; the provider rejects others (quote runs before any debit)
    case "manual": return { manual_service_id: ID(i.manual_service_id, "manual_service_id"), product_id: ID(i.product_id, "product_id"), fields: FIELDS(i.fields) };
  }
}
/** Full request body for /quote and /orders. Quote carries no idempotency_key. ASSUMPTION (flagged): /quote accepts the same body as /orders; a rejection happens BEFORE any debit. */
export function requestBody(e: BulkEpinEnv, kind: Kind, input: any, idempotencyKey?: string) {
  const m = beMap(e, kind); return { [m.kind_key]: kind, ...orderBody(kind, input), ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}) };
}

export async function beQuote(e: BulkEpinEnv, kind: Kind, input: any, f: F = fetch): Promise<{ cost: string }> {
  const m = beMap(e, kind); const j = await beFetch(e, "/quote", { method: "POST", body: requestBody(e, kind, input) }, f);
  return { cost: parseCost(getPath(j, m.quote_price)) }; // exact, 4 decimals; Quote does NOT reserve stock or lock the price -> always re-quote right before ordering
}
export async function beCreateOrder(e: BulkEpinEnv, kind: Kind, input: any, idempotencyKey: string, f: F = fetch) {
  const m = beMap(e, kind); const j = await beFetch(e, "/orders", { method: "POST", body: requestBody(e, kind, input, idempotencyKey) }, f);
  const id = getPath(j, m.order_id); if (id == null || id === "") throw new ProviderError(P, 502, "unmapped_response", "order_id_missing");
  return { id: String(id), raw: j };
}
export const beGetOrder = (e: BulkEpinEnv, id: string, f: F = fetch) => beFetch(e, `/orders/${encodeURIComponent(id)}`, {}, f);

// ---- documented status model: pending, processing, completed, failed, cancelled, refunded ----
export type BeOutcome = { action: "wait" | "complete" | "refund"; codes?: unknown; status: string; charged?: string };
export function classifyBulk(e: BulkEpinEnv, kind: string | undefined, j: any): BeOutcome {
  const m = beMap(e, kind); const s = String(getPath(j, m.order_status) ?? "").toLowerCase();
  if (s === "pending" || s === "processing") return { action: "wait", status: s };
  if (s === "completed") { let charged: string | undefined; try { if (m.order_charged) charged = parseCost(getPath(j, m.order_charged)); } catch { /* keep our quoted cost */ } return { action: "complete", status: s, codes: m.order_codes ? getPath(j, m.order_codes) ?? null : null, charged }; }
  if (s === "failed" || s === "cancelled" || s === "refunded") return { action: "refund", status: s }; // provider refunds itself; LAMHA wallet refund is independent and idempotent
  throw new ProviderError(P, 502, "unknown_status", "unknown_provider_status"); // never guess: stays processing for review
}

// ---- unified provider interface (what Smart Routing talks to) ----
export const BulkEpinProvider = {
  id: P as "bulkepin",
  ping: (e: BulkEpinEnv, f: F = fetch) => beFetch(e, "/ping", {}, f),
  balance: (e: BulkEpinEnv, f: F = fetch) => beFetch(e, "/balance", {}, f),
  quote: beQuote, createOrder: beCreateOrder, getOrder: beGetOrder,
};
// Admin raw probe: whitelisted GET paths only, so the owner can copy REAL responses to fill BULKEPIN_FIELD_MAP. Key is never part of any output.
export const RAW_PATHS = [/^\/ping$/, /^\/balance$/, /^\/catalog$/, /^\/products$/, /^\/offers$/, /^\/transactions$/, /^\/orders$/, /^\/orders\/[\w.-]{1,80}$/];
