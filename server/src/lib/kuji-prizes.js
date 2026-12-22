import { z } from 'zod';

// A kuji's prize list: [{ tier, name }], stored as JSON. Results and extra prizes are picked from it.
export const prizeList = z.array(z.object({ tier: z.string().trim().min(1).max(30), name: z.string().trim().min(1).max(120) })).max(200);

export function parsePrizes(text) {
  try { const v = JSON.parse(text || '[]'); return Array.isArray(v) ? v.filter((p) => p && p.tier && p.name) : []; } catch { return []; }
}
// tiers (a comma list, max 200 chars): the ones already there, then any new tier from the prizes, in order
export function tiersFrom(existing, prizes) {
  const seen = new Set(); const out = [];
  for (const t of [...(existing || []), ...((prizes || []).map((p) => p.tier))]) { const k = t.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(t); } }
  let r = ''; for (const t of out) { const n = r ? `${r}, ${t}` : t; if (n.length > 200) break; r = n; }
  return r;
}
