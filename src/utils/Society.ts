import type { Ancestry, AgentState, Orientation, RomanceFlags, SocialAttitudes } from '@/types'

// The social fabric of a 1920s New England hill town: who loves whom, who disapproves, and who is looked
// on with suspicion for being unlike the neighbours. Prejudice is modelled as consequence, not as text: it
// shifts what people believe, how fast blame lands and what a scandal costs, and it is never voiced as a slur.

export const ANCESTRIES: { id: Ancestry; label: string; weight: number }[] = [
  { id: 'yankee', label: 'old Yankee stock', weight: 0.5 },
  { id: 'irish', label: 'Irish', weight: 0.13 },
  { id: 'french_canadian', label: 'French-Canadian', weight: 0.11 },
  { id: 'italian', label: 'Italian', weight: 0.08 },
  { id: 'black', label: 'Black', weight: 0.07 },
  { id: 'jewish', label: 'Jewish', weight: 0.06 },
  { id: 'native', label: 'Native', weight: 0.05 },
]

export const ancestryLabel = (a: Ancestry | undefined): string => ANCESTRIES.find((x) => x.id === a)?.label ?? 'of the village'

export function rollAncestry(): Ancestry {
  let r = Math.random()
  for (const a of ANCESTRIES) {
    r -= a.weight
    if (r <= 0) return a.id
  }
  return 'yankee'
}

export function rollOrientation(): Orientation {
  const r = Math.random()
  return r < 0.87 ? 'straight' : r < 0.95 ? 'same_sex' : 'both'
}

const between = (lo: number, hi: number): number => lo + Math.random() * (hi - lo)

export function rollAttitudes(ancestry: Ancestry): SocialAttitudes {
  // the established majority holds the town's mind on such things; newcomers' groups range more widely
  return ancestry === 'yankee'
    ? { propriety: between(0.25, 1), prejudice: between(0.15, 1) }
    : { propriety: between(0.15, 0.95), prejudice: between(0.05, 0.75) }
}

type Gendered = Pick<AgentState, 'gender' | 'orientation'>

// Whether `a` could be drawn to `b`.
export function isDrawnTo(a: Gendered, b: Pick<AgentState, 'gender'>): boolean {
  const same = (a.gender ?? 'male') === (b.gender ?? 'male')
  const o = a.orientation ?? 'straight'
  return o === 'both' || (o === 'same_sex' ? same : !same)
}

// The share of living villagers of this ancestry: the fewer there are, the more exposed they are.
export function exposureOf(ancestry: Ancestry | undefined, villagers: Pick<AgentState, 'ancestry'>[]): number {
  if (villagers.length === 0) return 0.5
  const share = villagers.filter((v) => (v.ancestry ?? 'yankee') === (ancestry ?? 'yankee')).length / villagers.length
  return Math.max(0, Math.min(1, 1 - share))
}

type Judge = Pick<AgentState, 'attitudes' | 'beliefSystem'>

export const proprietyOf = (j: Judge): number => {
  const base = j.attitudes?.propriety ?? 0.5
  const faith = j.beliefSystem?.religiousStance === 'believer' ? 0.15 : j.beliefSystem?.religiousStance === 'atheist' ? -0.15 : 0
  return Math.max(0, Math.min(1, base + faith))
}

export const prejudiceOf = (j: Judge): number => j.attitudes?.prejudice ?? 0.4

// How hard this villager judges a couple: 0 is indifferent or kind, 1 is scandalised.
export function condemnation(judge: Judge, flags: RomanceFlags, exposure: number): { level: number; reasons: string[] } {
  const reasons: string[] = []
  let level = 0
  if (flags.adultery) {
    level += 0.1 + 0.55 * proprietyOf(judge)
    reasons.push('a married person straying is a disgrace')
  }
  if (flags.sameSex) {
    level += 0.5 * proprietyOf(judge)
    reasons.push('you hold that two of one sex keeping company that way is improper')
  }
  if (flags.crossAncestry) {
    level += 0.5 * prejudiceOf(judge) * (0.6 + 0.4 * exposure)
    reasons.push('you disapprove of the match across the lines the town keeps')
  }
  return { level: Math.max(0, Math.min(1.2, level)), reasons }
}
