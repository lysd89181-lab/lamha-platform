// Unified catalog: sync provider offers into provider_offers (cache) -> suggest matches -> pick -> set margin -> publish.
// Nothing here guesses an API: ReSellCodes uses the owner-confirmed field map (rsc.ts defaults + RESELLCODES_FIELD_MAP); Bulk Epin needs BULKEPIN_FIELD_MAP.
// Ids that end up in a published product ALWAYS come from a synced provider response, never from typing.
import type { Env, User } from "./core.ts";
import { HttpError, json, sb, audit, requireAdmin } from "./core.ts";
import { ProviderError, getPath, parseCost, toUnits, fromUnits } from "./providers.ts";
import { RscError, rscFetch, fieldMap, listOf, parseUsd4, fieldDefs } from "./rsc.ts";
import { beFetch, beMap, KIND_SERVICE } from "./bulkepin.ts";
import type { OfferRef, ProductMap } from "./routed.ts";

type F = typeof fetch;
const RSC_SERVICES = ["gift_cards", "top_ups", "game_keys"] as const;
const BULK_CATALOG_KINDS = ["topups", "giftcards", "gamekeys"] as const; // kinds that have a browsable product -> offers catalog
const PARAMETRIC = ["telegram-stars", "telegram-premium", "steam-topup"] as const; // no catalog: price comes from a live quote of what the customer types
const RSC_PATH: Record<string, (id: string) => string> = {
  gift_cards: id => `/gift-cards/categories/${encodeURIComponent(id)}/cards`, top_ups: id => `/top-ups/categories/${encodeURIComponent(id)}/offers`, game_keys: id => `/game-keys/${encodeURIComponent(id)}/keys`,
};
const SAFE = /^[\w.:-]{1,120}$/;
const toHttp = (x: unknown) => x instanceof RscError ? new HttpError(x.status === 501 ? 501 : x.status === 0 || x.status >= 500 ? 502 : x.status === 429 ? 503 : x.status === 404 ? 404 : x.status === 400 ? 400 : 409, x.type) : x instanceof ProviderError ? new HttpError(x.status === 501 ? 501 : x.status === 0 || x.status >= 500 ? 502 : x.status === 429 ? 503 : 409, x.type) : x;

// ---------- normalisation / match suggestions ----------
const STOP = new Set(["card", "cards", "gift", "giftcard", "giftcards", "code", "codes", "digital", "instant", "delivery", "key", "keys", "top", "up", "topup", "recharge", "voucher", "the", "a", "an", "of", "for", "and", "in", "to", "account", "global", "offer"]);
const CUR: Record<string, string> = { usd: "USD", "$": "USD", dollar: "USD", dollars: "USD", eur: "EUR", "€": "EUR", euro: "EUR", gbp: "GBP", "£": "GBP", try: "TRY", tl: "TRY", sar: "SAR", sr: "SAR", aed: "AED", kwd: "KWD", qar: "QAR", cad: "CAD", aud: "AUD", egp: "EGP" };
const REG: Record<string, string> = { us: "US", usa: "US", america: "US", uk: "UK", gb: "UK", britain: "UK", ksa: "KSA", saudi: "KSA", uae: "UAE", emirates: "UAE", tr: "TR", turkey: "TR", turkish: "TR", eu: "EU", europe: "EU", ca: "CA", canada: "CA", au: "AU", australia: "AU", de: "DE", germany: "DE", fr: "FR", france: "FR", qatar: "QA", kuwait: "KW", bahrain: "BH", oman: "OM", egypt: "EG", eg: "EG", jordan: "JO", iraq: "IQ" };
export type Norm = { key: string; region: string | null; currency: string | null };
export function normalizeOffer(groupName: string, name: string): Norm {
  const text = `${groupName} ${name}`.toLowerCase().replace(/[\u200b-\u200f]/g, "").replace(/([$€£])/g, " $1 ").replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2").replace(/[^a-z0-9$€£\u0600-\u06ff]+/g, " ");
  let region: string | null = null, currency: string | null = null; const toks: string[] = [];
  for (const t of text.split(" ").filter(Boolean)) { if (CUR[t]) { currency ??= CUR[t]; continue; } if (REG[t]) { region ??= REG[t]; continue; } if (STOP.has(t)) continue; toks.push(t); }
  return { key: [...new Set(toks)].sort().join(" "), region, currency };
}
export type OfferRow = { provider: string; kind: string; service: string; group_id: string; ext_id: string; group_name: string; name: string; cost_usd: string; available: boolean; norm_key: string; region: string | null; currency: string | null };
/** Same brand/denomination key AND compatible region/currency AND at least two providers. Region/currency unknown on both sides is allowed but flagged (verified:false) -> the admin confirms. */
export function suggestMatches(rows: OfferRow[]) {
  const g = new Map<string, OfferRow[]>();
  for (const r of rows) { if (!r.norm_key) continue; const k = `${r.service}|${r.norm_key}|${r.region ?? "-"}|${r.currency ?? "-"}`; (g.get(k) ?? g.set(k, []).get(k)!).push(r); }
  return [...g.values()].filter(v => new Set(v.map(x => x.provider)).size >= 2).map(v => ({ key: v[0].norm_key, service: v[0].service, region: v[0].region, currency: v[0].currency, verified: !!(v[0].region && v[0].currency), offers: v.sort((a, b) => Number(toUnits(a.cost_usd) - toUnits(b.cost_usd))) }));
}

