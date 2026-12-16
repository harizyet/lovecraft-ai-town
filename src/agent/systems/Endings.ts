// How a village ends. A *milestone* is something that happened in the story and the village carries on
// (the Entity manifests, a cult falls). A *terminal outcome* closes the run. This file decides which is
// which from a plain reading of the world, with no dependence on the renderer, so it can be run headless.
// The numbers are design guesses, not balanced values.

export type OutcomeClass =
  | 'religious_domination' // every surviving resident belongs to a cosmic cult
  | 'societal_collapse' // order has ceased: the village is a remnant, though not yet empty
  | 'extinction' // no one is left alive
  | 'cult_dissolution' // the cosmic cults are gone (Cosmic Entity mode)
  | 'investigator_victory' // ... and an investigator did it (Cosmic Entity mode)

export type Milestone = 'entity_manifested' | 'entity_withdrawn' | 'cult_fallen'

// The Church of Christ is not a cosmic cult. Once its priest refounds it under a hidden name it is one.
export const isCosmicCult = (cult: { id: string; name: string } | undefined): boolean =>
  Boolean(cult) && !(cult!.id.startsWith('cult_christian_') && cult!.name === 'The Church of Christ')

export interface WorldReading {
  mode: 'simulator' | 'entity' | 'investigator'
  now: number // game minutes
  residents: number // living villagers (not the Entity, not visitors)
  peakResidents: number
  cosmicCultists: number
  peakCosmicCultists: number
  closedBuildings: number // roofed buildings still standing
  entityPresent: boolean
  summonPending: boolean // a finished ritual is waiting to be used
  investigatorCredit: boolean // an investigator has confirmed, burned or killed
  collapseSince: number | null
  dissolvedSince: number | null
}

export interface Outcome { class: OutcomeClass; kind: string; title: string }

export const COLLAPSE_HOLD_MINUTES = 360 // the state must last this long, so a passing shock is not the end
export const DISSOLUTION_HOLD_MINUTES = 60

// A remnant: most are dead, or about half are dead and nothing is left standing to shelter or govern them.
export function inCollapse(r: WorldReading): boolean {
  if (r.residents <= 0 || r.peakResidents <= 0) return false
  const left = r.residents / r.peakResidents
  return left <= 0.3 || (r.closedBuildings === 0 && left <= 0.6)
}

export function inDissolution(r: WorldReading): boolean {
  return r.mode === 'entity' && r.peakCosmicCultists >= 3 && r.cosmicCultists === 0 && !r.entityPresent && !r.summonPending
}

// The conditions that need holding for a while are tracked by the caller; this returns the new tracker state.
export function trackHolds(r: WorldReading): { collapseSince: number | null; dissolvedSince: number | null } {
  // while the Entity is here the village is being destroyed, not collapsing on its own: that is extinction's to call
  const collapsing = !r.entityPresent && inCollapse(r)
  return {
    collapseSince: collapsing ? r.collapseSince ?? r.now : null,
    dissolvedSince: inDissolution(r) ? r.dissolvedSince ?? r.now : null,
  }
}

export function classify(r: WorldReading): Outcome | null {
  if (r.collapseSince !== null && r.now - r.collapseSince >= COLLAPSE_HOLD_MINUTES) {
    return { class: 'societal_collapse', kind: 'societal_collapse', title: 'The Village Falls Apart' }
  }
  if (r.dissolvedSince !== null && r.now - r.dissolvedSince >= DISSOLUTION_HOLD_MINUTES) {
    return r.investigatorCredit
      ? { class: 'investigator_victory', kind: 'investigator_victory', title: 'The Work Is Done' }
      : { class: 'cult_dissolution', kind: 'cult_dissolution', title: 'The Faith Dies Out' }
  }
  return null
}
