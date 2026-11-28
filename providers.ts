// Shared provider layer: errors, money (exact 4-decimal USD as integer units, never floats), constant-time compare, path helper.
// Each provider keeps its own auth/base URL/secret in its OWN file (bulkepin.ts, smspool.ts, rsc.ts) — nothing here knows any key.
export type ProviderId = "resellcodes" | "bulkepin" | "smspool";

export class ProviderError extends Error {
  status: number; type: string; retryAfter: number | null; definite: boolean; provider: string;
  constructor(provider: string, status: number, type: string, message = type, retryAfter: number | null = null) {
    super(message); this.provider = provider; this.status = status; this.type = type; this.retryAfter = retryAfter;
    this.definite = status >= 400 && status < 500; // 4xx = provider rejected, nothing executed. 5xx / network / timeout = outcome UNKNOWN (never retry elsewhere).
  }
}

// ---- money: provider USD strings up to 4 decimals -> BigInt units of 1e-4 (exact) ----
const USD4 = /^\d{1,9}(\.\d{1,4})?$/;
export function toUnits(v: unknown): bigint {
  const t = String(v ?? "").trim(); if (!USD4.test(t)) throw new ProviderError("local", 502, "bad_price", "provider_price_invalid");
  const [i, f = ""] = t.split("."); return BigInt(i) * 10000n + BigInt(f.padEnd(4, "0"));
}
export function fromUnits(u: bigint): string { const s = u.toString().padStart(5, "0"); return `${s.slice(0, -4)}.${s.slice(-4)}`; }
/** Strict positive provider price, kept as a string (Postgres numeric does the real arithmetic). */
export function parseCost(v: unknown): string { const u = toUnits(v); if (u <= 0n) throw new ProviderError("local", 502, "bad_price", "provider_price_invalid"); return fromUnits(u); }
export const cmpCost = (a: string, b: string) => { const x = toUnits(a), y = toUnits(b); return x < y ? -1 : x > y ? 1 : 0; };

export function safeEq(a: string, b: string) { // constant-time for equal lengths
  if (a.length !== b.length) return false; let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0;
}
/** "data.items" -> value; used because provider envelopes are owner-confirmed via *_FIELD_MAP, never guessed. */
export function getPath(o: any, p?: string): any { if (!p) return undefined; let c = o; for (const k of p.split(".")) { if (c == null) return undefined; c = c[k]; } return c; }
export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
