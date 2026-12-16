// How hard the Entity arrives. The Entity itself is beyond the village: it cannot be hurt, and nothing here
// changes that. What the village decides is how fully it can *manifest* -- how much of the world it breaks
// on arrival and how long it can hold itself there. Everything is derived from the state of the village at
// the moment of the summoning; the model never sets the magnitude. Pure functions, so the same numbers can be
// run outside the game (the thresholds below are design guesses, not balanced values).

export type SummoningTier = 'weak' | 'moderate' | 'strong' | 'overwhelming'

// What the village looked like when the Entity came; every figure runs 0 to 1.
export interface SummoningInputs {
  cultRatio: number // living cultists of the cosmic cults / living villagers
  participation: number // how many stood in the ritual (1 = seven or more)
  faith: number // mean faith of the living cultists
  corruption: number // how far the land has been corrupted
  shrine: number // 1 if the summoning cult's shrine stands, 0.5 if the rite was held without one
  sanity: number // mean sanity of the living villagers
}

export interface SummoningReading extends SummoningInputs {
  power: number
  tier: SummoningTier
  extent: number // share of the roofed buildings that fall
  lifetimeMinutes: number | null // how long it can hold itself here; null = until the village is gone
  panicRadius: number // tiles, within which everyone is broken by the sight of it
  dread: number // sanity every other villager loses when it comes
  mapCorruption: number // the floor the land's corruption is raised to
}

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n))

interface TierSpec { min: number; extent: number; lifetime: number | null; radius: number; dread: number; corruption: number }
const TIERS: Record<SummoningTier, TierSpec> = {
  weak: { min: 0, extent: 0.12, lifetime: 120, radius: 8, dread: 0, corruption: 0.15 },
  moderate: { min: 0.35, extent: 0.35, lifetime: 480, radius: 12, dread: 6, corruption: 0.4 },
  strong: { min: 0.6, extent: 0.75, lifetime: 1440, radius: 18, dread: 16, corruption: 0.7 },
  overwhelming: { min: 0.85, extent: 1.4, lifetime: null, radius: 999, dread: 30, corruption: 1 },
}

export const participationOf = (gathered: number): number => clamp01((gathered - 1) / 6)

export function readSummoning(i: SummoningInputs): SummoningReading {
  // the size of the cult and how well the rite was done set the strength
  const power = clamp01(0.55 * i.cultRatio + 0.45 * i.participation)
  const tier: SummoningTier = power >= TIERS.overwhelming.min ? 'overwhelming' : power >= TIERS.strong.min ? 'strong' : power >= TIERS.moderate.min ? 'moderate' : 'weak'
  const spec = TIERS[tier]
  // corrupted land breaks further; a weak hold on the faithful and a missing shrine shorten the stay
  const extent = clamp01(spec.extent * (0.6 + 0.8 * i.corruption))
  const lifetimeMinutes = spec.lifetime === null ? null : Math.round(spec.lifetime * (0.5 + i.faith) * (0.6 + 0.4 * i.shrine))
  // a village already near breaking takes the dread harder
  const dread = Math.round(spec.dread * (0.7 + 0.6 * (1 - i.sanity)))
  return { ...i, power, tier, extent, lifetimeMinutes, panicRadius: spec.radius, dread, mapCorruption: spec.corruption }
}
