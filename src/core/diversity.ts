/**
 * Opt-in near-duplicate collapse (#111). Walks the ranked list in order: a result whose best chunk is at least `threshold` cosine
 * to an already kept result's folds into that result's `also_in`, and the kept result keeps its position and score. A result only
 * folds into a kept result (never into one that was itself folded), so an answer is never dropped: it stays reachable through
 * `also_in`. Greedy in rank order, so the first n kept results do not depend on how long the list is (#107).
 */
export function collapseNearDuplicates<T extends { path: string; also_in?: string[] }>(
  ranked: T[], cosine: (a: string, b: string) => number, threshold: number
): T[] {
  const kept: T[] = [];
  for (const r of ranked) {
    const owner = kept.find((k) => cosine(k.path, r.path) >= threshold);
    if (owner) owner.also_in = [...(owner.also_in ?? []), r.path, ...(r.also_in ?? [])];
    else kept.push({ ...r });
  }
  return kept;
}
