// SMSPool order flows (temporary numbers + rentals) and webhook event processing. Same safety model as the other providers:
// price live -> atomic wallet debit + order (DB computes sell price) -> claim -> provider call with Idempotency-Key = OUR order id ->
// definite rejection = one refund; UNKNOWN outcome = no refund, no retry, admin review. Customers never see provider cost.
// Needs migration 006 (sms_orders, sms_rentals, sms_messages, sms_advance).
import type { Env, User } from "./core.ts";
import { HttpError, json, sb, rpc, audit } from "./core.ts";
import { ProviderError } from "./providers.ts";
import { spCountries, spServices, spRentalCatalog, spPrice, spPurchaseSms, spCheckSms, spCancelSms, spRentalPrice, spPurchaseRental, spRentalStatus, spRentalMessages, nextOrderState, type SmsEvent } from "./smspool.ts";

type F = typeof fetch;
const needEmail = (u: User) => { if (!u.confirmed) throw new HttpError(403, "email_not_confirmed"); };
const idemKey = (v: unknown) => { const k = String(v ?? ""); if (!/^[\w-]{8,70}$/.test(k)) throw new HttpError(400, "idempotency_key_required"); return k; };
const notify = (e: Env, user_id: string, title: string, body?: string) => sb(e, "notifications", { method: "POST", body: JSON.stringify({ user_id, title, body }) });
const dbErr = (x: unknown): never => { const m = String((x as Error).message || ""); for (const c of ["insufficient_funds", "service_disabled", "verification_required", "out_of_limits", "bad_input"]) if (m.includes(c)) throw new HttpError(c === "insufficient_funds" ? 402 : c === "bad_input" ? 400 : 403, c); throw x; };
const NAME = /^[\w .+&()\/-]{1,60}$/u; const CC = /^[\w .-]{1,40}$/u;
const sell = async (e: Env, cost: string, service: string, pkey: string) => Number(await rpc(e, "sell_price", { p_cost: cost, p_service: service, p_product: pkey }));
const rejectName = (x: ProviderError) => (x.type === "RATE_LIMITED" ? "provider_busy_retry_later" : x.type === "OUT_OF_STOCK" ? "out_of_stock" : "provider_rejected");
const toJson = (x: unknown) => JSON.stringify(x);

// ---------- shared purchase lifecycle ----------
async function purchase<R>(e: Env, u: User, a: { service: "sms" | "rentals"; pkey: string; name: string; cost: string; idem: string; kind: "sms" | "rental"; buy: (orderId: string) => Promise<R>; ref: (r: R) => string; save: (orderId: string, r: R, userId: string) => Promise<void>; actualCost?: (r: R) => string }) {
  let orderId: string;
  try { orderId = await rpc(e, "place_wallet_order", { p_user: u.id, p_service: a.service, p_product: a.pkey, p_name: a.name, p_qty: 1, p_unit_cost: a.cost, p_key: a.idem }); } catch (x) { dbErr(x); }
  if (!(await rpc(e, "claim_order", { p_order: orderId! }))) return json({ order_id: orderId!, status: "already_processing" }); // duplicate request: provider never called twice
  const [po] = await sb<any[]>(e, "provider_orders", { method: "POST", prefer: "return=representation", body: toJson({ order_id: orderId!, provider: "smspool", status: "sending", raw: { kind: a.kind, cost: a.cost } }) });
  try {
    const r = await a.buy(orderId!); const ref = a.ref(r);
    await a.save(orderId!, r, u.id);
    await sb(e, `provider_orders?id=eq.${po.id}`, { method: "PATCH", body: toJson({ external_ref: ref, status: "created" }) });
    await sb(e, `orders?id=eq.${orderId!}`, { method: "PATCH", body: toJson({ provider_order_ref: ref, ...(a.actualCost ? { cost_usd: a.actualCost(r) } : {}) }) });
    return json({ order_id: orderId!, status: "processing" });
  } catch (x) {
    if (x instanceof ProviderError && x.definite) { // SMSPool: nothing was bought (success:0 does not consume the key) -> refund once
      await sb(e, `provider_orders?id=eq.${po.id}`, { method: "PATCH", body: toJson({ status: "rejected" }) });
      await rpc(e, "refund_order", { p_order: orderId!, p_reason: `provider_rejected:${x.type}` });
      throw new HttpError(409, rejectName(x));
    }
    await sb(e, `provider_orders?id=eq.${po.id}`, { method: "PATCH", body: toJson({ status: "needs_review" }) }); // unknown (5xx / timeout / in-progress / our own DB error after the purchase)
    await audit(e, u.id, "provider.needs_review", orderId!, { provider: "smspool", reason: (x as Error).message });
    return json({ order_id: orderId!, status: "processing", note: "under_review" }, 202);
  }
}
const provErr = (x: unknown) => x instanceof ProviderError ? new HttpError(x.status === 429 || x.status >= 500 || x.status === 0 ? 503 : 409, x.type === "RATE_LIMITED" ? "provider_busy_retry_later" : "product_unavailable") : x;

