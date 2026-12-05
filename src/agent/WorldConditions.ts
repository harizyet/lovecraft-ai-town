// Village-wide modifiers set by world events (famine, drought, plague...) and read by every
// villager's needs update. A single shared object: events write it, Agent.updateNeeds reads it.

export interface WorldConditionMods {
  hungerRate?: number // multiplies how fast hunger rises
  energyRate?: number // multiplies how fast energy falls
  foodRelief?: number // multiplies how much a meal helps
  regenMul?: number // multiplies passive regeneration
  drainPerHour?: number // HP lost per game hour by everyone
  sanityDrainPerHour?: number // sanity lost per game hour by everyone
}

export interface WorldConditionState {
  hungerRate: number
  energyRate: number
  foodRelief: number
  regenMul: number
  drainPerHour: number
  sanityDrainPerHour: number
  headline: string // shown to the villagers' prompts, empty when all is well
}

export const worldConditions: WorldConditionState = {
  hungerRate: 1,
  energyRate: 1,
  foodRelief: 1,
  regenMul: 1,
  drainPerHour: 0,
  sanityDrainPerHour: 0,
  headline: '',
}

export function resetWorldConditions(): void {
  worldConditions.hungerRate = 1
  worldConditions.energyRate = 1
  worldConditions.foodRelief = 1
  worldConditions.regenMul = 1
  worldConditions.drainPerHour = 0
  worldConditions.sanityDrainPerHour = 0
  worldConditions.headline = ''
}

// 1 game hour = 360,000 ms of simulation delta (1 game minute = 6,000 ms).
export const MS_PER_GAME_HOUR = 360_000
