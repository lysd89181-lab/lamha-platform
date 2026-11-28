// SMSPool layer. Base URL https://api.smspool.net, Bearer SMSPOOL_API_KEY, GET /up health, secret SMSPOOL_WEBHOOK_SECRET.
// What is implemented: webhook verification + event normalisation (fully specified by the supplied doc) and /up.
// Client below follows SMSPool_API.json (OpenAPI 3.1.1): form-encoded POSTs, Bearer key, Idempotency-Key on purchases, errors by `type`.
import { ProviderError, safeEq, parseCost, sleep } from "./providers.ts";

export interface SmsPoolEnv { SMSPOOL_API_KEY?: string; SMSPOOL_BASE_URL?: string; SMSPOOL_WEBHOOK_SECRET?: string }
const enc = new TextEncoder();
const hexOf = (b: Uint8Array) => [...b].map(x => x.toString(16).padStart(2, "0")).join("");
async function mac(secret: string, data: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}
export const TOLERANCE_S = 300; // reject timestamps further than 5 minutes
export type SigCheck = { ok: true; ts: number } | { ok: false; reason: "missing" | "malformed" | "stale" | "mismatch" };

/** Header: t=UNIX,v1=HEX. HMAC-SHA256 over `${t}.${rawBody}` keyed by the FULL secret string (incl. whsec_), compared in constant time (OpenAPI: v1 is hex). */
export async function verifySmsPoolSignature(secret: string | undefined, rawBody: string, header: string | null, nowMs = Date.now()): Promise<SigCheck> {
  if (!secret || !header) return { ok: false, reason: "missing" };
  const parts = Object.fromEntries(header.split(",").map(p => { const i = p.indexOf("="); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
  const t = Number(parts.t); const v1 = String(parts.v1 || "");
  if (!Number.isInteger(t) || !v1) return { ok: false, reason: "malformed" };
  if (Math.abs(nowMs / 1000 - t) > TOLERANCE_S) return { ok: false, reason: "stale" };
  const m = await mac(secret, `${t}.${rawBody}`);
  return safeEq(hexOf(m), v1.toLowerCase()) ? { ok: true, ts: t } : { ok: false, reason: "mismatch" };
}

export type SmsEvent =
  | { type: "order.code"; orderCode: string; code: string | null; fullCode: string | null; at: number | null }
  | { type: "order.status"; orderCode: string | null; status: string | null }
  | { type: "rental.sms"; rentalCode: string; phone: string | null; fullSms: string | null; at: number | null }
  | { type: "rental.auto_extend"; rentalCode: string; phone: string | null; success: boolean }
  | { type: "balance.low" } | { type: "subaccount.spend_limit" } | { type: "webhook.test" } | { type: "unknown"; name: string };
const s = (v: unknown) => (v == null ? null : String(v)); const n = (v: unknown) => (Number.isFinite(Number(v)) && v != null ? Number(v) : null);
/** Field names exactly as in the supplied doc, including the legacy ones for order.code. Header name decides the type; body may nest under data. */
export function parseSmsEvent(name: string, body: any): SmsEvent {
  const d = body && typeof body.data === "object" && body.data ? body.data : body || {};
  switch (name) {
    case "order.code": return { type: name, orderCode: String(d.order_code ?? d.orderid ?? ""), code: s(d.code ?? d.sms), fullCode: s(d.full_code ?? d.full_sms), at: n(d.unix_timestamp ?? d.timestamp) };
    case "order.status": return { type: name, orderCode: s(d.order_code ?? d.orderid), status: s(d.status ?? d.type) };
    case "rental.sms": return { type: name, rentalCode: String(d.rental_code ?? ""), phone: s(d.phonenumber), fullSms: s(d.full_sms), at: n(d.unix_timestamp) };
    case "rental.auto_extend": return { type: name, rentalCode: String(d.rental_code ?? ""), phone: s(d.phonenumber), success: d.success === true || d.success === 1 || d.success === "1" };
    case "balance.low": case "subaccount.spend_limit": case "webhook.test": return { type: name };
    default: return { type: "unknown", name };
  }
}
/** Events arrive duplicated/out of order: only a WAITING order can move; code_received / expired / refunded / cancelled are final (mirrors SQL sms_advance). */
const FINAL = new Set(["code_received", "expired", "refunded", "cancelled"]);
export const isTerminal = (st: string) => FINAL.has(st);
export function nextOrderState(current: string, incoming: string): string {
  if (current !== "waiting") return current; return FINAL.has(incoming) ? incoming : current;
}


// ---------------- client (paths/params exactly as in SMSPool_API.json) ----------------
type F = typeof fetch; const P = "smspool";
export const spBase = (e: SmsPoolEnv) => (e.SMSPOOL_BASE_URL || "https://api.smspool.net").replace(/\/+$/, "");
export interface SpInit { form?: Record<string, string | number | undefined>; idem?: string; read?: boolean; get?: boolean }
/** POST (form) to a documented endpoint. Purchases never retry; `read` calls retry once on a short 429. */
export async function spFetch(e: SmsPoolEnv, path: string, init: SpInit = {}, f: F = fetch): Promise<any> {
  if (!e.SMSPOOL_API_KEY) throw new ProviderError(P, 503, "provider_not_configured");
  const form = new URLSearchParams(); for (const [k, v] of Object.entries(init.form || {})) if (v !== undefined && v !== "") form.set(k, String(v));
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try { r = await f(spBase(e) + path, init.get ? { method: "GET", headers: { authorization: `Bearer ${e.SMSPOOL_API_KEY}`, accept: "application/json" } } : { method: "POST", headers: { authorization: `Bearer ${e.SMSPOOL_API_KEY}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json", ...(init.idem ? { "Idempotency-Key": init.idem } : {}) }, body: form.toString() }); }
    catch { throw new ProviderError(P, 0, "network", "network_error"); }
    if (r.status === 429) { const ra = Number(r.headers.get("retry-after")) || 1; if (init.read && attempt === 0 && ra <= 3) { await sleep(ra * 1000); continue; } throw new ProviderError(P, 429, "RATE_LIMITED", "rate_limited", ra); }
    const text = await r.text(); let d: any = null; try { d = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    if (r.status === 409 && d?.type === "IDEMPOTENCY_IN_PROGRESS") { const x = new ProviderError(P, 409, "IDEMPOTENCY_IN_PROGRESS"); x.definite = false; throw x; } // first request still running: outcome UNKNOWN
    if (!r.ok) throw new ProviderError(P, r.status, String(d?.type || "http_" + r.status));
    if (d && typeof d === "object" && d.success === 0) throw new ProviderError(P, 400, String(d.type || "rejected")); // documented: success:0 = nothing bought, key not consumed
    return d;
  }
}
/** GET /request/price {country, service, pool?} -> price (USD string, 4dp max) */
export async function spPrice(e: SmsPoolEnv, a: { country: string; service: string; pool?: string }, f: F = fetch) { const d = await spFetch(e, "/request/price", { form: a, read: true }, f); return { cost: parseCost(d?.price), pool: d?.pool ?? null }; }
/** POST /purchase/sms, quantity 1. max_price caps what SMSPool may charge us; Idempotency-Key makes a retry after timeout safe. */
export async function spPurchaseSms(e: SmsPoolEnv, a: { country: string; service: string; pool?: string; max_price: string }, idem: string, f: F = fetch) {
  const d = await spFetch(e, "/purchase/sms", { form: { ...a, quantity: 1 }, idem }, f);
  if (!d?.order_id || !(d.number ?? d.phonenumber)) throw new ProviderError(P, 502, "unmapped_response", "order_missing");
  return { orderId: String(d.order_id), phone: String(d.number ?? `${d.cc ?? ""}${d.phonenumber}`), cost: parseCost(d.cost), expiresAt: Number.isFinite(Number(d.expiration)) ? Number(d.expiration) : null };
}
export type SpSmsOutcome = { action: "wait" | "complete" | "refund"; code?: string | null; fullSms?: string | null };
/** POST /sms/check: documented examples show status 1 = pending, 3 = complete (sms/full_sms), 6 = refunded. Any other value is NOT guessed. */
export async function spCheckSms(e: SmsPoolEnv, orderId: string, f: F = fetch): Promise<SpSmsOutcome> {
  const d = await spFetch(e, "/sms/check", { form: { orderid: orderId }, read: true }, f); const st = Number(d?.status);
  if (st === 1) return { action: "wait" }; if (st === 3) return { action: "complete", code: d.sms != null ? String(d.sms) : null, fullSms: d.full_sms != null ? String(d.full_sms) : null }; if (st === 6) return { action: "refund" };
  throw new ProviderError(P, 502, "unknown_status", "unknown_provider_status");
}
/** POST /sms/cancel: no code yet -> cancelled+refunded by SMSPool (action "refunded"); code already received -> only archived ("archived"). */
export async function spCancelSms(e: SmsPoolEnv, orderId: string, f: F = fetch) { const d = await spFetch(e, "/sms/cancel", { form: { orderid: orderId } }, f); return { action: String(d?.action || "") }; }
/** POST /rental/retrieve_pricing {id} -> { "7": 20, "14": 26, "30": 30 } (days -> price) */
export async function spRentalPrice(e: SmsPoolEnv, a: { id: number; days: number }, f: F = fetch) { const d = await spFetch(e, "/rental/retrieve_pricing", { form: { id: a.id }, read: true }, f); const p = d?.pricing?.[String(a.days)]; if (p == null) throw new ProviderError(P, 400, "invalid_days"); return { cost: parseCost(String(p)) }; }
/** POST /purchase/rental {id, days} (service_id / city / state / zipcode options are not exposed yet) */
export async function spPurchaseRental(e: SmsPoolEnv, a: { id: number; days: number }, idem: string, f: F = fetch) {
  const d = await spFetch(e, "/purchase/rental", { form: a, idem }, f);
  if (!d?.rental_code) throw new ProviderError(P, 502, "unmapped_response", "rental_code_missing");
  return { rentalCode: String(d.rental_code), phone: d.phonenumber != null ? String(d.phonenumber) : null, expiry: Number.isFinite(Number(d.expiry)) ? Number(d.expiry) : null };
}
/** POST /rental/retrieve_status -> status.available (1 = ready). Cached 3s upstream. */
export async function spRentalStatus(e: SmsPoolEnv, code: string, f: F = fetch) { const d = await spFetch(e, "/rental/retrieve_status", { form: { rental_code: code }, read: true }, f); return { available: Number(d?.status?.available) === 1, phone: d?.status?.phonenumber != null ? String(d.status.phonenumber) : null, expiry: Number(d?.status?.expiry) || null }; }
/** POST /rental/retrieve_messages -> [{ID, message, sender, timestamp}] */
export async function spRentalMessages(e: SmsPoolEnv, code: string, f: F = fetch) { const d = await spFetch(e, "/rental/retrieve_messages", { form: { rental_code: code }, read: true }, f); return (Array.isArray(d?.messages) ? d.messages : []).map((m: any) => ({ id: String(m.ID), message: String(m.message ?? ""), sender: m.sender != null ? String(m.sender) : null, at: m.timestamp ? String(m.timestamp) : null })); }
/** GET /country/retrieve_all -> [{ID,name,short_name,region}] ; GET /service/retrieve_all -> [{ID,name,favourite}] ; POST /rental/retrieve_all -> {data:[{ID,name,region,pricing:{days:price}}]} */
export async function spCountries(e: SmsPoolEnv, f: F = fetch) { const d = await spFetch(e, "/country/retrieve_all", { get: true, read: true }, f); return (Array.isArray(d) ? d : []).map((c: any) => ({ code: String(c.short_name ?? ""), name: String(c.name ?? ""), region: c.region ? String(c.region) : "" })).filter((c: any) => c.code && c.name); }
export async function spServices(e: SmsPoolEnv, f: F = fetch) { const d = await spFetch(e, "/service/retrieve_all", { get: true, read: true }, f); return (Array.isArray(d) ? d : []).map((s: any) => ({ name: String(s.name ?? ""), fav: Number(s.favourite) === 1 })).filter((s: any) => s.name).sort((a: any, b: any) => Number(b.fav) - Number(a.fav) || a.name.localeCompare(b.name)); }
export async function spRentalCatalog(e: SmsPoolEnv, f: F = fetch) { const d = await spFetch(e, "/rental/retrieve_all", { read: true }, f); return (Array.isArray(d?.data) ? d.data : []).map((r: any) => ({ id: Number(r.ID), name: String(r.name ?? ""), region: r.region ? String(r.region) : "", days: Object.keys(r.pricing || {}).map(Number).filter(n => Number.isInteger(n) && n > 0).sort((a, b) => a - b) })).filter((r: any) => Number.isInteger(r.id) && r.days.length); } // prices are NOT passed on: customers get them from /api/rental/quote (with our margin)
export const spBalance = async (e: SmsPoolEnv, f: F = fetch) => (await spFetch(e, "/request/balance", { read: true }, f))?.balance ?? null; // admin only: SMSPool's balance string e.g. "5.00"

export const SmsPoolProvider = {
  id: "smspool" as const,
  async health(e: SmsPoolEnv, f: typeof fetch = fetch): Promise<"up" | "degraded" | "down"> { // documented: 200 healthy, 503 degraded
    try { const r = await f(`${(e.SMSPOOL_BASE_URL || "https://api.smspool.net").replace(/\/+$/, "")}/up`); return r.status === 200 ? "up" : r.status === 503 ? "degraded" : "down"; } catch { return "down"; }
  },
};
