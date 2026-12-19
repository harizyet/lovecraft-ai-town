import { calledByVillager } from '@/agent/systems/Strangers'
import { sanityLog } from '@/monitor/sanityLog'
import { isCultist } from '@/utils/Obsession'
import { rollAncestry, rollOrientation, rollAttitudes } from '@/utils/Society'
import { worldConditions, MS_PER_GAME_HOUR } from './WorldConditions'
import {
  AgentState,
  AgentNeeds,
  PersonalityTraits,
  AgentMemory,
  AgentRelationship,
  InventoryItem,
  EmotionalState,
  ActionType,
  Vector2,
  SimulationEvent,
  ConversationState,
  ConversationExchange,
  AgentBeliefSystem,
  PoliticalCampId,
  Job,
  ALL_JOBS,
  CultSchemePrimitive,
} from '@/types'
import { World } from '@/world/World'
import { SimulationManager } from '@/simulation/SimulationManager'
import { AStarPathfinder, isClosedBuilding } from '@/utils/AStarPathfinder'
import { FEMALE_FIRST_NAMES, Gender, inferGender, LAST_NAMES, MALE_FIRST_NAMES } from '@/utils/Gender'


export const JOBS: readonly Job[] = ALL_JOBS

export const JOB_BUILDINGS: Record<Job, string[]> = {
  Fisherman: ['pier'],
  Carpenter: ['carpenter_workshop'],
  Merchant: ['market'],
  'Constable': ['guardhouse', 'town_square'],
  Doctor: ['apothecary'],
  Selectman: ['manor'],
  Innkeeper: ['tavern'],
  Farmer: ['farm'],
  Priest: ['church'],
}

const WEALTHY_JOBS = new Set(['Merchant', 'Selectman', 'Innkeeper'])
const MODEST_JOBS = new Set(['Farmer', 'Carpenter'])

// Cult Scheme affordances (Phase 1): what a leader's vocation lets them
// covertly do for their cult, and the engine-controlled ceilings on how
// powerful that can be. The LLM only ever picks primitive + risk (see
// CultSystem.maybeProposeCultScheme / PromptBuilder.buildCultSchemePrompt);
// everything here is read exclusively by the engine.
export interface JobSchemeAffordance {
  buildingTypes: string[]
  allowedPrimitives: CultSchemePrimitive[]
  // 0-30: how much raw mechanical leverage this vocation grants, fed into
  // CultSystem.computeSchemeIntensity.
  baseJobPower: number
  // Outer ceiling on a relic_exposure scheme's severity; 0 means the
  // primitive is unavailable regardless of allowedPrimitives.
  maxRelicSeverity: number
  // Whether this job's relic can carry actual sanity-risk forbidden lore,
  // independent of severity -- a merchant's trinket never can.
  allowsForbiddenKnowledge: boolean
}