// ---------- temporary numbers ----------
function smsInput(b: any) { const country = String(b?.country ?? ""), service = String(b?.service ?? ""); const pool = b?.pool ? String(b.pool) : undefined; if (!CC.test(country) || !NAME.test(service) || (pool && !CC.test(pool))) throw new HttpError(400, "bad_input"); return { country, service, pool }; }
export async function smsQuote(e: Env, u: User, b: any, f: F = fetch) {
  needEmail(u); const i = smsInput(b); let c; try { c = await spPrice(e, i, f); } catch (x) { throw provErr(x); }
  return json({ available: true, price_usd: await sell(e, c.cost, "sms", `sms:${i.country}:${i.service}`) });
}
export async function placeSmsOrder(e: Env, u: User, b: any, f: F = fetch) {
  needEmail(u); const idem = idemKey(b?.idempotency_key); const i = smsInput(b); const expected = Number(b?.expected_price_usd); if (!Number.isFinite(expected) || expected <= 0) throw new HttpError(400, "expected_price_required");
  let c; try { c = await spPrice(e, i, f); } catch (x) { throw provErr(x); } // live price every time
  const pkey = `sms:${i.country}:${i.service}`; const price = await sell(e, c.cost, "sms", pkey);
  if (price > expected + 1e-9) return json({ error: "price_changed", price_usd: price }, 409); // nothing charged
  return purchase(e, u, { service: "sms", pkey, name: `${i.service} (${i.country})`, cost: c.cost, idem, kind: "sms",
    buy: orderId => spPurchaseSms(e, { ...i, max_price: c.cost }, `lamha-${orderId}`, f), // max_price: SMSPool may never charge us more than the quote
    ref: r => r.orderId, actualCost: r => r.cost,
    save: async (orderId, r, uid) => { await sb(e, "sms_orders", { method: "POST", body: toJson({ order_id: orderId, user_id: uid, provider_order_id: r.orderId, service: i.service, country: i.country, phone: r.phone, cost_usd: r.cost, status: "waiting", expires_at: r.expiresAt ? new Date(r.expiresAt * 1000).toISOString() : null }) }); } });
}

// ---------- rentals ----------
function rentalInput(b: any) { const id = Number(b?.id), days = Number(b?.days); if (!Number.isInteger(id) || id < 1 || id > 1e7 || !Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, "bad_input"); return { id, days }; }
export async function rentalQuote(e: Env, u: User, b: any, f: F = fetch) {
  needEmail(u); const i = rentalInput(b); let c; try { c = await spRentalPrice(e, i, f); } catch (x) { if (x instanceof ProviderError && x.type === "invalid_days") throw new HttpError(400, "invalid_days"); throw provErr(x); }
  return json({ available: true, price_usd: await sell(e, c.cost, "rentals", `rental:${i.id}:${i.days}`) });
}
export async function placeRentalOrder(e: Env, u: User, b: any, f: F = fetch) {
  needEmail(u); const idem = idemKey(b?.idempotency_key); const i = rentalInput(b); const expected = Number(b?.expected_price_usd); if (!Number.isFinite(expected) || expected <= 0) throw new HttpError(400, "expected_price_required");
  let c; try { c = await spRentalPrice(e, i, f); } catch (x) { if (x instanceof ProviderError && x.type === "invalid_days") throw new HttpError(400, "invalid_days"); throw provErr(x); }
  const pkey = `rental:${i.id}:${i.days}`; const price = await sell(e, c.cost, "rentals", pkey);
  if (price > expected + 1e-9) return json({ error: "price_changed", price_usd: price }, 409);
  return purchase(e, u, { service: "rentals", pkey, name: `Rental ${i.days}d`, cost: c.cost, idem, kind: "rental",
    buy: orderId => spPurchaseRental(e, i, `lamha-${orderId}`, f), ref: r => r.rentalCode,
    save: async (orderId, r, uid) => { await sb(e, "sms_rentals", { method: "POST", body: toJson({ order_id: orderId, user_id: uid, rental_code: r.rentalCode, phone: r.phone, days: i.days, cost_usd: c.cost, status: "ordered", expires_at: r.expiry ? new Date(r.expiry * 1000).toISOString() : null }) }); } });
}

