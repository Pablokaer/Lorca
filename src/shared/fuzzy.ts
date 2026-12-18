/**
 * Small subsequence fuzzy matcher for the quick-open file finder. Pure, so it is unit-tested.
 * Scores higher for consecutive matches, matches at word boundaries, and shorter targets.
 */
export function fuzzyScore(query: string, target: string): number {
  if (!query) return 1
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  let qi = 0
  let score = 0
  let streak = 0
  let prev = -1
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] !== q[qi]) continue
    streak = prev === ti - 1 ? streak + 1 : 0
    let point = 1 + streak * 2
    const before = ti === 0 ? '' : target[ti - 1]
    if (ti === 0 || before === '/' || before === '.' || before === '-' || before === '_') point += 3 // boundary
    score += point
    prev = ti
    qi++
  }
  if (qi < q.length) return 0 // not all query chars matched
  // Prefer shorter targets and matches nearer the basename.
  score += Math.max(0, 20 - target.length / 8)
  return score
}

export interface Ranked<T> {
  item: T
  score: number
}

/** Ranks items by fuzzy score against `query`, dropping non-matches, best first. */
export function fuzzyFilter<T>(query: string, items: T[], key: (t: T) => string, limit = 50): T[] {
  if (!query.trim()) return items.slice(0, limit)
  const ranked: Ranked<T>[] = []
  for (const item of items) {
    const score = fuzzyScore(query, key(item))
    if (score > 0) ranked.push({ item, score })
  }
  ranked.sort((a, b) => b.score - a.score)
  return ranked.slice(0, limit).map((r) => r.item)
}