// ---------- price preview: SAME formula as SQL sell_price: round(cost*(1+pct/100)+fixed, 2), half away from zero ----------
export function sellPreview(cost: string, percent: string, fixed: string): string {
  const num = /^\d{1,5}(\.\d{1,2})?$/; if (!num.test(percent) || !num.test(fixed)) throw new HttpError(400, "bad_input");
  const c = toUnits(cost); const p100 = BigInt(Math.round(Number(percent) * 100)); const f100 = BigInt(Math.round(Number(fixed) * 100));
  const scaled = c * (10000n + p100) + f100 * 1_000_000n; // 1e-8 USD
  const cents = (scaled + 500_000n) / 1_000_000n; // half-up to cents
  return fromUnits(cents * 100n).slice(0, -2);
}
const lyd = (usd: string, rate: number) => (rate > 0 ? Math.round(Number(usd) * rate * 100) / 100 : null);
async function defaultRate(e: Env) { const [r] = await sb<any[]>(e, "app_settings?key=eq.rate_default&select=value").catch(() => []); const n = Number(r?.value); return Number.isFinite(n) && n > 0 ? n : 0; }

// ---------- provider sync ----------
const upsert = (e: Env, rows: unknown[]) => rows.length ? sb(e, "provider_offers?on_conflict=provider,kind,group_id,ext_id", { method: "POST", prefer: "resolution=merge-duplicates", body: JSON.stringify(rows) }) : Promise.resolve();
async function retire(e: Env, provider: string, kind: string, group: string, seen: string[]) { // offers the provider no longer lists are unavailable (never deleted: published products may point at them)
  const have = await sb<any[]>(e, `provider_offers?provider=eq.${provider}&kind=eq.${kind}&group_id=eq.${encodeURIComponent(group)}&select=ext_id&limit=2000`);
  const gone = have.map(r => r.ext_id).filter(id => !seen.includes(id));
  for (const id of gone) await sb(e, `provider_offers?provider=eq.${provider}&kind=eq.${kind}&group_id=eq.${encodeURIComponent(group)}&ext_id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ available: false, synced_at: new Date().toISOString() }) });
}
export async function syncRscGroup(e: Env, service: string, group: string, groupName: string | null, f: F = fetch) {
  if (!(RSC_SERVICES as readonly string[]).includes(service) || !SAFE.test(group)) throw new HttpError(400, "bad_input");
  let m; try { m = fieldMap(e, service); } catch (x) { throw toHttp(x); }
  let j: any; try { j = await rscFetch(e, RSC_PATH[service](group), {}, f); } catch (x) { throw toHttp(x); }
  let defs = null; try { defs = service === "top_ups" ? fieldDefs(j, m) : null; } catch (x) { throw toHttp(x); }
  if (!groupName) { const [c] = await sb<any[]>(e, `shop_categories?service=eq.${service}&category_id=eq.${encodeURIComponent(group)}&select=name`).catch(() => []); groupName = c?.name ?? group; }
  const now = new Date().toISOString(); const rows: any[] = [];
  for (const o of listOf(j, m.list).slice(0, 400)) {
    if (!o || o[m.id] == null || o[m.price] == null) continue; let cost: string; try { cost = parseUsd4(o[m.price]); } catch { continue; }
    const name = String(o[m.name || "name"] ?? o.name ?? o[m.id]); const n = normalizeOffer(groupName!, name); const stock = m.stock && o[m.stock] != null ? Number(o[m.stock]) : null;
    rows.push({ provider: "resellcodes", kind: service, service, group_id: group, ext_id: String(o[m.id]), group_name: groupName, name, cost_usd: cost, stock, min_qty: m.min && o[m.min] != null ? Number(o[m.min]) : null, max_qty: m.max && o[m.max] != null ? Number(o[m.max]) : null, available: stock == null || stock > 0, meta: defs ? { fields: defs } : {}, norm_key: n.key, region: n.region, currency: n.currency, synced_at: now });
  }
  if (listOf(j, m.list).length && !rows.length) throw new HttpError(502, "unexpected_provider_shape");
  await upsert(e, rows); await retire(e, "resellcodes", service, group, rows.map(r => r.ext_id)); return { count: rows.length };
}
/** Bulk Epin product search. Needs map keys products_list/product_id/product_name (owner-confirmed from the raw responses). */
export async function bulkGroups(e: Env, kind: string, search: string, f: F = fetch) {
  if (!(BULK_CATALOG_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, "bad_kind");
  let m; try { m = beMap(e, kind); } catch (x) { throw toHttp(x); } const x: any = m; if (!x.products_list || !x.product_id || !x.product_name) throw new HttpError(501, "provider_mapping_unconfirmed");
  let j: any; try { j = await beFetch(e, "/products", { query: { kind, search: search.slice(0, 60), limit: 50 } }, f); } catch (z) { throw toHttp(z); }
  const list = getPath(j, x.products_list); if (!Array.isArray(list)) throw new HttpError(502, "unexpected_provider_shape");
  return list.filter((p: any) => p?.[x.product_id] != null).map((p: any) => ({ id: String(p[x.product_id]), name: String(p[x.product_name] ?? p[x.product_id]) }));
}
/** Bulk Epin offers of one product. Map must also say which ORDER parameter names the group/offer ids use (order_group/order_offer): the docs do not link /products ids to order fields, so this is owner-confirmed, never assumed. */
export async function syncBulkGroup(e: Env, kind: string, group: string, groupName: string | null, f: F = fetch) {
  if (!(BULK_CATALOG_KINDS as readonly string[]).includes(kind) || !SAFE.test(group)) throw new HttpError(400, "bad_input");
  let m; try { m = beMap(e, kind); } catch (x) { throw toHttp(x); } const x: any = m; if (!x.order_group || !x.order_offer) throw new HttpError(501, "provider_mapping_unconfirmed");
  let j: any; try { j = await beFetch(e, "/offers", { query: { kind, id: group } }, f); } catch (z) { throw toHttp(z); }
  const list = getPath(j, m.offers_list); if (!Array.isArray(list)) throw new HttpError(502, "unexpected_provider_shape");
  const now = new Date().toISOString(); const rows: any[] = [];
  for (const o of list.slice(0, 400)) {
    if (!o || o[m.offer_id] == null || o[m.offer_price] == null) continue; let cost: string; try { cost = parseCost(o[m.offer_price]); } catch { continue; }
    const name = String(m.offer_name ? o[m.offer_name] ?? o[m.offer_id] : o[m.offer_id]); const n = normalizeOffer(groupName ?? group, name); const stock = m.offer_stock && o[m.offer_stock] != null ? Number(o[m.offer_stock]) : null;
    rows.push({ provider: "bulkepin", kind, service: KIND_SERVICE[kind as keyof typeof KIND_SERVICE], group_id: group, ext_id: String(o[m.offer_id]), group_name: groupName ?? group, name, cost_usd: cost, stock, available: stock == null || stock > 0, meta: { order: { [x.order_group]: group, [x.order_offer]: String(o[m.offer_id]) } }, norm_key: n.key, region: n.region, currency: n.currency, synced_at: now });
  }
  if (list.length && !rows.length) throw new HttpError(502, "unexpected_provider_shape");
  await upsert(e, rows); await retire(e, "bulkepin", kind, group, rows.map(r => r.ext_id)); return { count: rows.length };
}
/** Periodic refresh (cron): re-sync the oldest cached groups, a few per tick, so provider rate limits (RSC 30/min, Bulk Epin 60/min) are never stressed. */
export async function refreshStale(e: Env, f: F = fetch, max = 3, olderMs = 30 * 60_000) {
  const rows = await sb<any[]>(e, "provider_offers?select=provider,kind,group_id,group_name,synced_at&order=synced_at.asc&limit=300");
  const seen = new Set<string>(); const todo: any[] = []; const cut = Date.now() - olderMs;
  for (const r of rows) { const k = `${r.provider}|${r.kind}|${r.group_id}`; if (seen.has(k)) continue; seen.add(k); if (new Date(r.synced_at).getTime() < cut) todo.push(r); if (todo.length >= max) break; }
  let ok = 0; for (const g of todo) { try { if (g.provider === "resellcodes") await syncRscGroup(e, g.kind, g.group_id, g.group_name, f); else await syncBulkGroup(e, g.kind, g.group_id, g.group_name, f); ok++; } catch (x) { console.error("refresh", g.provider, g.group_id, (x as Error).message); } }
  return ok;
}

// ---------- publish ----------
type Ref = { provider: "resellcodes" | "bulkepin"; kind: string; group_id: string; ext_id: string };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
async function loadRefs(e: Env, refs: Ref[]) {
  const out: any[] = [];
  for (const r of refs) { const [o] = await sb<any[]>(e, `provider_offers?provider=eq.${r.provider}&kind=eq.${encodeURIComponent(r.kind)}&group_id=eq.${encodeURIComponent(r.group_id)}&ext_id=eq.${encodeURIComponent(r.ext_id)}&select=*`); if (!o) throw new HttpError(400, "offer_not_synced"); out.push(o); }
  return out;
}
function offerRef(o: any): OfferRef {
  if (o.provider === "resellcodes") return { provider: "resellcodes", service: o.kind, input: o.kind === "gift_cards" ? { category_id: o.group_id, card_id: o.ext_id } : o.kind === "top_ups" ? { category_id: o.group_id, offer_id: o.ext_id } : { game_id: o.group_id, key_id: o.ext_id } } as OfferRef;
  return { provider: "bulkepin", kind: o.kind, input: o.meta?.order || {} } as OfferRef;
}
export async function publishProduct(e: Env, u: User, b: any) {
  const name = String(b?.name || "").trim().slice(0, 120); if (name.length < 2) throw new HttpError(400, "bad_input");
  const num = /^\d{1,5}(\.\d{1,2})?$/; const percent = String(b?.percent ?? "0"), fixed = String(b?.fixed_usd ?? "0"); if (!num.test(percent) || !num.test(fixed)) throw new HttpError(400, "bad_input");
  let offers: OfferRef[] = []; let service: string; let fields: ProductMap["fields"];
  if (b?.template) { // parametric kinds (Telegram Stars/Premium, Steam top-up): no catalog, the live quote decides the cost
    if (!(PARAMETRIC as readonly string[]).includes(b.template)) throw new HttpError(400, "bad_template");
    offers = [{ provider: "bulkepin", kind: b.template, input: {} }]; service = KIND_SERVICE[b.template as keyof typeof KIND_SERVICE];
  } else {
    const refs: Ref[] = Array.isArray(b?.offers) ? b.offers : []; if (!refs.length || refs.length > 6) throw new HttpError(400, "bad_offers");
    const rows = await loadRefs(e, refs.map(r => ({ provider: r.provider, kind: String(r.kind), group_id: String(r.group_id), ext_id: String(r.ext_id) })));
    service = rows[0].service; if (rows.some(r => r.service !== service)) throw new HttpError(400, "mixed_services");
    const fs = rows.map(r => (r.meta?.fields as any[] | undefined)?.map(x => x.key).sort().join(",") ?? ""); // customer data must be identical across the offers being merged
    if (new Set(fs).size > 1) throw new HttpError(400, "fields_mismatch");
    if (rows[0].meta?.fields?.length) fields = rows[0].meta.fields;
    offers = rows.map(offerRef); if (offers.some(o => !Object.keys(o.input).length)) throw new HttpError(501, "provider_mapping_unconfirmed");
  }
  const id = String(b?.id || "").trim() || slug(name) || "p-" + Date.now().toString(36); if (!/^[a-z0-9_-]{3,60}$/.test(id)) throw new HttpError(400, "bad_input");
  const all: Record<string, ProductMap> = ((await sb<any[]>(e, "app_settings?key=eq.product_map&select=value"))[0]?.value) ?? {};
  if (all[id] && !b?.update) throw new HttpError(409, "id_exists");
  all[id] = { name, service, mode: "auto", offers, enabled: b?.enabled !== false, catalog: true, ...(fields ? { fields } : {}) };
  // By default, unified products inherit the global margin. An explicit per-product override is opt-in.
  if (b?.use_global !== true) await sb(e, "pricing_rules?on_conflict=scope,scope_key", { method: "POST", prefer: "resolution=merge-duplicates", body: JSON.stringify([{ scope: "product", scope_key: `routed:${id}`, percent: Number(percent), fixed_usd: Number(fixed) }]) });
  await sb(e, "app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates", body: JSON.stringify({ key: "product_map", value: all }) });
  await audit(e, u.id, "unified.publish", id, { providers: offers.map(o => o.provider), percent, fixed_usd: fixed }); return json({ ok: true, id });
}

// ---------- admin endpoints ----------
export async function adminUnified(e: Env, u: User, req: Request, path: string, f: F = fetch): Promise<Response | null> {
  if (!path.startsWith("admin/unified/")) return null; const url = new URL(req.url); const act = path.slice("admin/unified/".length);
  await requireAdmin(e, u, "pricing");
  if (act === "groups" && req.method === "GET") { // step 1: find provider categories/products to bring into the catalog
    const provider = url.searchParams.get("provider"), q = (url.searchParams.get("q") || "").trim().slice(0, 60), kind = url.searchParams.get("kind") || "";
    const synced = await sb<any[]>(e, "provider_offers?select=provider,kind,group_id,synced_at&limit=5000"); const have = new Map(synced.map(r => [`${r.provider}|${r.kind}|${r.group_id}`, r.synced_at]));
    if (provider === "resellcodes") {
      if (!(RSC_SERVICES as readonly string[]).includes(kind)) throw new HttpError(400, "bad_kind");
      const rows = await sb<any[]>(e, `shop_categories?service=eq.${kind}${q ? `&name=ilike.*${encodeURIComponent(q)}*` : ""}&select=category_id,name,parent_id&order=name.asc&limit=60`);
      return json({ groups: rows.map(r => ({ id: r.category_id, name: r.name, parent_id: r.parent_id ?? null, synced_at: have.get(`resellcodes|${kind}|${r.category_id}`) ?? null })) });
    }
    if (provider === "bulkepin") return json({ groups: (await bulkGroups(e, kind, q, f)).map(g => ({ ...g, synced_at: have.get(`bulkepin|${kind}|${g.id}`) ?? null })) });
    throw new HttpError(400, "bad_provider");
  }
  if (act === "sync" && req.method === "POST") { // step 1b: fetch the offers of one group now
    const b: any = await req.json(); const name = b.name ? String(b.name).slice(0, 120) : null;
    const r = b.provider === "resellcodes" ? await syncRscGroup(e, String(b.kind), String(b.group_id), name, f) : b.provider === "bulkepin" ? await syncBulkGroup(e, String(b.kind), String(b.group_id), name, f) : (() => { throw new HttpError(400, "bad_provider"); })();
    await audit(e, u.id, "unified.sync", `${b.provider}:${b.kind}:${b.group_id}`, r); return json({ ok: true, ...r });
  }
  if (act === "offers" && req.method === "GET") { // step 2: look at what was synced + suggested matches
    const q = (url.searchParams.get("q") || "").trim().slice(0, 60); const prov = url.searchParams.get("provider");
    let qs = "provider_offers?select=provider,kind,service,group_id,ext_id,group_name,name,cost_usd,stock,available,norm_key,region,currency,synced_at,meta&order=group_name.asc,name.asc&limit=600";
    if (q) qs += `&or=(name.ilike.*${encodeURIComponent(q)}*,group_name.ilike.*${encodeURIComponent(q)}*)`; if (prov === "resellcodes" || prov === "bulkepin") qs += `&provider=eq.${prov}`;
    const rows = await sb<any[]>(e, qs); const rate = await defaultRate(e);
    return json({ rate, offers: rows.map(({ meta, ...r }) => ({ ...r, has_fields: !!meta?.fields?.length })), suggestions: suggestMatches(rows) });
  }
  if (act === "preview" && req.method === "POST") { // step 3: margin -> USD and LYD, before anything is saved
    const b: any = await req.json(); const rows = await loadRefs(e, Array.isArray(b.offers) ? b.offers.slice(0, 6) : []); const rate = await defaultRate(e);
    const priced = rows.map(r => { const usd = sellPreview(r.cost_usd, String(b.percent ?? "0"), String(b.fixed_usd ?? "0")); return { provider: r.provider, cost_usd: r.cost_usd, sell_usd: usd, sell_lyd: lyd(usd, rate), available: r.available }; });
    const live = priced.filter(p => p.available); const best = (live.length ? live : priced).sort((a, c) => Number(toUnits(a.cost_usd) - toUnits(c.cost_usd)))[0];
    return json({ rate, offers: priced, customer_price_usd: best?.sell_usd ?? null, customer_price_lyd: best?.sell_lyd ?? null, profit_usd: best ? fromUnits(toUnits(best.sell_usd) - toUnits(best.cost_usd)) : null });
  }
  if (act === "publish" && req.method === "POST") return publishProduct(e, u, await req.json());
  if (act === "products" && req.method === "GET") { // step 4: manage what is published
    const all: Record<string, ProductMap> = ((await sb<any[]>(e, "app_settings?key=eq.product_map&select=value"))[0]?.value) ?? {};
    const rules = await sb<any[]>(e, "pricing_rules?scope=eq.product&scope_key=like.routed:*&select=scope_key,percent,fixed_usd"); const rate = await defaultRate(e);
    const cached = await sb<any[]>(e, "provider_offers?select=provider,kind,group_id,ext_id,cost_usd,available&limit=5000");
    return json({ rate, items: Object.entries(all).map(([id, p]) => { const r = rules.find(x => x.scope_key === `routed:${id}`); const costs = p.offers.map(o => { const k = o.provider === "resellcodes" ? o.input : o.input; const c = cached.find(x => x.provider === o.provider && x.kind === ((o as any).service ?? (o as any).kind) && Object.values(k).includes(x.ext_id) && Object.values(k).includes(x.group_id)); return c ? { provider: o.provider, cost_usd: c.cost_usd, available: c.available } : { provider: o.provider, cost_usd: null, available: null }; });
      return { id, name: p.name, service: p.service, mode: p.mode || "auto", provider: p.provider ?? null, enabled: p.enabled !== false, catalog: !!p.catalog, percent: r ? Number(r.percent) : null, fixed_usd: r ? Number(r.fixed_usd) : null, offers: costs }; }) });
  }
  if (act === "product" && req.method === "POST") { // enable/disable, routing mode, margin
    const b: any = await req.json(); const id = String(b?.id || ""); if (!/^[a-z0-9_-]{3,60}$/.test(id)) throw new HttpError(400, "bad_input");
    const all: Record<string, ProductMap> = ((await sb<any[]>(e, "app_settings?key=eq.product_map&select=value"))[0]?.value) ?? {}; const p = all[id]; if (!p) throw new HttpError(404, "product_not_found");
    if (b.enabled !== undefined) p.enabled = !!b.enabled; if (b.name) p.name = String(b.name).trim().slice(0, 120);
    if (b.mode !== undefined) { if (!["auto", "pinned", "manual", "disabled"].includes(b.mode)) throw new HttpError(400, "bad_mode"); p.mode = b.mode; if (b.mode === "pinned" || b.mode === "manual") { if (!p.offers.some(o => o.provider === b.provider)) throw new HttpError(400, "target_provider_not_in_offers"); p.provider = b.provider; } else delete p.provider; }
    await sb(e, "app_settings?on_conflict=key", { method: "POST", prefer: "resolution=merge-duplicates", body: JSON.stringify({ key: "product_map", value: all }) });
    if (b.percent !== undefined || b.fixed_usd !== undefined) { const num = /^\d{1,5}(\.\d{1,2})?$/; const pc = String(b.percent ?? "0"), fx = String(b.fixed_usd ?? "0"); if (!num.test(pc) || !num.test(fx)) throw new HttpError(400, "bad_input"); await sb(e, "pricing_rules?on_conflict=scope,scope_key", { method: "POST", prefer: "resolution=merge-duplicates", body: JSON.stringify([{ scope: "product", scope_key: `routed:${id}`, percent: Number(pc), fixed_usd: Number(fx) }]) }); }
    await audit(e, u.id, "unified.update", id, { enabled: b.enabled, mode: b.mode, percent: b.percent, fixed_usd: b.fixed_usd }); return json({ ok: true });
  }
  if (act === "refresh" && req.method === "POST") return json({ refreshed: await refreshStale(e, f, 6, 0) }); // "update now" button
  return null;
}
