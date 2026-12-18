// Swap suggestions from Matching (scripts/swap-store.mjs) carried to the resume builder in its link (?swap=...).
// The link names bank bullets only (role, the bullet to replace, the bullet and wording to add); the builder takes the
// new wording from its own bank options, so nothing typed into a URL can reach a resume. Applying fills the draft only:
// you still check the preview and press Save.

export interface SwapRef { role: string; drop: string; add: string; facet: string | null }
export interface SwapSuggestion { role: string; label: string; drop: { ac_id: string; facet: string | null; text: string }; add: { ac_id: string; facet: string | null; text: string }; closes: string[] }
interface Bullet { ac_id: string; facet: string | null; text: string; custom?: boolean }
interface SectionLike { role: string; bullets: Bullet[] }

const SAFE = /^[A-Za-z0-9._:-]+$/;

export function encodeSwaps(swaps: SwapSuggestion[]): string {
  return swaps.map((s) => [s.role, s.drop.ac_id, s.add.ac_id, s.add.facet ?? ""].join("~")).join(",");
}

export function decodeSwaps(raw: string | null): SwapRef[] {
  if (!raw) return [];
  return raw.split(",").slice(0, 4).map((part) => part.split("~")).filter((p) => p.length === 4 && p.slice(0, 3).every((x) => SAFE.test(x)) && (!p[3] || SAFE.test(p[3])))
    .map(([role, drop, add, facet]) => ({ role, drop, add, facet: facet || null }));
}

/** The sections with each swap applied that still fits this resume; `skipped` counts the ones that no longer do. */
export function applySwaps<S extends SectionLike>(sections: S[], options: Record<string, Bullet[]>, refs: SwapRef[]): { sections: S[]; applied: number; skipped: number } {
  const next = sections.map((s) => ({ ...s, bullets: s.bullets.map((b) => ({ ...b })) }));
  let applied = 0, skipped = 0;
  for (const r of refs) {
    const section = next.find((s) => s.role === r.role);
    const at = section ? section.bullets.findIndex((b) => b.ac_id === r.drop) : -1;
    const wording = (options[r.role] ?? []).find((o) => o.ac_id === r.add && (o.facet ?? null) === r.facet);
    const already = next.some((s) => s.bullets.some((b) => b.ac_id === r.add));
    if (!section || at < 0 || !wording || already) { skipped++; continue; }
    section.bullets[at] = { ac_id: wording.ac_id, facet: wording.facet ?? null, text: wording.text };
    applied++;
  }
  return { sections: next, applied, skipped };
}