// Complete Record, not Partial -- every Job has a row, even ones that only
// allow conversion_influence today, so a JOB_AFFORDANCES[job] lookup is
// always defined once `job` has been narrowed to `Job`.
export const JOB_AFFORDANCES: Record<Job, JobSchemeAffordance> = {
  Farmer: { buildingTypes: ['farm'], allowedPrimitives: ['relic_exposure', 'conversion_influence'], baseJobPower: 22, maxRelicSeverity: 70, allowsForbiddenKnowledge: true },
  Carpenter: { buildingTypes: ['carpenter_workshop'], allowedPrimitives: ['relic_exposure', 'conversion_influence'], baseJobPower: 16, maxRelicSeverity: 55, allowsForbiddenKnowledge: true },
  Merchant: { buildingTypes: ['market'], allowedPrimitives: ['relic_exposure', 'conversion_influence'], baseJobPower: 10, maxRelicSeverity: 35, allowsForbiddenKnowledge: false },
  // Phase 2: the remaining 6 jobs, widened in place per the comment above --
  // no restructuring needed, the whole pipeline (validator, prompt builder,
  // execution) already reads this table generically.
  Fisherman: { buildingTypes: ['pier'], allowedPrimitives: ['relic_exposure', 'conversion_influence'], baseJobPower: 14, maxRelicSeverity: 50, allowsForbiddenKnowledge: true },
  // No natural covert object for a guard to plant -- conversion_influence
  // only, but with elevated baseJobPower: villagers can't easily refuse a
  // guard's attention the way they could a stranger's.
  'Constable': { buildingTypes: ['guardhouse', 'town_square'], allowedPrimitives: ['conversion_influence'], baseJobPower: 16, maxRelicSeverity: 0, allowsForbiddenKnowledge: false },
  Doctor: { buildingTypes: ['apothecary'], allowedPrimitives: ['relic_exposure', 'conversion_influence'], baseJobPower: 16, maxRelicSeverity: 45, allowsForbiddenKnowledge: true },
  Selectman: { buildingTypes: ['manor'], allowedPrimitives: ['relic_exposure', 'conversion_influence'], baseJobPower: 15, maxRelicSeverity: 40, allowsForbiddenKnowledge: true },
  Innkeeper: { buildingTypes: ['tavern'], allowedPrimitives: ['relic_exposure', 'conversion_influence'], baseJobPower: 12, maxRelicSeverity: 30, allowsForbiddenKnowledge: false },
  // Highest tier of the six -- religious authority is the most natural fit
  // for both primitives, echoing the existing priest_corrupted/
  // church_corrupted story beats.
  Priest: { buildingTypes: ['church'], allowedPrimitives: ['relic_exposure', 'conversion_influence'], baseJobPower: 20, maxRelicSeverity: 65, allowsForbiddenKnowledge: true },
}

const POLITICAL_CAMPS: Record<PoliticalCampId, { id: PoliticalCampId; name: string }> = {
  gentry: { id: 'gentry', name: 'The Gentry' },
  commons: { id: 'commons', name: 'The Commons' },
}

function randomBetween(min: number, max: number): number {
  return Math.random() * (max - min) + min
}

function randomInt(min: number, max: number): number {
  return Math.floor(randomBetween(min, max + 1))
}

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

export class Agent {
  public state: AgentState
  private world: World
  private pathfinder: AStarPathfinder
  private simManager: SimulationManager

  // A villager's name from their id (used to put names to spouses and sweethearts in prompts).
  public nameOf(id: string | undefined): string | undefined {
    return id ? this.simManager.getAgent(id)?.name : undefined
  }

  private moveSpeed: number
  private proximityRadius: number
  public conversations: Map<string, ConversationState>
  public getWorld(): World { return this.world }

  constructor(
    id: string,
    name: string,
    world: World,
    simManager: SimulationManager,
    assignedJob?: string
  ) {
    this.world = world
    this.simManager = simManager
    this.pathfinder = new AStarPathfinder(world)
    this.moveSpeed = 2.5
    this.proximityRadius = 4
    this.conversations = new Map()

    const personality = this.generatePersonality()
    const job = assignedJob ?? pickRandom(JOBS)
    const spawnPos = this.findSpawnPosition()
    const ancestry = rollAncestry()
    const religiousStance: AgentBeliefSystem['religiousStance'] = 'undecided'

    this.state = {
      id,
      name,
      gender: inferGender(name),
      ancestry,
      orientation: rollOrientation(),
      attitudes: rollAttitudes(ancestry),
      position: spawnPos,
      personality,
      needs: {
        hunger: 50 + randomInt(0, 30),
        energy: 70 + randomInt(0, 30),
        social: 40 + randomInt(0, 40),
      },
      health: 100,
      maxHealth: 100,
      inventory: [],
      alive: true,
      currentJob: job,
      memory: {
        recent: [],
        summary: '',
      },
      relationships: [],
      fears: [],
      grudges: [],
      alliances: [],
      reputation: 50,
      wealth: this.generateWealth(job),
      beliefSystem: {
        religiousStance,
        faith: Math.round(randomBetween(5, 20)),
        deities: [],
      },
      religiousStanceRevealed: true,
      cultRequests: [],
      cultAgendas: [],
      formerCults: [],
      cultEnemies: [],
      knownCultGroups: [],
      secretAffiliationKnowledge: [],
      emotionalState: EmotionalState.NEUTRAL,
      sanity: 100,
      forbiddenKnowledge: [],
      lastActionTime: 0,
      path: [],
      pathIndex: 0,
      activeConversationId: null,
      lastReasoning: '',
    }
  }