// ---------- catalogs (cached per isolate; public lists, no prices/cost) ----------
const cache = new Map<string, { at: number; v: unknown }>();
async function cached<T>(k: string, fn: () => Promise<T>): Promise<T> { const h = cache.get(k); if (h && Date.now() - h.at < 10 * 60_000) return h.v as T; const v = await fn(); cache.set(k, { at: Date.now(), v }); return v; }
export const clearSmsCache = () => cache.clear();
export async function smsCatalog(e: Env, u: User, f: F = fetch) { needEmail(u); try { return json({ countries: await cached("c", () => spCountries(e, f)), services: await cached("s", () => spServices(e, f)) }); } catch (x) { throw provErr(x); } }
export async function rentalCatalog(e: Env, u: User, f: F = fetch) { needEmail(u); try { return json({ items: await cached("r", () => spRentalCatalog(e, f)) }); } catch (x) { throw provErr(x); } }

// ---------- own numbers / messages (never cost) ----------
const MY_SMS = (u: User) => `sms_orders?user_id=eq.${u.id}&select=order_id,provider_order_id,phone,service,country,status,code,full_sms,expires_at,created_at,orders(number)&order=created_at.desc&limit=100`;
export async function smsList(e: Env, u: User, f: F = fetch) {
  let rows = await sb<any[]>(e, MY_SMS(u));
  const waiting = rows.filter(r => r.status === "waiting").slice(0, 3); // fast path: ask SMSPool now instead of waiting for the webhook/cron
  for (const r of waiting) { try { await syncSmsPoolOrder(e, { id: r.order_id, user_id: u.id, provider_order_ref: r.provider_order_id }, f); } catch { /* the webhook / cron will catch up */ } }
  if (waiting.length) rows = await sb<any[]>(e, MY_SMS(u));
  return json(rows.map(({ provider_order_id, ...r }) => r)); // provider ids stay server-side
}
export const rentalList = async (e: Env, u: User) => json(await sb(e, `sms_rentals?user_id=eq.${u.id}&select=order_id,phone,days,status,expires_at,created_at,orders(number)&order=created_at.desc&limit=100`));
export async function rentalMessages(e: Env, u: User, number: string, f: F = fetch) {
  if (!/^\d+$/.test(number)) throw new HttpError(400, "bad_number");
  const [o] = await sb<any[]>(e, `orders?number=eq.${number}&user_id=eq.${u.id}&select=id`); if (!o) throw new HttpError(404, "not_found"); // ownership: others' orders look nonexistent
  const [r] = await sb<any[]>(e, `sms_rentals?order_id=eq.${o.id}&user_id=eq.${u.id}&select=rental_code,phone,expires_at,status`); if (!r) throw new HttpError(404, "not_found");
  try { const live = await spRentalMessages(e, r.rental_code, f); if (live.length) await sb(e, "sms_messages?on_conflict=kind,ref,event_id", { method: "POST", prefer: "resolution=ignore-duplicates", body: toJson(live.map((m: any) => ({ user_id: u.id, kind: "rental", ref: r.rental_code, event_id: `poll:${m.id}`, body: m.message, sender: m.sender }))) }); } catch { /* show what we already stored */ }
  const msgs = await sb<any[]>(e, `sms_messages?kind=eq.rental&ref=eq.${encodeURIComponent(r.rental_code)}&user_id=eq.${u.id}&select=body,sender,received_at&order=id.desc&limit=100`);
  return json({ phone: r.phone, expires_at: r.expires_at, messages: msgs });
}
export async function cancelSms(e: Env, u: User, b: any, f: F = fetch) {
  needEmail(u); const num = String(b?.number ?? ""); if (!/^\d+$/.test(num)) throw new HttpError(400, "bad_input");
  const [o] = await sb<any[]>(e, `orders?number=eq.${num}&user_id=eq.${u.id}&select=id,status`); if (!o) throw new HttpError(404, "not_found");
  const [s] = await sb<any[]>(e, `sms_orders?order_id=eq.${o.id}&user_id=eq.${u.id}&select=provider_order_id,status`); if (!s) throw new HttpError(404, "not_found");
  if (s.status !== "waiting") throw new HttpError(409, "not_cancellable"); // code received or already terminal: nothing to refund
  let action: string; try { action = (await spCancelSms(e, s.provider_order_id, f)).action; } catch (x) { throw provErr(x); } // on error nothing is refunded; the next sync/webhook decides
  if (action === "refunded") { await rpc(e, "sms_advance", { p_order: s.provider_order_id, p_status: "cancelled", p_code: null, p_full: null }); await refundOrder(e, o.id, "sms_cancelled"); return json({ ok: true, refunded: true }); }
  return json({ ok: true, refunded: false }); // "archived": the code had already arrived, SMSPool cannot refund
}

