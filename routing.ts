// Smart Routing — PURE (no network, no DB): given live candidates for ONE internal product, decide who serves it.
// Modes: auto (best provider), pinned (force one), manual (admin-selected one), disabled (nobody). Default = hybrid: auto + admin overrides.
// The customer never sees provider, cost or routing; this module only returns data for the server.
import { cmpCost, toUnits } from "./providers.ts";

export type Candidate = { provider: string; cost: string; matched: boolean; available: boolean; ref?: unknown };
export type Health = "up" | "degraded" | "down";
export type RouteConfig = {
  mode?: "auto" | "pinned" | "manual" | "disabled"; provider?: string; // provider = target for pinned/manual
  disabledProviders?: string[]; health?: Record<string, Health>; reliability?: Record<string, number>; priority?: string[];
  minProfitUsd?: string; // optional floor on (sell - cost)
};
export type RouteResult = { chosen: Candidate | null; ranked: Candidate[]; reason: string };

const HEALTH_RANK: Record<Health, number> = { up: 0, degraded: 1, down: 2 };

export function rank(cands: Candidate[], cfg: RouteConfig = {}, sell?: (cost: string) => string): RouteResult {
  const mode = cfg.mode || "auto";
  if (mode === "disabled") return { chosen: null, ranked: [], reason: "product_disabled" };
  const off = new Set(cfg.disabledProviders || []);
  let pool = cands.filter(c => c.matched && c.available && !off.has(c.provider) && (cfg.health?.[c.provider] ?? "up") !== "down");
  if (mode === "pinned" || mode === "manual") { // strict: never silently fall to another provider
    pool = pool.filter(c => c.provider === cfg.provider);
    if (!pool.length) return { chosen: null, ranked: [], reason: "target_provider_unavailable" };
  }
  if (!pool.length) return { chosen: null, ranked: [], reason: "no_matching_available_offer" };
  if (cfg.minProfitUsd && sell) { // expected margin guard (sell price is computed by the DB pricing function, passed in)
    const floor = toUnits(cfg.minProfitUsd); const ok = pool.filter(c => toUnits(sell(c.cost)) - toUnits(c.cost) >= floor);
    if (!ok.length) return { chosen: null, ranked: [], reason: "below_min_profit" }; pool = ok;
  }
  const pri = cfg.priority || [];
  const ranked = [...pool].sort((a, b) =>
    cmpCost(a.cost, b.cost) // 1) real cost
    || HEALTH_RANK[cfg.health?.[a.provider] ?? "up"] - HEALTH_RANK[cfg.health?.[b.provider] ?? "up"] // 2) healthier
    || (cfg.reliability?.[b.provider] ?? 0.5) - (cfg.reliability?.[a.provider] ?? 0.5) // 3) more reliable
    || (pri.indexOf(a.provider) + 1 || 99) - (pri.indexOf(b.provider) + 1 || 99) // 4) admin priority
    || a.provider.localeCompare(b.provider));
  return { chosen: ranked[0], ranked, reason: mode === "auto" ? "best_cost" : mode };
}

/** A second provider may be tried ONLY when the first attempt is KNOWN not executed (4xx rejection) and the customer is refunded.
 *  Unknown outcome (5xx / timeout / unmapped response) => never fail over, never re-order: an admin reviews. */
export const mayFailover = (prev: { definite: boolean; refunded: boolean }) => prev.definite && prev.refunded;