  private generateWealth(job: string): number {
    const base = WEALTHY_JOBS.has(job) ? [55, 100] : MODEST_JOBS.has(job) ? [10, 55] : [25, 80]
    return Math.round(randomBetween(base[0], base[1]))
  }

  private generatePersonality(): PersonalityTraits {
    return {
      aggression: randomBetween(0, 1),
      friendliness: randomBetween(0, 1),
      curiosity: randomBetween(0, 1),
      caution: randomBetween(0, 1),
      ambition: randomBetween(0, 1),
      creativity: randomBetween(0, 1),
    }
  }

  // A walkable tile inside a building, behind its front wall (the door is in the middle of it).
  public interiorSlot(b: { position: Vector2; size: Vector2 }, n: number): Vector2 | null {
    const tiles: Vector2[] = []
    for (let y = b.position.y; y < b.position.y + b.size.y - 1; y++) {
      for (let x = b.position.x; x < b.position.x + b.size.x; x++) {
        if (this.world.isWalkable(x, y)) tiles.push({ x, y })
      }
    }
    return tiles.length > 0 ? tiles[n % tiles.length] : null
  }

  private findSpawnPosition(): Vector2 {
    const buildings = Array.from(this.world.buildings.values())

    if (buildings.length > 0 && Math.random() > 0.3) {
      const building = pickRandom(buildings)
      const bx = building.position.x + 1
      const by = building.position.y + 1
      if (this.world.isWalkable(bx, by)) {
        return { x: bx, y: by }
      }
    }

    for (let attempt = 0; attempt < 100; attempt++) {
      const x = randomInt(2, this.world.width - 3)
      const y = randomInt(2, this.world.height - 3)
      if (this.world.isWalkable(x, y)) {
        return { x, y }
      }
    }

    return { x: 5, y: 5 }
  }

  public update(deltaMs: number, simTime: number): void {
    if (!this.state.alive) return

    this.updateNeeds(deltaMs)
    if (!this.isConversationActive()) {
      this.updateMovement(deltaMs, simTime)
    }
  }

  public isInsane(): boolean {
    // a cultist's conviction holds their mind together, however little of it is left
    return this.state.alive && !isCultist(this.state) && (this.state.sanity <= 20 || !!this.state.permanentInsanity)
  }

  public isObsessed(): boolean {
    return this.state.alive && !!this.state.obsession
  }