// ---------- completion / refund (idempotent, safe to repeat) ----------
async function completeOrder(e: Env, orderId: string, userId: string, delivered: unknown) {
  await sb(e, `provider_orders?order_id=eq.${orderId}&provider=eq.smspool`, { method: "PATCH", body: toJson({ status: "completed", ...(delivered == null ? {} : { delivered_codes: toJson(delivered) }) }) });
  const done = await sb<any[]>(e, `orders?id=eq.${orderId}&status=eq.processing`, { method: "PATCH", prefer: "return=representation", body: toJson({ status: "completed", updated_at: new Date().toISOString() }) });
  if (done?.length) { await sb(e, "order_status_history", { method: "POST", body: toJson({ order_id: orderId, status: "completed" }) }); await notify(e, userId, "اكتمل طلبك", delivered ? "الكود جاهز في صفحة الطلب" : "الرقم جاهز"); }
  return "completed";
}
async function refundOrder(e: Env, orderId: string, reason: string) {
  try { await rpc(e, "refund_order", { p_order: orderId, p_reason: reason }); } catch (x) { if (String((x as Error).message).includes("completed_not_refundable")) return; throw x; } // a completed order is never refunded
  await sb(e, `provider_orders?order_id=eq.${orderId}&provider=eq.smspool`, { method: "PATCH", body: toJson({ status: "refunded" }) });
}

/** Registered into features.syncOrder (cron + order page + admin sync). */
export async function syncSmsPoolOrder(e: Env, o: { id: string; user_id: string; provider_order_ref: string }, f: F = fetch) {
  const [po] = await sb<any[]>(e, `provider_orders?order_id=eq.${o.id}&provider=eq.smspool&select=raw`); const kind = po?.raw?.kind;
  if (kind === "rental") { // ready when SMSPool says available:1 (it can take up to 24h)
    const st = await spRentalStatus(e, o.provider_order_ref, f); if (!st.available) return "wait";
    await sb(e, `sms_rentals?rental_code=eq.${encodeURIComponent(o.provider_order_ref)}`, { method: "PATCH", body: toJson({ status: "active" }) }); return completeOrder(e, o.id, o.user_id, null);
  }
  if (kind !== "sms") return "skip";
  const out = await spCheckSms(e, o.provider_order_ref, f);
  if (out.action === "wait") return "wait";
  if (out.action === "complete") { await rpc(e, "sms_advance", { p_order: o.provider_order_ref, p_status: "code_received", p_code: out.code ?? null, p_full: out.fullSms ?? null }); return completeOrder(e, o.id, o.user_id, { code: out.code, full_sms: out.fullSms }); }
  await rpc(e, "sms_advance", { p_order: o.provider_order_ref, p_status: "refunded", p_code: null, p_full: null }); await refundOrder(e, o.id, "provider:refunded"); await notify(e, o.user_id, "فشل الطلب", "لم يصل كود وتم إرجاع المبلغ إلى محفظتك"); return "refunded";
}