  private updateNeeds(deltaMs: number): void {
    if (this.state.demon) return // the Entity neither hungers, tires nor wants company
    const decayRate = 0.000015
    this.state.needs.hunger = Math.min(
      100,
      this.state.needs.hunger + deltaMs * decayRate * 0.8 * worldConditions.hungerRate
    )
    this.state.needs.energy = Math.max(
      0,
      this.state.needs.energy - deltaMs * decayRate * 0.5 * worldConditions.energyRate
    )
    // World events (see NarrativeSystem): a sickness or bitter cold wears at everyone, but never
    // takes a villager the last few points by itself; neglect and violence still do that.
    if (this.state.alive && !this.state.demon) {
      if (worldConditions.drainPerHour > 0) {
        this.state.health = Math.max(Math.min(this.state.health, 5), this.state.health - (deltaMs / MS_PER_GAME_HOUR) * worldConditions.drainPerHour)
      }
      if (worldConditions.sanityDrainPerHour > 0 && !this.state.permanentInsanity) {
        sanityLog.set(this.state, Math.max(Math.min(this.state.sanity, 25), this.state.sanity - (deltaMs / MS_PER_GAME_HOUR) * worldConditions.sanityDrainPerHour), 'hardship', 'The trouble gripping the village wears at them')
      }
    }
    this.state.needs.social = Math.max(
      0,
      this.state.needs.social - deltaMs * decayRate * 0.3
    )

    if (this.state.needs.hunger >= 100) {
      this.takeDamage(deltaMs * 0.000003, 'starvation')
    }
    if (this.state.needs.energy <= 0) {
      this.takeDamage(deltaMs * 0.000002, 'exhaustion')
    }
    // A fed, rested body slowly mends itself (about 1 HP per game hour), so minor wounds are
    // not permanent and hunger/exhaustion are the only things that wear a villager down.
    if (
      this.state.alive &&
      !this.state.demon &&
      this.state.needs.hunger < 60 &&
      this.state.needs.energy > 25
    ) {
      this.heal(deltaMs * 0.000003 * worldConditions.regenMul)
    }
  }

  private updateMovement(deltaMs: number, _simTime: number): void {
    if (this.state.path.length === 0 || this.state.pathIndex >= this.state.path.length) {
      return
    }

    const target = this.state.path[this.state.pathIndex]
    const dx = target.x - this.state.position.x
    const dy = target.y - this.state.position.y
    const dist = Math.sqrt(dx * dx + dy * dy)

    if (dist < 0.1) {
      this.state.position.x = target.x
      this.state.position.y = target.y
      this.state.pathIndex++
      return
    }

    const moveAmount = (this.moveSpeed * deltaMs) / 1000
    if (moveAmount >= dist) {
      this.state.position.x = target.x
      this.state.position.y = target.y
      this.state.pathIndex++
      return
    }
    const nx = dx / dist
    const ny = dy / dist

    this.state.position.x += nx * moveAmount
    this.state.position.y += ny * moveAmount
  }

  public moveTo(targetX: number, targetY: number): boolean {
    if (!this.state.alive) return false

    // The Entity needs no road: it goes straight at its quarry through walls, trees and water
    // (ReligionSystem.crushBuildingsUnder tears down whatever it walks through).
    if (this.state.demon) {
      const px = this.state.position.x
      const py = this.state.position.y
      const dist = Math.hypot(targetX - px, targetY - py)
      if (dist < 0.5) return false
      const stop = Math.max(0, dist - 1.5) / dist // halt within arm's reach rather than on top of them
      this.state.path = [{
        x: Math.min(this.world.width - 1, Math.max(0, px + (targetX - px) * stop)),
        y: Math.min(this.world.height - 1, Math.max(0, py + (targetY - py) * stop)),
      }]
      this.state.pathIndex = 0
      return true
    }

    const destination = this.resolveUnoccupiedDestination(Math.floor(targetX), Math.floor(targetY))
    // while the Entity is loose nobody goes indoors, however much they would like to
    this.pathfinder.outdoorsOnly = Boolean(this.state.demon) || this.simManager.getAgentsArray().some((a) => a.alive && a.demon)
    const from = { x: Math.round(this.state.position.x), y: Math.round(this.state.position.y) }
    let path = this.pathfinder.findPath(from, destination)
    // the free tile beside the one asked for may be on the far side of a wall: then go to the spot itself
    const exact = { x: Math.floor(targetX), y: Math.floor(targetY) }
    if (path.length === 0 && (Math.round(destination.x) !== exact.x || Math.round(destination.y) !== exact.y)) {
      path = this.pathfinder.findPath(from, exact)
    }

    if (path.length > 0) {
      // A* includes the rounded start tile. Keeping it can pull an agent that
      // is already between tiles backward whenever its route is refreshed.
      this.state.path = path.slice(1)
      this.state.pathIndex = 0
      return true
    }
    return false
  }

  // Many callers (conversation approach, court/policy gathering, investigation,
  // pursuit) send several agents toward the same coordinate, or toward another
  // agent's exact tile. Retarget onto the nearest free, walkable tile so
  // agents end up standing next to each other instead of stacked on top.
  // Reserving each other agent's in-flight path destination (not just their
  // current tile) is what makes several agents converging in the same tick
  // fan out around a shared rally point instead of all landing on it.
  private resolveUnoccupiedDestination(targetX: number, targetY: number): Vector2 {
    const tx = Math.round(targetX)
    const ty = Math.round(targetY)
    const occupied = new Set<string>()
    for (const other of this.simManager.getAgentsArray()) {
      if (!other.alive || other.id === this.state.id) continue
      occupied.add(`${Math.round(other.position.x)},${Math.round(other.position.y)}`)
      const destination = other.path[other.path.length - 1]
      if (destination) occupied.add(`${Math.round(destination.x)},${Math.round(destination.y)}`)
    }
    // a spot under a tree or a monument is no destination either: take the nearest open tile
    if (!occupied.has(`${tx},${ty}`) && this.world.isWalkable(tx, ty)) return { x: targetX, y: targetY }
    // whoever is indoors is met indoors, and nobody waits for someone outside by standing in a house
    const indoors = (x: number, y: number): string => {
      const building = this.world.getBuildingAt(x, y)
      return building && isClosedBuilding(building) ? building.id : ''
    }
    const wanted = indoors(tx, ty)

    for (let radius = 1; radius <= 6; radius++) {
      const candidates: Vector2[] = []
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue
          const cx = tx + dx
          const cy = ty + dy
          if (this.world.isWalkable(cx, cy) && !occupied.has(`${cx},${cy}`) && indoors(cx, cy) === wanted) {
            candidates.push({ x: cx, y: cy })
          }
        }
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => {
          const da = (a.x - tx) * (a.x - tx) + (a.y - ty) * (a.y - ty)
          const db = (b.x - tx) * (b.x - tx) + (b.y - ty) * (b.y - ty)
          return da - db
        })
        return candidates[0]
      }
    }
    return { x: targetX, y: targetY }
  }

  public getNearbyAgents(allAgents: Agent[]): Agent[] {
    return allAgents.filter(
      (other) =>
        other.state.id !== this.state.id &&
        other.state.alive &&
        this.distanceTo(other.state) <= this.proximityRadius
    )
  }

  public distanceTo(other: AgentState): number {
    const dx = this.state.position.x - other.position.x
    const dy = this.state.position.y - other.position.y
    return Math.sqrt(dx * dx + dy * dy)
  }

  public observeEvent(event: SimulationEvent): void {
    if (!this.state.alive) return

    const distance = this.getEventDistance(event)
    if (distance <= this.proximityRadius * 2) {
      this.addRecentMemory(event)
    }
  }

  private getEventDistance(event: SimulationEvent): number {
    const agentPos =
      event.agentId === this.state.id
        ? this.state.position
        : this.simManager.getAgent(event.agentId)?.position ?? { x: 0, y: 0 }

    const dx = this.state.position.x - agentPos.x
    const dy = this.state.position.y - agentPos.y
    return Math.sqrt(dx * dx + dy * dy)
  }

  public addRecentMemory(event: SimulationEvent): void {
    this.state.memory.recent.push(event)
    const maxRecent = 30
    if (this.state.memory.recent.length > maxRecent) {
      this.state.memory.recent.shift()
    }
  }

  public takeDamage(amount: number, attackerId: string, silent = false): boolean {
    if (!this.state.alive) return false
    if (this.state.demon) {
      // Lovecraftian lore: a bound demon cannot be slain by mortal combat, no matter who strikes it.
      return false
    }

    this.state.health -= amount
    const isNeedsDamage = attackerId === 'starvation' || attackerId === 'exhaustion'
    if (!isNeedsDamage) {
      this.state.emotionalState = EmotionalState.AFRAID
    }

    if (this.state.health <= 0) {
      this.state.health = 0
      this.state.alive = false
      this.state.path = []
      this.state.pathIndex = 0

      const deathEvent = {
        type: 'death' as const,
        agentId: this.state.id,
        actionType: ActionType.ATTACK,
        targetId: attackerId,
        outcome: 'agent_died',
        description: `${this.state.name} has been killed by ${attackerId}`,
        causationIds: [],
        worldStateDelta: { agentHealth: 0, agentAlive: false },
        observers: [],
      }
      // a killing by one villager of another is reported in full by AgentInteraction, with who saw it
      if (silent) return true
      const eventId = this.simManager.logEvent(deathEvent)
      this.addRecentMemory({ ...deathEvent, id: eventId, timestamp: this.simManager.getSimTime() })

      return true
    }

    return false
  }

  public heal(amount: number): void {
    if (!this.state.alive) return
    this.state.health = Math.min(this.state.maxHealth, this.state.health + amount)
  }

  public rest(): void {
    this.state.needs.energy = Math.min(100, this.state.needs.energy + 30)
    this.state.needs.hunger = Math.max(0, this.state.needs.hunger - 10)
    this.heal(5)
    this.state.emotionalState = EmotionalState.NEUTRAL
  }

  // `quality` below 1 is sleep away from home (a storm keeping them at work): energy comes back slower, the
  // body does not mend, and the broken rest wears on the mind.
  public sleep(deltaMs: number, quality = 1): void {
    if (!this.state.alive) return
    const recoveryRate = 0.0002
    this.state.needs.energy = Math.min(
      100,
      this.state.needs.energy + deltaMs * recoveryRate * quality
    )
    if (quality >= 1) this.heal(deltaMs * 0.000005)
    else if (!this.state.permanentInsanity) {
      sanityLog.set(this.state, Math.max(Math.min(this.state.sanity, 25), this.state.sanity - (deltaMs / MS_PER_GAME_HOUR) * 0.8), 'hardship', 'A broken night, sleeping rough')
    }
    this.state.emotionalState = this.state.needs.energy >= 90
      ? EmotionalState.NEUTRAL
      : EmotionalState.TIRED
  }

  public eat(cost = 10): void {
    this.state.needs.hunger = Math.max(0, this.state.needs.hunger - 40 * worldConditions.foodRelief)
    this.heal(10)
    this.state.wealth = Math.max(0, this.state.wealth - cost)
    this.state.emotionalState = EmotionalState.HAPPY
  }

  public socialize(): void {
    this.state.needs.social = Math.min(100, this.state.needs.social + 25)
    this.state.emotionalState = EmotionalState.HAPPY
  }

  public startConversation(partnerId: string, partnerName: string, topic: string): string {
    const convId = `conv_${this.state.id}_${partnerId}_${Date.now()}`
    const conv: ConversationState = {
      id: convId,
      participants: [this.state.id, partnerId],
      exchanges: [],
      topic,
      createdAt: this.simManager.getSimTime(),
      lastActiveAt: this.simManager.getSimTime(),
      maxTurns: 6,
    }
    this.conversations.set(convId, conv)
    this.state.activeConversationId = convId
    return convId
  }

  public getActiveConversation(): ConversationState | null {
    if (!this.state.activeConversationId) return null
    return this.conversations.get(this.state.activeConversationId) ?? null
  }

  public addConversationExchange(partnerId: string, partnerName: string, dialogue: string): void {
    const conv = this.getActiveConversation()
    if (!conv) return

    const exchange: ConversationExchange = {
      speakerId: partnerId,
      speakerName: partnerName,
      dialogue,
      timestamp: this.simManager.getSimTime(),
    }
    conv.exchanges.push(exchange)
    conv.lastActiveAt = this.simManager.getSimTime()

    if (conv.exchanges.length > 10) {
      conv.exchanges.shift()
    }
  }

  public closeActiveConversation(): void {
    if (!this.state.activeConversationId) return
    this.conversations.delete(this.state.activeConversationId)
    this.state.activeConversationId = null
  }

  public isConversationActive(): boolean {
    return this.state.activeConversationId !== null && this.conversations.has(this.state.activeConversationId)
  }

  public getConversationPartnerId(): string | null {
    const conv = this.getActiveConversation()
    if (!conv) return null
    return conv.participants.find((id) => id !== this.state.id) ?? null
  }

  public shouldCloseConversation(simTime: number): boolean {
    const conv = this.getActiveConversation()
    if (!conv) return false

    if (conv.exchanges.length >= conv.maxTurns) return true
    if (simTime - conv.lastActiveAt > 5 * 60_000) return true

    return false
  }

  public getObservations(allAgents: Agent[]): string {
    const nearby = this.getNearbyAgents(allAgents)
    const building = this.world.getBuildingAt(
      Math.round(this.state.position.x),
      Math.round(this.state.position.y)
    )

    let obs = `Time: ${this.simManager.getDayNight().hour}:${Math.floor(this.simManager.getDayNight().minute).toString().padStart(2, '0')}\n`
    obs += `Location: ${building?.name ?? 'Outside'}\n`
    const weather = this.simManager.getWeather()
    obs += `Weather: ${weather.condition}, ${weather.temperatureC}°C\n`
    if (!this.state.demon) obs += `Health: ${this.state.health}/${this.state.maxHealth}\n`
    if (this.state.creed?.belief) obs += `What you have privately come to believe: "${this.state.creed.belief}" You appease ${this.state.creed.power} by ${this.state.creed.practice} at ${this.state.creed.place}.\n`
    if (this.state.halfMemory) obs += `Something you half remember and have never understood: ${this.state.halfMemory}\n`
    if (worldConditions.headline) obs += `Village situation: ${worldConditions.headline}\n`

    if (nearby.length > 0) {
      obs += `Nearby agents: ${nearby.map((a) => calledByVillager(this, a, allAgents)).join(', ')}\n`
    }


    return obs
  }

  public static createAgentPool(
    count: number,
    world: World,
    simManager: SimulationManager
  ): Agent[] {
    const agents: Agent[] = []
    const usedNames = new Set<string>()

    // A village of women and men: somewhere between two in five and three in five are women.
    const shuffle = <T>(items: T[]): T[] => {
      const out = [...items]
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[out[i], out[j]] = [out[j], out[i]]
      }
      return out
    }
    const womenCount = count >= 4
      ? Math.max(2, Math.min(count - 2, Math.round(count * (0.4 + Math.random() * 0.2))))
      : Math.floor(count / 2)
    const genderPlan: Gender[] = shuffle(Array.from({ length: count }, (_, i) => (i < womenCount ? 'female' : 'male') as Gender))
    const maleNames = shuffle(MALE_FIRST_NAMES)
    const femaleNames = shuffle(FEMALE_FIRST_NAMES)
    const availableLastNames = shuffle(LAST_NAMES)
    const shuffledJobs = [...JOBS]
    for (let i = shuffledJobs.length - 1; i > 0; i--) {
      const swapIndex = Math.floor(Math.random() * (i + 1))
        ;[shuffledJobs[i], shuffledJobs[swapIndex]] = [shuffledJobs[swapIndex], shuffledJobs[i]]
    }

    const homes = Array.from(world.buildings.values()).filter(
      (b) => b.type === 'home'
    )

    for (let i = 0; i < count; i++) {
      const gender = genderPlan[i]
      const firstName = gender === 'female' ? femaleNames.pop()! : maleNames.pop()!
      const lastName = availableLastNames[i % availableLastNames.length]
      const name = `${firstName} ${lastName}`

      if (usedNames.has(name)) continue
      usedNames.add(name)

      const id = `agent_${i}`
      const assignedJob = shuffledJobs[i % shuffledJobs.length]
      const agent = new Agent(id, name, world, simManager, assignedJob)
      agent.state.gender = gender
      
      if (homes.length > 0) {
        const home = homes[i % homes.length]
        agent.state.homeId = home.id
        // A new village begins indoors: each villager starts inside their own home.
        const slot = agent.interiorSlot(home, Math.floor(i / homes.length))
        if (slot) {
          agent.state.position.x = slot.x
          agent.state.position.y = slot.y
        }
      }

      agents.push(agent)
      simManager.addAgent(agent.state)
    }

    if (agents.length > 0) {
      const initialAtheist = agents.reduce((lowestFaith, candidate) =>
        candidate.state.beliefSystem.faith < lowestFaith.state.beliefSystem.faith
          ? candidate
          : lowestFaith
      )
      initialAtheist.state.beliefSystem.religiousStance = 'atheist'
      initialAtheist.state.religiousStanceRevealed = false
      initialAtheist.state.beliefSystem.faith = Math.min(5, initialAtheist.state.beliefSystem.faith)
      initialAtheist.state.beliefSystem.deities = []
      initialAtheist.state.cultConversionProgress = {}
    }

    Agent.assignPoliticalCamps(agents, 0)

    return agents
  }

  /**
   * Splits agents into two political camps of roughly equal size, ranked by
   * wealth (wealthier half -> Gentry, poorer half -> Commons). Only agents
   * without an existing camp assignment are (re)placed, so restored saves
   * keep prior membership and only backfill agents missing one.
   */
  public static assignPoliticalCamps(agents: Agent[], atMinute: number): void {
    const unassigned = agents.filter((agent) => !agent.state.politicalCamp && !agent.state.demon)
    if (unassigned.length === 0) return

    const sorted = [...unassigned].sort((a, b) => b.state.wealth - a.state.wealth)
    const gentryCount = Math.ceil(sorted.length / 2)

    sorted.forEach((agent, index) => {
      const campId: PoliticalCampId = index < gentryCount ? 'gentry' : 'commons'
      agent.state.politicalCamp = { ...POLITICAL_CAMPS[campId], joinedAtMinute: atMinute }
    })
  }

  public static restore(
    state: AgentState,
    conversations: ConversationState[],
    world: World,
    simManager: SimulationManager
  ): Agent {
    const agent = new Agent(state.id, state.name, world, simManager, state.currentJob)
    state.beliefSystem.religiousStance ??= 'undecided'
    state.religiousStanceRevealed ??= true
    state.gender ??= inferGender(state.name)
    state.ancestry ??= rollAncestry()
    state.orientation ??= rollOrientation()
    state.attitudes ??= rollAttitudes(state.ancestry)
    // trades renamed to fit the 1920s New England village
    const renamed: Record<string, string> = { Blacksmith: 'Fisherman', 'Town Guard': 'Constable', Healer: 'Doctor', Steward: 'Selectman' }
    if (state.currentJob && renamed[state.currentJob]) state.currentJob = renamed[state.currentJob]
    if (state.prophetFormerJob && renamed[state.prophetFormerJob]) state.prophetFormerJob = renamed[state.prophetFormerJob]
    if (state.demon) {
      // saves from before the Entity was set apart from the village: it has no kin, camp or standing
      state.relationships = []
      delete state.politicalCamp
      state.wealth = 0
    }
    state.cultConversionProgress ??= {}
    state.cultRequests ??= []
    state.cultAgendas ??= []
    state.formerCults ??= []
    state.cultEnemies ??= []
    state.knownCultGroups ??= []
    state.secretAffiliationKnowledge ??= []
    state.wealth ??= agent.state.wealth
    state.sanity ??= 100
    state.forbiddenKnowledge ??= []
    agent.state = state
    agent.conversations = new Map(
      conversations.map((conversation) => [conversation.id, conversation])
    )
    return agent
  }
}