// ---------- webhook events (stored first by routed.smspoolWebhook, processed here; replayable) ----------
// Unknown order/rental: it may simply be a purchase made outside LAMHA on the same SMSPool account -> acknowledge and ignore.
// BUT if a LAMHA purchase is in flight right now (webhook beat our own insert) -> 503 so SMSPool retries in 15/45/90s.
async function inFlight(e: Env) { const since = new Date(Date.now() - 5 * 60_000).toISOString(); const r = await sb<any[]>(e, `provider_orders?provider=eq.smspool&status=eq.sending&created_at=gte.${encodeURIComponent(since)}&select=id&limit=1`); return r.length > 0; }
export async function processSmsEvent(e: Env, ev: SmsEvent, eventId: string): Promise<Record<string, unknown>> {
  if (ev.type === "order.code" || ev.type === "order.status") {
    if (!ev.orderCode) return { ignored: "no_order_code" };
    const [s] = await sb<any[]>(e, `sms_orders?provider_order_id=eq.${encodeURIComponent(ev.orderCode)}&select=order_id,user_id,status`);
    if (!s) { if (await inFlight(e)) throw new HttpError(503, "order_not_ready"); return { ignored: "unknown_order" }; }
    if (ev.type === "order.code") {
      const adv: any = await rpc(e, "sms_advance", { p_order: ev.orderCode, p_status: "code_received", p_code: ev.code, p_full: ev.fullCode });
      if (ev.fullCode || ev.code) await sb(e, "sms_messages?on_conflict=kind,ref,event_id", { method: "POST", prefer: "resolution=ignore-duplicates", body: toJson({ user_id: s.user_id, kind: "sms", ref: ev.orderCode, event_id: eventId, body: ev.fullCode ?? ev.code }) });
      if (adv?.status === "code_received") await completeOrder(e, s.order_id, s.user_id, { code: ev.code, full_sms: ev.fullCode }); // idempotent: also heals a crash after the advance
      return { status: adv?.status ?? null };
    }
    if (!["expired", "refunded", "cancelled"].includes(String(ev.status))) return { ignored: "unknown_status" };
    const adv: any = await rpc(e, "sms_advance", { p_order: ev.orderCode, p_status: ev.status, p_code: null, p_full: null });
    if (adv?.status && adv.status !== "code_received" && adv.status !== "waiting") { await refundOrder(e, s.order_id, `provider:${adv.status}`); await notify(e, s.user_id, "تم استرداد المبلغ", "انتهى الطلب بدون كود وتم إرجاع المبلغ إلى محفظتك"); }
    return { status: adv?.status ?? null };
  }
  if (ev.type === "rental.sms") {
    const [r] = await sb<any[]>(e, `sms_rentals?rental_code=eq.${encodeURIComponent(ev.rentalCode)}&select=user_id`);
    if (!r) { if (await inFlight(e)) throw new HttpError(503, "rental_not_ready"); return { ignored: "unknown_rental" }; }
    await sb(e, "sms_messages?on_conflict=kind,ref,event_id", { method: "POST", prefer: "resolution=ignore-duplicates", body: toJson({ user_id: r.user_id, kind: "rental", ref: ev.rentalCode, event_id: eventId, body: ev.fullSms ?? "", sender: null }) });
    return { stored: true }; // no money moves on a received SMS
  }
  if (ev.type === "rental.auto_extend") { // auto-extend would be paid from OUR SMSPool balance: LAMHA never turns it on; we only record what SMSPool reports
    await audit(e, "00000000-0000-0000-0000-000000000000", "smspool.auto_extend", ev.rentalCode, { success: ev.success }); return { recorded: true };
  }
  if (ev.type === "balance.low" || ev.type === "subaccount.spend_limit") { await audit(e, "00000000-0000-0000-0000-000000000000", `smspool.${ev.type}`, ev.type, {}); return { recorded: true }; } // visible in the admin audit list
  return { ignored: "unhandled_event" };
}
export { nextOrderState };
