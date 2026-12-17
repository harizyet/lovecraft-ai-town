import { sanityLog } from '@/monitor/sanityLog'
import { isCultist } from '@/utils/Obsession'
import { Power, TREE, dawnTide, influenceFor, invocationCap, node, nodeStatus, powerUnlocked, prayerYield, treeActive } from '@/modes/UpgradeTree'
import { Agent } from '@/agent/Agent'
import { pronounsOf } from '@/utils/Gender'
import {
  ActionType,
  AgentAction,
  BuildingType,
  EmotionalState,
  Rumour,
  ScheduleBlock,
  SimulationEvent,
  WeatherCondition,
} from '@/types'
import { PropheticInterpretation, PropheticTask } from '@/ai/AIProvider'
import { SystemDeps } from './SystemDeps'
import { obsessionLines } from '@/utils/Obsession'
import { doorOf, isClosedBuilding } from '@/utils/AStarPathfinder'
import { llmLog, VILLAGE } from '@/monitor/llmLog'
import { SummoningReading, participationOf, readSummoning } from './Summoning'

export interface ReligionState {
  religiousFervourCompletedKeys: Set<string>
  religiousFervourIdeas: Map<string, {
    agentId: string
    rumourId: string
    believedAtMinute: number
    lastRollMinute: number
  }>
  religiousFervourTargets: Map<string, string>
  prophetAgentId: string | null
  prophetVacantAfterDeath: boolean
  godInterventionCredits: number
  // Cosmic Entity mode: what the cult's doings have earned, the nodes bought with it, and the last dawn paid out
  influence: number
  unlockedNodes: string[]
  lastInfluence?: string
  lastTideDay: number
  lastGodInvocation?: string
  lastInvokedDeityName?: string
  demonSummonCredits: number
  demonSummonSites: Array<{ x: number; y: number }>
  // who stood in the last completed summoning rite, and for which cult
  summonRitual?: { participants: number; cultId: string }
  // Lightweight record for balancing: where Influence has come from, and how each summoning went.
  telemetry: Telemetry
  activeDeityConversations: Map<string, { deityName: string; turns: { speaker: string; dialogue: string }[] }>
  // Owned here rather than on RumourState (per the extraction brief's initial
  // field grouping) because every actual read/write of these two fields
  // happens inside Religion's daily prophetic-claim and interpretation flow;
  // Rumour code never touches them.
  interpretedProphecyRumourIds: Set<string>
  lastDailyPropheticClaimDay: number
}

export interface SummoningRecord extends SummoningReading {
  day: number
  buildingsFallen: number
  buildingsStanding: number
  livingBefore: number
  withdrewAtMinute?: number
  livingAtWithdrawal?: number
}
export interface Telemetry {
  influenceBySource: Record<string, number>
  influenceByDay: Record<string, number>
  summonings: SummoningRecord[]
  investigator?: Record<string, number>
}
export const emptyTelemetry = (): Telemetry => ({ influenceBySource: {}, influenceByDay: {}, summonings: [] })

export function createReligionState(): ReligionState {
  return {
    religiousFervourCompletedKeys: new Set(),
    religiousFervourIdeas: new Map(),
    religiousFervourTargets: new Map(),
    prophetAgentId: null,
    prophetVacantAfterDeath: false,
    godInterventionCredits: 0,
    influence: 0,
    unlockedNodes: [],
    lastInfluence: undefined,
    lastTideDay: 0,
    lastGodInvocation: undefined,
    lastInvokedDeityName: undefined,
    demonSummonCredits: 0,
    demonSummonSites: [],
    summonRitual: undefined,
    telemetry: emptyTelemetry(),
    activeDeityConversations: new Map(),
    interpretedProphecyRumourIds: new Set(),
    lastDailyPropheticClaimDay: 0,
  }
}

// Religion/Prophecy/Deity: god abilities and interventions, demons, the
// Prophet vocation and its daily prophetic claims/interpretations, deity
// conversations, and religious fervour/conversion.
export class ReligionSystem {
  constructor(private deps: SystemDeps, public readonly state: ReligionState) {}


  private cap(): number { return invocationCap(this.state.unlockedNodes) }

  public powerOpen(power: Power): boolean { return powerUnlocked(this.state.unlockedNodes, power) }

  public lockedMessage(power: Power): string {
    const n = TREE.find((t) => t.power === power)
    return `${n?.name ?? 'That power'} is locked. Spend Influence on it in the Upgrade tree.`
  }

  // Influence comes from what the cult does in the village. Only counted while playing as the Entity.
  public registerInfluence(event: SimulationEvent): void {
    if (!treeActive()) return
    const gain = influenceFor(event)
    if (gain <= 0) return
    // Only cults that answer to the Entity earn it. The Church of Christ never does, so at least one of the
    // cults named by the event (its own, or those of the people in it) must be something other than that.
    const cultOf = (id?: string): string | undefined => id ? this.deps.getAgents().find((a) => a.state.id === id)?.state.cult?.id : undefined
    const cultIds = [(event.worldStateDelta as { cultId?: string }).cultId, cultOf(event.agentId), cultOf(event.targetId)].filter((c): c is string => !!c)
    if (!cultIds.some((c) => !c.startsWith('cult_christian_'))) return
    this.state.influence += gain
    const t = this.state.telemetry
    const source = (event.worldStateDelta as { cultSacrifice?: boolean }).cultSacrifice === true ? 'sacrifice' : event.type
    t.influenceBySource[source] = (t.influenceBySource[source] ?? 0) + gain
    const day = String(Math.floor(this.deps.getAbsoluteMinute() / 1440) + 1)
    t.influenceByDay[day] = (t.influenceByDay[day] ?? 0) + gain
    this.state.lastInfluence = `+${gain}: ${event.description}`
  }

  public unlockNode(id: string): { success: boolean; message: string } {
    if (!treeActive()) return { success: false, message: 'The upgrade tree is used only when playing as the Cosmic Entity.' }
    const n = node(id)
    if (!n) return { success: false, message: 'There is no such upgrade.' }
    const status = nodeStatus(n, this.state.unlockedNodes, this.state.influence)
    if (status === 'unlocked') return { success: false, message: `${n.name} is already unlocked.` }
    if (status === 'locked') return { success: false, message: `${n.name} needs ${n.requires.map((r) => node(r)?.name ?? r).join(' and ')} first.` }
    if (status === 'unaffordable') return { success: false, message: `${n.name} costs ${n.cost} Influence; you have ${this.state.influence}.` }
    this.state.influence -= n.cost
    this.state.unlockedNodes.push(n.id)
    this.deps.eventBus.emit({
      type: 'entity_upgrade',
      agentId: 'world',
      actionType: ActionType.IDLE,
      outcome: n.id,
      description: `The Entity's reach grew: ${n.name}.`,
      causationIds: [],
      worldStateDelta: { nodeId: n.id, branch: n.branch, cost: n.cost },
      observers: [],
    })
    return { success: true, message: `${n.name} unlocked. ${this.state.influence} Influence left.` }
  }

  // Once per dawn: Slow Tide pays out while any cultist lives.
  public tick(): void {
    if (!treeActive()) return
    const day = Math.floor(this.deps.getAbsoluteMinute() / 1440)
    if (day <= this.state.lastTideDay) return
    this.state.lastTideDay = day
    const tide = dawnTide(this.state.unlockedNodes)
    if (tide > 0 && this.deps.getAgents().some((a) => a.state.alive && !a.state.demon && isCultist(a.state))) {
      this.state.godInterventionCredits = Math.min(this.cap(), this.state.godInterventionCredits + tide)
      this.state.lastGodInvocation = 'Slow Tide: the faithful kept watch through the night.'
    }
  }

  public registerGodInvocation(event: SimulationEvent): void {
    if (event.worldStateDelta.cultSacrifice === true) {
      const sacrificer = this.deps.getAgents().find((agent) => agent.state.id === event.agentId)
      if (sacrificer?.state.cult?.id.startsWith('cult_christian_') && sacrificer.state.cult.name === 'The Church of Christ') return
      this.state.godInterventionCredits = Math.min(this.cap(), this.state.godInterventionCredits + 2)
      this.state.lastGodInvocation = `Cult sacrifice: ${event.description}`
      if (sacrificer) this.state.lastInvokedDeityName = this.chooseDeityName(sacrificer)
      return
    }
    const religiousActions = new Set<ActionType>([
      ActionType.PRAY, ActionType.CONJURE, ActionType.SUMMON, ActionType.RESURRECT,
      ActionType.HEAL, ActionType.BLESS, ActionType.CURSE, ActionType.RITUAL, ActionType.PREACH,
    ])
    if (!religiousActions.has(event.actionType) || event.type !== 'cult_ability') return
    const worshipper = this.deps.getAgents().find((agent) => agent.state.id === event.agentId)
    if (!worshipper?.state.alive) return
    if (worshipper.state.cult?.id.startsWith('cult_christian_') && worshipper.state.cult.name === 'The Church of Christ') return
    const actsThroughCult = Boolean(worshipper.state.cult)
    // Any deity the worshipper holds with meaningful confidence can grant an
    // invocation, not only "God" specifically — abilities answer whichever
    // deity a believer actually worships.
    const believesInDeity = worshipper.state.beliefSystem.religiousStance === 'believer' &&
      worshipper.state.beliefSystem.deities.some((deity) => deity.confidence >= 50)
    if (!actsThroughCult && !believesInDeity) return
    this.state.godInterventionCredits = Math.min(this.cap(), this.state.godInterventionCredits + prayerYield(this.state.unlockedNodes))
    this.state.lastGodInvocation = `${worshipper.state.name}: ${event.description}`
    this.state.lastInvokedDeityName = this.chooseDeityName(worshipper)
  }

  public getGodInterventionState(): {
    credits: number
    cap: number
    tree: { active: boolean; influence: number; unlocked: string[]; lastInfluence?: string }
    lastInvocation?: string
    demonSummonCredits: number
    demons: Array<{ id: string; name: string; alive: boolean; lastCommand?: string }>
    summonProgress?: {
      cultName: string
      leaderName: string
      locationName: string
      gathered: number
      required: number
      percent: number
      phase: 'recruiting' | 'travelling'
      invited: number
      recruitingMemberName?: string
    }
  } {
    const activeSummon = [...this.deps.activeBlocks.entries()].find(([, block]) =>
      block.action.action === 'summon' && block.summonSite
    )
    let summonProgress: {
      cultName: string
      leaderName: string
      locationName: string
      gathered: number
      required: number
      percent: number
      phase: 'recruiting' | 'travelling'
      invited: number
      recruitingMemberName?: string
    } | undefined
    if (activeSummon) {
      const [leaderId, block] = activeSummon
      const leader = this.deps.getAgents().find((agent) => agent.state.id === leaderId)
      const participantIds = [leaderId, ...(block.summonedMemberIds ?? [])]
      const participants = participantIds
        .map((id) => this.deps.getAgents().find((agent) => agent.state.id === id))
        .filter((participant): participant is Agent => Boolean(participant?.state.alive))
      const travelProgress = participantIds.map((id) => {
        const participant = participants.find((candidate) => candidate.state.id === id)
        if (!participant || !block.summonSite) return 0
        const remaining = Math.hypot(
          participant.state.position.x - block.summonSite.x,
          participant.state.position.y - block.summonSite.y
        )
        if (remaining <= 2) return 1
        const initial = Math.max(remaining, block.summonInitialDistances?.[id] ?? remaining)
        return Math.max(0, Math.min(0.99, 1 - remaining / initial))
      })
      const gathered = participants.filter((participant) => block.summonSite && Math.hypot(
        participant.state.position.x - block.summonSite.x,
        participant.state.position.y - block.summonSite.y
      ) <= 2).length
      summonProgress = {
        cultName: leader?.state.cult?.name ?? 'Unknown cult',
        leaderName: leader?.state.name ?? 'Unknown leader',
        locationName: block.action.target ?? 'chosen site',
        gathered,
        required: 3,
        percent: block.summonPhase === 'travelling'
          ? 50 + Math.round(travelProgress.reduce((total, progress) => total + progress, 0) / 3 * 50)
          : Math.round(Math.min(2, block.summonInvitedMemberIds?.length ?? 0) / 2 * 50),
        phase: block.summonPhase ?? 'recruiting',
        invited: block.summonInvitedMemberIds?.length ?? 0,
        recruitingMemberName: (block.summonedMemberIds ?? [])
          .filter((id) => !(block.summonInvitedMemberIds ?? []).includes(id))
          .map((id) => this.deps.getAgents().find((agent) => agent.state.id === id)?.state.name)
          .find(Boolean),
      }
    }
    return {
      credits: this.state.godInterventionCredits,
      cap: this.cap(),
      tree: {
        active: treeActive(),
        influence: this.state.influence,
        unlocked: [...this.state.unlockedNodes],
        lastInfluence: this.state.lastInfluence,
      },
      lastInvocation: this.state.lastGodInvocation,
      demonSummonCredits: this.state.demonSummonCredits,
      demons: this.deps.getAgents().filter((agent) => agent.state.demon).map((agent) => ({
        id: agent.state.id,
        name: agent.state.name,
        alive: agent.state.alive,
        lastCommand: agent.state.demon?.lastCommand,
      })),
      summonProgress,
    }
  }

  public createDemon(command: string): { success: boolean; message: string; demonId?: string } {
    if (!this.powerOpen('entity')) return { success: false, message: this.lockedMessage('entity') }
    const prompt = command.trim()
    if (!prompt) return { success: false, message: 'Enter a command before creating the Entity.' }
    if (this.deps.getAgents().some((agent) => agent.state.demon)) {
      return { success: false, message: 'The unique Entity has already been created.' }
    }
    if (this.state.demonSummonCredits <= 0) {
      return { success: false, message: 'A cult of at least three living members must complete a summon ritual first.' }
    }
    const baseName = 'The Nameless'
    let name = baseName
    let suffix = 2
    while (this.deps.getAgents().some((agent) => agent.state.name === name)) name = `${baseName} ${suffix++}`
    const demon = new Agent(
      `demon_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name,
      this.deps.world,
      this.deps.simManager,
      'Entity'
    )
    demon.state.demon = { createdAtMinute: this.deps.getAbsoluteMinute() }
    demon.state.relationships = []
    demon.state.wealth = 0
    demon.state.reputation = 0
    demon.state.position = this.state.demonSummonSites.shift() ?? this.deps.findTownEntrance()
    demon.state.beliefSystem.religiousStance = 'atheist'
    demon.state.beliefSystem.faith = 0
    demon.state.beliefSystem.deities = []
    this.deps.getAgents().push(demon)
    this.deps.simManager.addAgent(demon.state)
    this.deps.llmRequestStatuses.set(demon.state.id, 'idle')
    this.state.demonSummonCredits--
    // how fully it arrives depends on the village it arrives in, read before anything is destroyed
    const reading = this.readSummoningState(demon)
    demon.state.demon.tier = reading.tier
    const callers = this.state.summonRitual?.cultId
    if (callers) {
      demon.state.demon.anchor = {
        cultId: callers,
        members: this.anchorMembers(callers).length,
        shrine: Boolean(this.shrineOf(callers)),
      }
    }
    if (reading.lifetimeMinutes !== null) demon.state.demon.withdrawsAtMinute = this.deps.getAbsoluteMinute() + reading.lifetimeMinutes
    this.deps.raiseMapCorruption(reading.mapCorruption)
    const ejected = this.ejectFromBuildings(demon)

    const witnesses = this.deps.getAgents().filter((witness) =>
      witness.state.alive &&
      witness.state.id !== demon.state.id &&
      demon.distanceTo(witness.state) <= reading.panicRadius
    )

    const event = this.deps.eventBus.emit({
      type: 'demon_created',
      agentId: demon.state.id,
      actionType: ActionType.SUMMON,
      outcome: 'created',
      description: `Something came through where the circle stood. Nobody can say what shape it has.`,
      causationIds: [],
      worldStateDelta: {
        demonId: demon.state.id,
        remainingDemonSummonCredits: this.state.demonSummonCredits,
        ejectedIds: ejected,
        witnessIds: witnesses.map((witness) => witness.state.id),
        summoning: { ...reading },
      },
      observers: witnesses.map((witness) => witness.state.id),
    })
    this.deps.story.queueStoryMoment(
      'demon_created',
      demon.state.name,
      `Something came into the village at the place where people had gathered to call it. ${witnesses.length} villager(s) were close enough to see it, and no two of them describe it alike.`,
      demon.state.id,
      event.id
    )
    for (const witness of witnesses) witness.addRecentMemory(event)
    // Everyone who sees it breaks, cultists included; the d10 decides how (see MadnessSystem).
    for (const witness of witnesses) this.deps.afflictMadness(witness, demon, `saw ${demon.state.name} manifest`, [event.id])
    // the command is resolved first: it may name a building that is about to fall
    const result = this.commandDemon(demon.state.id, prompt)
    this.earthquake(demon, event.id, reading)
    return { success: result.success, message: `${demon.state.name} was created. ${result.message}`, demonId: demon.state.id }
  }

  // What the village looks like as the Entity comes: each figure runs 0 to 1 (see Summoning.ts).
  private readSummoningState(demon: Agent): SummoningReading {
    const people = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
    const cultists = people.filter((a) => isCultist(a.state))
    const mean = (xs: number[], none: number): number => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : none
    const ritual = this.state.summonRitual
    const shrine = ritual && Array.from(this.deps.world.buildings.values()).some((b) => b.type === BuildingType.CULT_SHRINE && b.cultId === ritual.cultId)
    return readSummoning({
      cultRatio: people.length ? cultists.length / people.length : 0,
      participation: participationOf(ritual?.participants ?? 3),
      faith: mean(cultists.map((a) => a.state.beliefSystem.faith / 100), 0.5),
      corruption: this.deps.getTownCorruptionLevel(),
      shrine: shrine ? 1 : 0.5,
      sanity: mean(people.map((a) => a.state.sanity / 100), 0.7),
    })
  }

  // The ground answers the summoning. How much of the village falls depends on how hard the Entity came: the
  // roofed buildings nearest the summoning site go first, and burn. At the weakest the earth only trembles.
  // Everyone has already been driven out (ejectFromBuildings), so no one is buried. Open ground (market,
  // park, farm) is untouched.
  private earthquake(demon: Agent, causeEventId: string, reading: SummoningReading): void {
    // the shrine that holds it here stands through its coming
    const held = demon.state.demon?.anchor?.cultId
    const closed = Array.from(this.deps.world.buildings.values()).filter((b) => isClosedBuilding(b) && !(held && b.type === BuildingType.CULT_SHRINE && b.cultId === held))
    const centre = (b: { position: { x: number; y: number }; size: { x: number; y: number } }) => ({ x: b.position.x + b.size.x / 2, y: b.position.y + b.size.y / 2 })
    const here = demon.state.position
    closed.sort((a, b) => Math.hypot(centre(a).x - here.x, centre(a).y - here.y) - Math.hypot(centre(b).x - here.x, centre(b).y - here.y))
    const fallen = closed.slice(0, Math.round(closed.length * reading.extent))
    const now = this.deps.getAbsoluteMinute()
    for (const building of fallen) {
      this.deps.worldInteraction.destroyBuilding(demon, building, true)
      const ruin = this.deps.world.ruins.get(building.id)
      if (ruin) ruin.at = now
    }
    const survivors = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon)
    for (const a of survivors) {
      a.state.currentBuilding = undefined
      a.state.path = []
      a.state.pathIndex = 0
      a.state.emotionalState = EmotionalState.AFRAID
      // the dread of it reaches everyone, not only those who saw it
      if (reading.dread > 0 && !a.state.permanentInsanity) sanityLog.set(a.state, Math.max(0, a.state.sanity - reading.dread), 'entity', 'felt the earth heave as the Entity came')
    }
    const names = fallen.map((b) => b.name)
    const total = closed.length
    const scope = fallen.length === 0 ? 'The ground shook, but nothing came down.'
      : fallen.length >= total ? `Every building collapsed and caught fire: ${names.join(', ')}.`
        : `${fallen.length} of ${total} roofed buildings collapsed and caught fire: ${names.join(', ')}.`
    const event = this.deps.eventBus.emit({
      type: 'earthquake',
      agentId: demon.state.id,
      actionType: ActionType.DESTROY,
      outcome: fallen.length === 0 ? 'tremor' : fallen.length >= total ? 'collapsed' : 'partial',
      description: `The earth shook as ${demon.state.name} appeared (${reading.tier}). ${scope}`,
      causationIds: [causeEventId],
      worldStateDelta: { demonId: demon.state.id, destroyedBuildings: fallen.map((b) => b.id), count: fallen.length, tier: reading.tier },
      observers: survivors.map((a) => a.state.id),
    })
    for (const a of survivors) a.addRecentMemory(event)
    this.deps.story.queueStoryMoment(
      'world_event',
      fallen.length === 0 ? 'The Tremor' : 'The Earthquake',
      `As ${demon.state.name} appeared, the ground heaved. ${scope} ${fallen.length >= total && total > 0 ? 'The survivors stood in the open, with nowhere left to hide.' : 'The rest of the village stood, shaken.'}`,
      demon.state.id,
      event.id
    )
    this.state.telemetry.summonings.push({
      ...reading,
      day: Math.floor(now / 1440) + 1,
      buildingsFallen: fallen.length,
      buildingsStanding: total - fallen.length,
      livingBefore: survivors.length,
    })
  }

  private anchorMembers(cultId: string): Agent[] {
    return this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && a.state.cult?.id === cultId)
  }

  private shrineOf(cultId: string) {
    return Array.from(this.deps.world.buildings.values()).find((b) => b.type === BuildingType.CULT_SHRINE && b.cultId === cultId)
  }

  // What enabled the manifestation also limits it. A shrine lost, or worshippers lost (dead, turned away),
  // shortens the stay; with neither left it cannot hold on at all, however strongly it came.
  private checkAnchors(demon: Agent): void {
    const info = demon.state.demon
    const anchor = info?.anchor
    if (!info || !anchor) return
    const now = this.deps.getAbsoluteMinute()
    const members = this.anchorMembers(anchor.cultId).length
    const shrine = Boolean(this.shrineOf(anchor.cultId))
    const lostShrine = anchor.shrine && !shrine
    const lostMembers = members < anchor.members
    if (!lostShrine && !lostMembers) return
    const left = info.withdrawsAtMinute === undefined ? undefined : Math.max(0, info.withdrawsAtMinute - now)
    let next = left
    if (lostShrine) next = next === undefined ? 1440 : next / 2
    // an overwhelming manifestation shrugs off losses until half its worshippers are gone
    if (lostMembers) {
      if (next !== undefined) next = next * (members / Math.max(1, anchor.members))
      else if (members * 2 <= anchor.members) next = 1440
    }
    if (members === 0 && !shrine) next = 0
    if (next !== undefined) info.withdrawsAtMinute = now + next
    info.anchor = { cultId: anchor.cultId, members: Math.min(members, anchor.members), shrine }
    const t = this.state.telemetry
    ;(t.investigator ??= {}).anchorsBroken = (t.investigator.anchorsBroken ?? 0) + 1
    this.deps.eventBus.emit({
      type: 'entity_weakened', agentId: demon.state.id, actionType: ActionType.IDLE, outcome: lostShrine ? 'shrine_lost' : 'worshippers_lost',
      description: `${demon.state.name}'s hold on the world weakens: ${lostShrine ? 'the shrine that called it is gone' : `only ${members} of those who worship it ${members === 1 ? 'remains' : 'remain'}`}.`,
      causationIds: [], worldStateDelta: { members, shrine, minutesLeft: next ?? null }, observers: [],
    })
  }

  // The Entity cannot be killed, but it can only hold itself in the world for as long as what called it
  // allows. When that runs out it goes, and the village is left with what it did.
  private withdrawEntity(demon: Agent): void {
    const name = demon.state.name
    const survivors = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon)
    this.deps.activeBlocks.delete(demon.state.id)
    this.deps.decisionQueue.delete(demon.state.id)
    this.deps.pendingDecisions.delete(demon.state.id)
    this.deps.llmRequestStatuses.delete(demon.state.id)
    const agents = this.deps.getAgents()
    const at = agents.indexOf(demon)
    if (at >= 0) agents.splice(at, 1)
    this.deps.simManager.removeAgent(demon.state.id)
    const event = this.deps.eventBus.emit({
      type: 'entity_withdrawn',
      agentId: demon.state.id,
      actionType: ActionType.MOVE,
      outcome: 'withdrawn',
      description: `${name} could no longer hold itself in the world and was gone. ${survivors.length} villager${survivors.length === 1 ? '' : 's'} remain.`,
      causationIds: [],
      worldStateDelta: { demonId: demon.state.id, tier: demon.state.demon?.tier, survivors: survivors.length },
      observers: survivors.map((a) => a.state.id),
    })
    for (const a of survivors) a.addRecentMemory(event)
    this.deps.story.queueStoryMoment('world_event', `${name} Withdraws`, `${event.description} What it broke stays broken.`, demon.state.id, event.id)
    const record = [...this.state.telemetry.summonings].reverse().find((r) => r.withdrewAtMinute === undefined)
    if (record) { record.withdrewAtMinute = this.deps.getAbsoluteMinute(); record.livingAtWithdrawal = survivors.length }
  }

  // The Entity cannot enter a building, and the moment it appears everyone indoors is driven out onto
  // the doorstep. Returns the ids of those put out.
  private ejectFromBuildings(demon: Agent): string[] {
    const world = this.deps.world
    const taken = new Set<string>()
    const out: string[] = []
    // the Entity itself, if it was conjured indoors, is put out first
    const own = this.buildingAt(demon)
    if (own) {
      const spot = this.spotOutside(own, taken)
      if (spot) {
        taken.add(`${spot.x},${spot.y}`)
        demon.state.position.x = spot.x
        demon.state.position.y = spot.y
        demon.state.path = []
        demon.state.pathIndex = 0
      }
    }
    for (const agent of this.deps.getAgents()) {
      if (!agent.state.alive || agent.state.demon) continue
      const building = this.buildingAt(agent)
      if (!building) {
        // someone still on their way indoors turns back where they are
        const end = agent.state.path[agent.state.path.length - 1]
        const t = end && this.deps.world.getTile(Math.round(end.x), Math.round(end.y))
        const b = t && t.buildingId ? this.deps.world.buildings.get(t.buildingId) : undefined
        if (b && isClosedBuilding(b)) { agent.state.path = []; agent.state.pathIndex = 0; this.deps.activeBlocks.delete(agent.state.id) }
        continue
      }
      const spot = this.spotOutside(building, taken)
      if (!spot) continue
      taken.add(`${spot.x},${spot.y}`)
      agent.closeActiveConversation()
      this.deps.activeBlocks.delete(agent.state.id)
      this.deps.decisionQueue.delete(agent.state.id)
      agent.state.position.x = spot.x
      agent.state.position.y = spot.y
      agent.state.path = []
      agent.state.pathIndex = 0
      agent.state.currentBuilding = undefined
      agent.state.emotionalState = EmotionalState.AFRAID
      out.push(agent.state.id)
      this.deps.eventBus.emit({
        type: 'leave_building',
        agentId: agent.state.id,
        actionType: ActionType.MOVE,
        outcome: 'ejected',
        description: `${agent.state.name} was driven out of ${building.name} as ${demon.state.name} appeared.`,
        causationIds: [],
        worldStateDelta: { currentBuilding: null, demonId: demon.state.id },
        observers: [],
      })
    }
    return out
  }

  // The Entity walks through buildings and tears them down. Whoever is inside is thrown out onto the
  // doorstep, then the building is gone. Called every tick while it lives.
  public crushBuildingsUnder(): void {
    const demon = this.deps.getAgents().find((a) => a.state.alive && a.state.demon)
    if (!demon) return
    const building = this.buildingAt(demon)
    if (!building) return
    const taken = new Set<string>()
    for (const agent of this.deps.getAgents()) {
      if (!agent.state.alive || agent.state.demon || this.buildingAt(agent)?.id !== building.id) continue
      const spot = this.spotOutside(building, taken)
      if (spot) {
        taken.add(`${spot.x},${spot.y}`)
        agent.state.position.x = spot.x
        agent.state.position.y = spot.y
      }
      agent.closeActiveConversation()
      this.deps.activeBlocks.delete(agent.state.id)
      this.deps.decisionQueue.delete(agent.state.id)
      agent.state.path = []
      agent.state.pathIndex = 0
      agent.state.currentBuilding = undefined
      agent.state.emotionalState = EmotionalState.AFRAID
      this.deps.eventBus.emit({
        type: 'leave_building',
        agentId: agent.state.id,
        actionType: ActionType.MOVE,
        outcome: 'ejected',
        description: `${agent.state.name} fled as ${demon.state.name} tore through ${building.name}.`,
        causationIds: [],
        worldStateDelta: { currentBuilding: null, demonId: demon.state.id },
        observers: [],
      })
    }
    this.deps.worldInteraction.destroyBuilding(demon, building)
    const ruin = this.deps.world.ruins.get(building.id)
    if (ruin) ruin.at = this.deps.getAbsoluteMinute() // it burns from this moment
  }

  // The closed building a villager is standing in, if any.
  private buildingAt(agent: Agent): ReturnType<typeof this.deps.world.buildings.get> {
    const world = this.deps.world
    const tile = world.getTile(Math.round(agent.state.position.x), Math.round(agent.state.position.y))
    const building = tile?.buildingId ? world.buildings.get(tile.buildingId) : undefined
    return building && isClosedBuilding(building) ? building : undefined
  }

  // The doorstep first, then the nearest open ground around it.
  private spotOutside(building: NonNullable<ReturnType<typeof this.buildingAt>>, taken: Set<string>): { x: number; y: number } | undefined {
    const world = this.deps.world
    const door = doorOf(building)
    const free = (x: number, y: number): boolean => {
      const t = world.getTile(x, y)
      return Boolean(t) && world.isWalkable(x, y) && !t!.buildingId && !taken.has(`${x},${y}`)
    }
    for (let r = 0; r <= 4; r++) {
      for (let dy = 0; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) if (free(door.ax + dx, door.ay + dy)) return { x: door.ax + dx, y: door.ay + dy }
      }
    }
    return undefined
  }

  public commandDemon(demonId: string | undefined, command: string): { success: boolean; message: string } {
    const demon = this.deps.getAgents().find((agent) =>
      agent.state.alive && agent.state.demon && (!demonId || agent.state.id === demonId)
    )
    const prompt = command.trim()
    if (!this.powerOpen('entity')) return { success: false, message: this.lockedMessage('entity') }
    if (!demon) return { success: false, message: 'The Entity is not alive.' }
    if (!prompt) return { success: false, message: 'Enter a command for the Entity.' }

    const target = this.deps.getAgents()
      .filter((agent) => agent.state.alive && agent.state.id !== demon.state.id)
      .sort((first, second) => second.state.name.length - first.state.name.length)
      .find((agent) => {
        const fullName = agent.state.name.toLowerCase()
        const firstName = fullName.split(' ')[0]
        const lowered = prompt.toLowerCase()
        return lowered.includes(fullName) || new RegExp(`\\b${firstName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lowered)
      })
    let action: AgentAction
    const attackCommand = /\b(?:attack|kill|slay|destroy|hurt|hunt)\b/i.test(prompt) && target
    if (attackCommand && target) {
      action = demon.distanceTo(target.state) <= 4
        ? { action: 'attack', target: target.state.name, reasoning: `[user command] ${prompt}`, dialogue: '', emotionalState: 'angry', durationMinutes: 10 }
        : { action: 'move', target: target.state.name, reasoning: `[user command] Pursuing ${target.state.name}: ${prompt}`, dialogue: '', emotionalState: 'angry', durationMinutes: 240 }
    } else if (target) {
      action = { action: 'move', target: target.state.name, reasoning: `[user command] ${prompt}`, dialogue: '', emotionalState: 'determined', durationMinutes: 240 }
    } else {
      const destination = this.deps.resolveTarget(prompt)
      if (!destination) return { success: false, message: 'Name a living agent or known location in the command.' }
      action = { action: 'move', target: prompt, reasoning: `[user command] ${prompt}`, dialogue: '', emotionalState: 'determined', durationMinutes: 240 }
    }
    demon.state.demon!.lastCommand = prompt
    demon.state.demon!.commandedAtMinute = this.deps.getAbsoluteMinute()
    this.deps.activeBlocks.delete(demon.state.id)
    this.deps.dailySchedules.delete(demon.state.id)
    this.deps.decisionQueue.delete(demon.state.id)
    this.deps.startBlock(demon, action)
    const active = this.deps.activeBlocks.get(demon.state.id)
    if (active && attackCommand && target) {
      active.demonAttackTargetId = target.state.id
    }
    const noRoute = action.action === 'move' && target && demon.state.path.length === 0 && demon.distanceTo(target.state) > 4
    if (active && noRoute) {
      active.demonRetryAt = this.deps.getAbsoluteMinute() + 30
      active.endsAt = active.demonRetryAt
    }
    return {
      success: true,
      message: noRoute
        ? `${demon.state.name} accepted the command, but can find no way to ${target!.state.name} — it will keep looking.`
        : `${demon.state.name} accepted the command: “${prompt}”`,
    }
  }

  // What actually happened (the mechanical effect) and what a given
  // witness believes caused it are two different things. A player clicking
  // "heal Marcus" is settled fact; "Dagon rewarded Marcus for prayer" is one
  // villager's conclusion among several equally plausible ones. Each
  // witness draws independently, weighted by their existing faith, deity
  // confidence, and cult ties, rather than the game telling everyone the
  // deity's name is the answer.
  private pickInterventionInterpretation(
    agent: Agent,
    deityName: string,
    ability: string,
    polarity: 'positive' | 'negative',
    isDirectWitness: boolean
  ): 'divine' | 'coincidence' | 'unknown' | 'mundane' | 'propaganda' | 'delayed' {
    const stance = agent.state.beliefSystem.religiousStance
    const deityConfidence = agent.state.beliefSystem.deities.find(
      (d) => d.name.toLowerCase() === deityName.toLowerCase()
    )?.confidence ?? 0
    const isMatchingCultist = Boolean(agent.state.cult) && deityConfidence >= 40

    const weights: Record<'divine' | 'coincidence' | 'unknown' | 'mundane' | 'propaganda' | 'delayed', number> = {
      divine: 1 + (stance === 'believer' ? 2 : 0) + deityConfidence / 40 + (isMatchingCultist ? 3 : 0) + (isDirectWitness ? 1 : 0),
      coincidence: 1 + (stance === 'atheist' ? 2 : 0) + agent.state.personality.caution,
      unknown: 1 + (stance === 'undecided' ? 1 : 0),
      mundane: ['heal', 'resurrect', 'smite'].includes(ability) ? 1 + (stance === 'atheist' || stance === 'nonbeliever' ? 1.5 : 0) : 0,
      propaganda: 1 + (stance === 'nonbeliever' || stance === 'atheist' ? 1 : 0) + (agent.state.cult ? -1 : 0),
      delayed: polarity === 'negative' ? 1 : 0,
    }

    const total = Object.values(weights).reduce((sum, w) => sum + Math.max(0, w), 0)
    let roll = Math.random() * total
    for (const key of Object.keys(weights) as Array<keyof typeof weights>) {
      roll -= Math.max(0, weights[key])
      if (roll <= 0) return key
    }
    return 'unknown'
  }

  private interpretationClause(
    kind: 'divine' | 'coincidence' | 'unknown' | 'mundane' | 'propaganda' | 'delayed',
    deityName: string,
    firstPerson: boolean
  ): string {
    if (firstPerson) {
      switch (kind) {
        case 'divine': return `${deityName} did this. I have no doubt.`
        case 'coincidence': return `It might just be coincidence. I don't know what to believe.`
        case 'unknown': return `Something happened to me, but I can't say what caused it.`
        case 'mundane': return `Maybe there's a mundane explanation. There might be nothing divine about it at all.`
        case 'propaganda': return `Or maybe someone is playing a trick on me.`
        case 'delayed': return `I don't know what I did to deserve this -- if I did anything at all.`
      }
    }
    switch (kind) {
      case 'divine': return `Word is already spreading that ${deityName} answered a prayer.`
      case 'coincidence': return `Most who heard of it shrugged it off as coincidence.`
      case 'unknown': return `No one can explain how or why it happened.`
      case 'mundane': return `Skeptics call it a freak occurrence with a mundane explanation, nothing more.`
      case 'propaganda': return `Some mutter that the cult staged the whole thing.`
      case 'delayed': return `Some whisper it's a punishment long overdue, though no one agrees for what.`
    }
  }

  public performGodAbility(
    ability: 'bless' | 'heal' | 'smite' | 'resurrect' | 'manifest' | 'weather',
    targetAgentId?: string,
    weatherCondition?: WeatherCondition,
    deityNameOverride?: string
  ): { success: boolean; message: string } {
    if (!this.powerOpen(ability)) return { success: false, message: this.lockedMessage(ability) }
    if (this.state.godInterventionCredits <= 0) {
      return { success: false, message: 'No worship or cult rite has invoked a deity.' }
    }
    const target = ability !== 'weather' && targetAgentId
      ? this.deps.getAgents().find((agent) => agent.state.id === targetAgentId)
      : undefined
    if (!['manifest', 'weather'].includes(ability) && !target) return { success: false, message: 'Select a valid villager.' }
    if (ability === 'weather' && !weatherCondition) return { success: false, message: 'Select a weather condition.' }
    if (ability === 'resurrect' && target?.state.alive) return { success: false, message: 'Resurrection requires a dead villager.' }
    if (ability === 'manifest' && target && !target.state.alive) {
      return { success: false, message: 'A targeted manifestation requires a living villager.' }
    }
    if (!['resurrect', 'manifest', 'weather'].includes(ability) && !target?.state.alive) {
      return { success: false, message: 'That ability requires a living villager.' }
    }

    // An explicit choice from the confirmation panel always wins. Otherwise
    // any ability targeting someone appears as whichever deity that person
    // actually worships (e.g. Cthulhu for one of Cthulhu's own cultists),
    // rather than the deity that most recently earned the invocation credit
    // being spent, which may belong to an unrelated worshipper elsewhere in
    // the village. Untargeted abilities (weather) fall back to that last
    // invoker.
    const deityName = deityNameOverride?.trim() || (
      target
        ? this.chooseDeityName(target)
        : this.state.lastInvokedDeityName ?? 'God'
    )

    let description: string
    let factDescription: string
    let polarity: 'positive' | 'negative' = 'positive'
    if (ability === 'bless' && target) {
      target.state.reputation = Math.min(100, target.state.reputation + 10)
      target.state.beliefSystem.faith = Math.min(100, target.state.beliefSystem.faith + 10)
      target.state.emotionalState = EmotionalState.DETERMINED
      this.deps.applyTimedBlessing(target, 'world')
      description = `${deityName} answered the invocation by blessing ${target.state.name}.`
      factDescription = `${target.state.name} was struck by a sudden, unexplained wave of favor and resolve.`
    } else if (ability === 'heal' && target) {
      target.state.health = target.state.maxHealth
      description = `${deityName} answered the invocation by fully healing ${target.state.name}.`
      factDescription = `${target.state.name}'s wounds closed and their body felt whole again, all at once.`
    } else if (ability === 'smite' && target) {
      const previousHealth = target.state.health
      const died = target.takeDamage(50, deityName)
      const damage = previousHealth - target.state.health
      polarity = 'negative'
      description = damage === 0 && target.state.demon
        ? `${deityName} attempted to smite ${target.state.name}, but a bound entity cannot be destroyed by any force, divine or mortal.`
        : `${deityName} answered the invocation by smiting ${target.state.name} for ${damage} damage${died ? ', killing them' : ''}.`
      factDescription = damage === 0 && target.state.demon
        ? `${target.state.name} felt a force strike at them and pass through, untouched.`
        : `${target.state.name} was struck by a sudden, unexplained force for ${damage} damage${died ? ', killing them' : ''}.`
    } else if (ability === 'resurrect' && target) {
      target.state.alive = true
      target.state.health = Math.max(50, Math.round(target.state.maxHealth / 2))
      target.state.emotionalState = EmotionalState.AFRAID
      target.state.path = []
      target.state.pathIndex = 0
      this.deps.dailySchedules.delete(target.state.id)
      this.deps.scheduleCursors.delete(target.state.id)
      description = `${deityName} answered the invocation by resurrecting ${target.state.name}.`
      factDescription = `${target.state.name} drew breath again, with no explanation for how.`
      const insaneCount = this.applyResurrectionInsanity(target, deityName, true)
      if (insaneCount > 0) {
        description += ` The sight of the dead returning to life broke the minds of ${insaneCount} who witnessed it.`
        factDescription += ` The sight broke the minds of ${insaneCount} who witnessed it.`
      }
    } else if (ability === 'weather' && weatherCondition) {
      const previous = this.deps.simManager.setWeatherByDivineIntervention(weatherCondition)
      description = `${deityName} answered the invocation by changing the weather from ${previous} to ${weatherCondition}.`
      factDescription = `The weather shifted abruptly from ${previous} to ${weatherCondition}, with no warning.`
    } else if (ability === 'manifest' && target) {
      const wasAlreadyInsane = !!target.state.permanentInsanity
      if (!wasAlreadyInsane) {
        this.deps.applyExistentialWitnessReaction(
          target,
          `${deityName} manifested directly before them, undeniable and unmistakable.`,
          90,
          'divine_manifestation'
        )
        // A believer who reinterprets rather than breaking still deepens
        // their conviction in the deity that just manifested to them; other
        // reactions (denial, obsession, nihilism, madness) are left as the
        // reaction system decided rather than force-converting everyone who
        // stays sane.
        if (target.state.existentialState?.reaction === 'reinterpretation' || target.state.existentialState?.reaction === 'revelation') {
          target.state.beliefSystem.religiousStance = 'believer'
          target.state.beliefSystem.faith = Math.max(90, target.state.beliefSystem.faith)
          let deity = target.state.beliefSystem.deities.find(
            (d) => d.name.toLowerCase() === deityName.toLowerCase()
          )
          if (!deity) {
            deity = { name: deityName, confidence: 90, revelationCount: 1 }
            target.state.beliefSystem.deities.push(deity)
          } else {
            deity.confidence = Math.max(90, deity.confidence)
            deity.revelationCount++
          }
        }
      }

      const becameInsane = !wasAlreadyInsane && !!target.state.permanentInsanity
      description = becameInsane
        ? `${deityName} manifested directly before ${target.state.name}; unable to reconcile the event, they entered permanent insanity.`
        : wasAlreadyInsane
          ? `${deityName} manifested directly before ${target.state.name}, reinforcing their existing permanent insanity.`
          : `${deityName} manifested directly before ${target.state.name}; they retained their sanity and reacted with ${target.state.existentialState?.reaction ?? 'belief'}.`
      // The target's own interpretation is already handled richly by
      // applyExistentialWitnessReaction (denial/revelation/obsession/etc.);
      // only bystanders draw from the generic interpretation pool below.
      factDescription = becameInsane
        ? `${target.state.name} witnessed a brief, inexplicable apparition and could not reconcile what they saw.`
        : `${target.state.name} witnessed a brief, inexplicable apparition.`
    } else {
      description = `${deityName} answered the invocation with a visible manifestation over the village.`
      factDescription = `A brief, inexplicable manifestation was seen over the village.`
    }

    this.state.godInterventionCredits--
    const event = this.deps.eventBus.emit({
      type: 'god_intervention',
      agentId: 'world',
      targetId: target?.state.id,
      actionType: ActionType.IDLE,
      outcome: ability,
      description,
      causationIds: [],
      worldStateDelta: {
        ability,
        deityName,
        targetAgentId: target?.state.id,
        weatherCondition,
        permanentInsanity: target?.state.permanentInsanity?.source === 'divine_manifestation',
        remainingCredits: this.state.godInterventionCredits,
      },
      observers: this.deps.getAgents().filter((agent) => agent.state.alive).map((agent) => agent.state.id),
    })
    // Every witness gets the same underlying fact but draws their own
    // conclusion about its cause; the shared `event` (with the truthful,
    // deity-attributed `description`) still anchors the global log and the
    // player-facing story chronicle.
    for (const agent of this.deps.getAgents().filter((candidate) => candidate.state.alive)) {
      const isDirectWitness = agent.state.id === target?.state.id
      const kind = this.pickInterventionInterpretation(agent, deityName, ability, polarity, isDirectWitness)
      const clause = this.interpretationClause(kind, deityName, isDirectWitness)
      agent.addRecentMemory({ ...event, description: `${factDescription} ${clause}` })
      if (isDirectWitness && ability !== 'manifest') {
        target!.state.lastReasoning = this.interpretationClause(kind, deityName, true)
      }
    }
    if (ability === 'weather') {
      // An obsessed villager watching for "tells" that their world isn't
      // what it seems can read a deity-commanded weather shift as one more
      // piece of evidence, even though it isn't targeted at anyone.
      for (const agent of this.deps.getAgents().filter((candidate) => candidate.state.alive && candidate.state.obsession)) {
        this.deps.applyExistentialWitnessReaction(
          agent,
          `The weather itself changed to ${weatherCondition} the instant ${deityName} answered an invocation for it.`,
          55,
          'divine_manifestation'
        )
      }
    }
    if (ability === 'manifest' && target && !target.state.permanentInsanity) {
      this.deps.maybeTriggerWillingCultJoin(target, deityName, event.id)
    }
    this.deps.story.queueFirstDeityAbilityMoment(ability, description, target?.state.id ?? 'world', event.id)
    this.deps.fulfillRequestsFromGodAbility(ability, target, weatherCondition, event.id)
    return { success: true, message: `${description} ${this.state.godInterventionCredits} invocation${this.state.godInterventionCredits === 1 ? '' : 's'} remain.` }
  }

  // A quieter, more Lovecraftian divine ability than performGodAbility's
  // overt bless/smite/manifest: reaches into a sleeping, cult-unaligned
  // villager's mind and plants a bias as a dream. Agents with weaker sanity
  // are more likely to have it curdle into a nightmare, which frays their
  // sanity further and leaves them visibly shaken; sturdier minds are more
  // likely to just carry the bias as an odd, lingering impression. Either
  // way it surfaces the next day in the villager's own reasoning and
  // conversation (see PromptBuilder), then fades once they next fall asleep.
  public plantDream(
    targetAgentId: string,
    biasText: string,
    deityNameOverride?: string
  ): { success: boolean; message: string } {
    if (!this.powerOpen('dream')) return { success: false, message: this.lockedMessage('dream') }
    if (this.state.godInterventionCredits <= 0) {
      return { success: false, message: 'No worship or cult rite has invoked a deity.' }
    }
    const trimmedBias = biasText.trim()
    if (!trimmedBias) return { success: false, message: 'The dream needs some content to plant.' }
    const target = this.deps.getAgents().find((agent) => agent.state.id === targetAgentId)
    if (!target || !target.state.alive) return { success: false, message: 'Select a living villager.' }
    const active = this.deps.activeBlocks.get(target.state.id)
    if (active?.action.action !== 'sleep' || active.sleepStartedAt === undefined) {
      return { success: false, message: `${target.state.name} must be asleep to receive a planted dream.` }
    }
    if (target.state.cult) {
      return { success: false, message: `${target.state.name} already serves ${target.state.cult.name}; their dreams are shielded from outside influence.` }
    }

    const deityName = deityNameOverride?.trim() || this.state.lastInvokedDeityName || this.chooseDeityName(target)
    const previousSanity = target.state.sanity
    const nightmareChance = Math.max(10, 100 - previousSanity)
    const isNightmare = Math.random() * 100 < nightmareChance
    if (isNightmare) {
      sanityLog.set(target.state, Math.max(0, previousSanity - (5 + Math.round(Math.random() * 10))), 'nightmare', `A nightmare sent by ${deityName}`)
      target.state.emotionalState = EmotionalState.AFRAID
      target.state.lastReasoning = `I dreamed something terrible: "${trimmedBias}" I woke shaking, and I cannot shake the feeling it was true.`
    } else {
      target.state.lastReasoning = `I dreamed something strange: "${trimmedBias}" It lingers in my mind like it means something.`
    }
    target.state.dream = {
      plantedBy: 'player',
      deityName,
      biasText: trimmedBias,
      isNightmare,
      plantedAtMinute: this.deps.getAbsoluteMinute(),
    }

    this.state.godInterventionCredits--
    const description = isNightmare
      ? `${deityName} reached into ${target.state.name}'s sleeping mind and curdled a planted dream into a nightmare: "${trimmedBias}" Their sanity fell from ${previousSanity.toFixed(0)} to ${target.state.sanity.toFixed(0)}.`
      : `${deityName} reached into ${target.state.name}'s sleeping mind and planted a dream: "${trimmedBias}"`
    const event = this.deps.eventBus.emit({
      type: 'dream_planted',
      agentId: 'world',
      targetId: target.state.id,
      actionType: ActionType.IDLE,
      outcome: isNightmare ? 'nightmare' : 'dream',
      description,
      causationIds: [],
      worldStateDelta: {
        deityName,
        targetAgentId: target.state.id,
        isNightmare,
        biasText: trimmedBias,
        remainingCredits: this.state.godInterventionCredits,
      },
      observers: [target.state.id],
    })
    target.addRecentMemory(event)
    return { success: true, message: `${description} ${this.state.godInterventionCredits} invocation${this.state.godInterventionCredits === 1 ? '' : 's'} remain.` }
  }

  public applyResurrectionInsanity(
    target: Agent,
    sourceName: string,
    includeExecuteVoterInsanity: boolean
  ): number {
    const lastDeath = target.state.lastDeath
    if (!lastDeath) return 0
    let insaneCount = 0

    const rollInsanity = (witness: Agent, reason: string, causationId: string): void => {
      if (!witness.state.alive || witness.state.id === target.state.id) return
      if (witness.state.permanentInsanity) return
      this.deps.applyExistentialWitnessReaction(witness, reason, 70, 'divine_manifestation')
      if (!witness.state.permanentInsanity) return
      insaneCount++
      const witnessEvent = this.deps.eventBus.emit({
        type: 'resurrection_witnessed',
        agentId: witness.state.id,
        targetId: target.state.id,
        actionType: ActionType.IDLE,
        outcome: 'permanent_insanity',
        description: `${witness.state.name} could not bear ${target.state.name}'s return from the dead and entered permanent insanity.`,
        causationIds: [causationId],
        worldStateDelta: { targetAgentId: target.state.id, permanentInsanity: true },
        observers: [witness.state.id],
      })
      witness.addRecentMemory(witnessEvent)
    }

    for (const witnessId of lastDeath.witnessIds) {
      const witness = this.deps.getAgents().find((candidate) => candidate.state.id === witnessId)
      if (!witness || witness.state.cult) continue
      rollInsanity(
        witness,
        `I witnessed ${target.state.name} die, and now ${sourceName} has brought them back. My mind cannot hold both.`,
        target.state.id
      )
    }

    if (includeExecuteVoterInsanity && lastDeath.executeVoterIds) {
      for (const voterId of lastDeath.executeVoterIds) {
        const voter = this.deps.getAgents().find((candidate) => candidate.state.id === voterId)
        if (!voter) continue
        rollInsanity(
          voter,
          `I voted to execute ${target.state.name}, and ${sourceName} has undone that sentence. The guilt of it has shattered me.`,
          target.state.id
        )
      }
    }

    target.state.lastDeath = undefined
    return insaneCount
  }

  public beginDeityConversation(
    targetAgentId: string,
    deityNameOverride?: string
  ): { success: boolean; message: string; deityName?: string; agentName?: string } {
    if (!this.powerOpen('speak')) return { success: false, message: this.lockedMessage('speak') }
    if (this.state.godInterventionCredits <= 0) {
      return { success: false, message: 'No worship or cult rite has invoked a deity.' }
    }
    const target = this.deps.getAgents().find((agent) => agent.state.id === targetAgentId)
    if (!target || !target.state.alive) return { success: false, message: 'Select a living villager.' }
    if (this.state.activeDeityConversations.has(targetAgentId)) {
      return { success: false, message: 'A conversation with this villager is already open.' }
    }
    const deityName = deityNameOverride?.trim() || this.chooseDeityName(target)
    this.state.godInterventionCredits--
    this.state.activeDeityConversations.set(targetAgentId, { deityName, turns: [] })
    return { success: true, message: `${deityName} opens a direct line to ${target.state.name}.`, deityName, agentName: target.state.name }
  }

  public async sendDeityMessage(
    targetAgentId: string,
    message: string
  ): Promise<{ success: boolean; message: string; agentReply?: string }> {
    const conversation = this.state.activeDeityConversations.get(targetAgentId)
    const target = this.deps.getAgents().find((agent) => agent.state.id === targetAgentId)
    if (!conversation || !target) return { success: false, message: 'No open deity conversation with this villager.' }
    const spoken = message.trim()
    if (!spoken) return { success: false, message: 'Say something to the villager.' }

    conversation.turns.push({ speaker: conversation.deityName, dialogue: spoken })

    const transcript = conversation.turns
      .map((turn) => `${turn.speaker}: ${turn.dialogue}`)
      .join('\n')
    const prompt = `${obsessionLines(target.state, this.deps.getAgents().map((a) => a.state))}Your religious stance: ${target.state.beliefSystem.religiousStance}. Sanity: ${target.state.sanity}/100.${target.state.beliefSystem.deities.length > 0 ? ` Deity beliefs: ${target.state.beliefSystem.deities.map((deity) => `${deity.name} (${deity.confidence.toFixed(0)}%)`).join(', ')}.` : ' You have no named deity belief yet.'}\nYou hear a voice claiming to be ${conversation.deityName} speaking directly to you.\nConversation so far:\n${transcript}\nRespond to what ${conversation.deityName} just said.`

    let agentReply: string
    if (!this.deps.aiProvider?.isAvailable()) {
      agentReply = target.state.beliefSystem.religiousStance === 'believer'
        ? `I... I hear you. Forgive me, I don't know how to answer a god.`
        : `I don't... I don't understand. Is this truly happening?`
    } else {
      try {
        agentReply = await this.deps.runLLMRequestWithRetry(
          target.state.id,
          `${target.state.name} deity conversation reply`,
          () => this.deps.aiProvider!.respondToDeity(target.state.name, prompt),
          3
        )
        if (!agentReply) throw new Error('empty reply')
      } catch (error) {
        console.warn('[AgentManager] Deity conversation reply failed; using fallback.', error)
        llmLog.fallback(target.state.name, 'reply to a god')
        agentReply = target.state.beliefSystem.religiousStance === 'believer'
          ? `I... I hear you. Forgive me, I don't know how to answer a god.`
          : `I don't... I don't understand. Is this truly happening?`
      }
    }
    conversation.turns.push({ speaker: target.state.name, dialogue: agentReply })
    return { success: true, message: 'The villager responds.', agentReply }
  }

  public endDeityConversation(
    targetAgentId: string
  ): { success: boolean; message: string; becameInsane?: boolean; believerStrengthened?: boolean } {
    const conversation = this.state.activeDeityConversations.get(targetAgentId)
    const target = this.deps.getAgents().find((agent) => agent.state.id === targetAgentId)
    this.state.activeDeityConversations.delete(targetAgentId)
    if (!conversation || !target) return { success: false, message: 'No open deity conversation with this villager.' }
    this.deps.voiceHeard(target, conversation.deityName, conversation.turns.filter((turn) => turn.speaker === conversation.deityName).map((turn) => turn.dialogue).join(' '))

    const deityName = conversation.deityName
    const wasAlreadyInsane = Boolean(target.state.permanentInsanity)
    let becameInsane = false
    let believerStrengthened = false
    let description: string

    if (target.state.beliefSystem.religiousStance === 'believer') {
      believerStrengthened = true
      target.state.beliefSystem.faith = Math.min(100, target.state.beliefSystem.faith + 15)
      let deity = target.state.beliefSystem.deities.find(
        (candidate) => candidate.name.toLowerCase() === deityName.toLowerCase()
      )
      if (!deity) {
        deity = { name: deityName, confidence: 90, revelationCount: 1 }
        target.state.beliefSystem.deities.push(deity)
      } else {
        deity.confidence = Math.min(100, deity.confidence + 10)
        deity.revelationCount++
      }
      target.state.emotionalState = EmotionalState.DETERMINED
      target.state.lastReasoning = `${deityName} spoke to me directly. My faith is unshakable.`
      description = `${deityName} conversed directly with ${target.state.name}, a devout believer; their faith has deepened further.`
    } else if (!wasAlreadyInsane) {
      becameInsane = true
      target.state.permanentInsanity = {
        causedAtMinute: this.deps.getAbsoluteMinute(),
        source: 'divine_manifestation',
        reason: `Conversed directly with ${deityName} while a non-believer`,
      }
      target.state.emotionalState = EmotionalState.PANICKED
      target.state.lastReasoning = `${deityName} spoke to me though I never believed. My mind could not bear it.`
      this.deps.dailySchedules.delete(target.state.id)
      this.deps.scheduleCursors.delete(target.state.id)
      this.deps.activeBlocks.delete(target.state.id)
      description = `${deityName} conversed directly with ${target.state.name}, a non-believer; unable to reconcile the encounter, they entered permanent insanity.`
    } else {
      description = `${deityName} conversed directly with ${target.state.name}, who was already permanently insane; the encounter reinforced their broken state.`
    }

    this.state.godInterventionCredits = Math.max(0, this.state.godInterventionCredits)
    const event = this.deps.eventBus.emit({
      type: 'god_intervention',
      agentId: 'world',
      targetId: target.state.id,
      actionType: ActionType.IDLE,
      outcome: 'converse',
      description,
      causationIds: [],
      worldStateDelta: {
        ability: 'converse',
        deityName,
        targetAgentId: target.state.id,
        transcript: conversation.turns,
        permanentInsanity: becameInsane,
        believerStrengthened,
      },
      observers: [target.state.id],
    })
    target.addRecentMemory(event)
    if (believerStrengthened) this.deps.maybeTriggerWillingCultJoin(target, deityName, event.id)
    const transcriptText = conversation.turns.map((turn) => `${turn.speaker}: "${turn.dialogue}"`).join('\n')
    this.deps.story.queueFirstDeityAbilityMoment(
      'converse',
      `${description}\n\nTranscript of the conversation:\n${transcriptText}`,
      target.state.id,
      event.id
    )
    return {
      success: true,
      message: becameInsane
        ? `${target.state.name} could not bear the direct encounter and lost their sanity.`
        : believerStrengthened
          ? `${target.state.name}'s faith has grown stronger.`
          : `${target.state.name} remains permanently insane after the encounter.`,
      becameInsane,
      believerStrengthened,
    }
  }

  public seedInitialChristianCult(): void {
    const priest = this.deps.getAgents().find((agent) => agent.state.alive && agent.state.currentJob === 'Priest')
    if (!priest || priest.state.cult) return

    const cult = {
      id: `cult_christian_${priest.state.id}`,
      name: 'The Church of Christ',
      role: 'founder' as const,
      joinedAtMinute: 0,
      joinMethod: 'founded' as const,
    }
    const seedBeliever = (agent: Agent): void => {
      agent.state.beliefSystem.religiousStance = 'believer'
      agent.state.beliefSystem.faith = Math.max(60, agent.state.beliefSystem.faith)
      let deity = agent.state.beliefSystem.deities.find((candidate) => /^christ$/i.test(candidate.name))
      if (!deity) {
        deity = { name: 'Christ', confidence: 75, revelationCount: 1 }
        agent.state.beliefSystem.deities.push(deity)
      } else {
        deity.confidence = Math.max(75, deity.confidence)
      }
      // If this founding member happened to be picked as the village's
      // initial atheist (chosen purely by lowest starting faith, regardless
      // of job) before this seeding overwrote their worldview, their reveal
      // flag would otherwise stay stuck at false forever, permanently
      // hiding an overtly devout Church founder's beliefs in the debug GUI.
      agent.state.religiousStanceRevealed = true
    }

    priest.state.cult = cult
    seedBeliever(priest)
    priest.state.cultAgendas = this.deps.createCultLeaderAgendas(priest)

    const candidates = this.deps.getAgents().filter((agent) =>
      agent.state.alive &&
      agent.state.id !== priest.state.id &&
      !agent.state.cult &&
      !this.deps.isConversionImmune(agent)
    )
    for (let i = candidates.length - 1; i > 0; i--) {
      const swapIndex = Math.floor(Math.random() * (i + 1))
      ;[candidates[i], candidates[swapIndex]] = [candidates[swapIndex], candidates[i]]
    }
    const memberCount = Math.min(candidates.length, 2 + Math.round(Math.random()))
    const members = candidates.slice(0, memberCount)
    for (const member of members) {
      member.state.cult = {
        id: cult.id,
        name: cult.name,
        role: 'member',
        joinedAtMinute: 0,
        recruitedByAgentId: priest.state.id,
        joinMethod: 'founded',
      }
      member.state.antiCultGroup = undefined
      seedBeliever(member)
    }

    const event = this.deps.eventBus.emit({
      type: 'cult_formed',
      agentId: priest.state.id,
      actionType: ActionType.IDLE,
      outcome: 'founded',
      description: `${priest.state.name} leads ${cult.name}, already an established congregation of ${members.length + 1} at the village's founding.`,
      causationIds: [],
      worldStateDelta: {
        cultId: cult.id,
        cultName: cult.name,
        role: 'founder',
        memberIds: members.map((member) => member.state.id),
      },
      observers: [priest.state.id, ...members.map((member) => member.state.id)],
    })
    priest.addRecentMemory(event)
    for (const member of members) member.addRecentMemory(event)
  }

  public ensureDailyPropheticClaim(): void {
    if (!this.deps.aiProvider?.isAvailable() || this.deps.isLLMRequestInFlight() || this.deps.story.hasPendingNarrations()) return
    if (this.state.lastDailyPropheticClaimDay >= this.deps.getCurrentDay()) return
    const prophet = this.state.prophetAgentId
      ? this.deps.getAgents().find((agent) => agent.state.id === this.state.prophetAgentId && agent.state.alive)
      : undefined
    if (!prophet || prophet.state.currentJob !== 'Prophet') return

    const claimDay = this.deps.getCurrentDay()
    const deityName = this.chooseDeityName(prophet)
    const promise = (async () => {
      let claim: string
      try {
        claim = await this.deps.runLLMRequestWithRetry(
          prophet.state.id,
          `${prophet.state.name} daily prophetic claim`,
          () => this.deps.aiProvider!.generateDailyPropheticClaim(
            prophet.state.name,
            this.deps.promptBuilder.buildDailyPropheticClaimPrompt(prophet, this.deps.getAgents(), claimDay)
          ),
          4
        )
      } catch (error) {
        if (this.deps.isAgentRefreshCancellation(error)) return
        console.warn(`[AgentManager] ${prophet.state.name}'s daily prophecy failed after four attempts; using a fallback claim.`, error)
        llmLog.fallback(prophet.state.name, 'prophecy')
        claim = `${prophet.state.name} foresees that an overlooked sign near the village center will become important before this day is over.`
      }
      if (!prophet.state.alive || this.deps.getCurrentDay() !== claimDay) return
      claim = claim.replace(/\b(?:must be killed|must die|kill someone|sacrifice someone)\b/gi, 'must be protected')
      const event = this.deps.eventBus.emit({
        type: 'daily_prophecy',
        agentId: prophet.state.id,
        actionType: ActionType.PREACH,
        outcome: 'claimed',
        description: `${prophet.state.name} made the day's prophetic claim: "${claim}"`,
        causationIds: [],
        worldStateDelta: { day: claimDay, deityName },
        observers: [prophet.state.id],
      })
      const rumour = this.deps.createRumour(claim, 'invented', prophet.state.id, event.id, 0.55, undefined, {
        kind: 'divine',
        deityName,
        description: `${prophet.state.name} attributes the daily prophecy to ${deityName}`,
      })
      this.deps.registerAgentCreatedRumour(rumour, prophet, 'invented')
      prophet.addRecentMemory(event)
      this.state.lastDailyPropheticClaimDay = claimDay
    })()

    this.deps.setLLMRequestInFlight(true)
    this.deps.pendingActivityLabels.set(prophet.state.id, 'forming a daily prophecy')
    this.deps.pendingDecisions.set(prophet.state.id, promise)
    promise.finally(() => {
      this.deps.pendingDecisions.delete(prophet.state.id)
      this.deps.pendingActivityLabels.delete(prophet.state.id)
      this.deps.setLLMRequestInFlight(false)
    })
  }

  public ensureBelieverPrayerBlock(agent: Agent, blocks: ScheduleBlock[], minuteOfDay: number): ScheduleBlock[] {
    if (agent.state.beliefSystem.religiousStance !== 'believer' || blocks.some((block) => block.action === 'pray')) {
      return blocks
    }
    const candidateIndex = blocks.findIndex((block) =>
      block.startMinute >= minuteOfDay && block.durationMinutes >= 30 &&
      ['idle', 'rest', 'work', 'talk'].includes(block.action)
    )
    const prayerTarget = this.deps.findBuildingOfType(agent, 'church')?.name ?? null
    if (candidateIndex >= 0) {
      const candidate = blocks[candidateIndex]
      const prayerDuration = Math.min(20, candidate.durationMinutes)
      const prayer: ScheduleBlock = {
        id: `${candidate.id}_prayer`,
        startMinute: candidate.startMinute,
        durationMinutes: prayerDuration,
        action: 'pray',
        target: prayerTarget,
        reasoning: 'Setting aside time to pray as part of daily religious practice',
        dialogue: '',
        emotionalState: candidate.emotionalState,
      }
      const remainder = candidate.durationMinutes - prayerDuration
      return [
        ...blocks.slice(0, candidateIndex), prayer,
        ...(remainder >= 5 ? [{
          ...candidate,
          id: `${candidate.id}_after_prayer`,
          startMinute: candidate.startMinute + prayerDuration,
          durationMinutes: remainder,
        }] : []),
        ...blocks.slice(candidateIndex + 1),
      ]
    }
    const lastEnd = Math.max(minuteOfDay, ...blocks.map((block) => block.startMinute + block.durationMinutes))
    return lastEnd + 15 <= 1440 ? [...blocks, {
      id: `prayer_${agent.state.id}_${this.deps.getCurrentDay()}`,
      startMinute: lastEnd,
      durationMinutes: 15,
      action: 'pray',
      target: prayerTarget,
      reasoning: 'Praying before the day ends as part of daily religious practice',
      dialogue: '',
      emotionalState: 'neutral',
    }] : blocks
  }

  public prioritizePropheticTasks(): void {
    if (this.deps.isCourtActive()) return
    for (const prophet of this.deps.getAgents().filter((agent) =>
      agent.state.alive && (agent.state.currentJob === 'Prophet' || agent.state.secretProphet)
    )) {
      const queue = this.deps.decisionQueue.get(prophet.state.id) ?? []
      const hasDivineWork = queue.some((trigger) =>
        trigger.type === 'prophecy' || trigger.type === 'prophetic_task'
      )
      if (!hasDivineWork) continue
      const active = this.deps.activeBlocks.get(prophet.state.id)
      if (active?.propheticTask) continue

      const partnerId = prophet.getConversationPartnerId()
      const partner = partnerId
        ? this.deps.getAgents().find((agent) => agent.state.id === partnerId)
        : undefined
      if (partner) this.deps.conversationManager.closeConversation(prophet, partner)
      else prophet.closeActiveConversation()
      this.deps.activeBlocks.delete(prophet.state.id)
      prophet.state.path = []
      prophet.state.pathIndex = 0
      prophet.state.lastReasoning = 'Pausing ordinary activity to prioritize a divine command.'
    }
  }

  public enforceProphetVocation(): void {
    for (const prophet of this.deps.getAgents().filter((agent) =>
      agent.state.alive && agent.state.currentJob === 'Prophet'
    )) {
      const replacementAction = prophet.state.cult ? 'preach' : 'pray'
      const replacementReason = prophet.state.cult
        ? `Serving as leader of ${prophet.state.cult.name} instead of returning to secular work`
        : 'Devoting former working hours to prayer and divine responsibilities'
      const active = this.deps.activeBlocks.get(prophet.state.id)
      if (active?.action.action === 'work') {
        this.deps.activeBlocks.delete(prophet.state.id)
        this.deps.startBlock(prophet, {
          ...active.action,
          action: replacementAction,
          target: this.deps.findBuildingOfType(prophet, 'church')?.name ?? null,
          reasoning: replacementReason,
          dialogue: '',
        }, [active.eventId])
      }
      const schedule = this.deps.dailySchedules.get(prophet.state.id)
      if (schedule) {
        schedule.blocks = schedule.blocks.map((block) => block.action === 'work' ? {
          ...block,
          action: replacementAction,
          target: this.deps.findBuildingOfType(prophet, 'church')?.name ?? null,
          reasoning: replacementReason,
          dialogue: '',
        } : block)
      }
    }
  }

  public buildFallbackPropheticInterpretation(
    prophet: Agent,
    revelation: Rumour,
    deityName: string
  ): PropheticInterpretation {
    const command = revelation.text.trim()
    const otherVillagers = this.deps.getAgents()
      .filter((candidate) => candidate.state.alive && candidate.state.id !== prophet.state.id)
      .sort((first, second) => {
        const firstRelationship = prophet.state.relationships.find((entry) => entry.agentId === first.state.id)?.strength ?? 50
        const secondRelationship = prophet.state.relationships.find((entry) => entry.agentId === second.state.id)?.strength ?? 50
        return firstRelationship - secondRelationship
      })
    const target = otherVillagers[0]
    const demandsSacrifice = /\b(?:sacrifice|must die|must be killed|kill someone|choose someone to die)\b/i.test(command)
    const demandsSummon = /\b(?:summon|summoning ritual)\b/i.test(command)
    const requestsCult = /\b(?:cult|fellowship|sect|religious (?:group|order)|gather followers)\b/i.test(command)
    const tasks: PropheticTask[] = []
    if (requestsCult) {
      tasks.push({
        kind: 'form_cult',
        target: null,
        cultName: `The Fellowship of ${prophet.state.name.split(' ')[0]}`,
        reasoning: `Organize followers to respond to ${deityName}'s command`,
      })
    }
    if (demandsSacrifice && target) {
      tasks.push({
        kind: 'sacrifice',
        target: target.state.name,
        reasoning: `Select ${target.state.name} as the sacrifice demanded by the revelation`,
      })
    }
    if (demandsSummon && prophet.state.cult && ['leader', 'founder'].includes(prophet.state.cult.role)) {
      const location = this.deps.findEmptySummoningBuilding(undefined, undefined, prophet.state.cult.id)
      if (location) {
        tasks.push({
          kind: 'summon',
          target: location.name,
          reasoning: `Gather the cult at ${location.name} and perform the summoning ritual commanded by ${deityName}`,
        })
      }
    }
    if (tasks.length === 0) {
      tasks.push({
        kind: target ? 'warn' : 'investigate',
        target: target?.state.name ?? null,
        reasoning: `Act on and investigate the divine warning delivered by ${deityName}`,
      })
    }
    const derivedClaims = demandsSummon
      ? [`${prophet.state.name} believes ${deityName} has commanded the cult to perform a summoning ritual immediately.`]
      : demandsSacrifice && target
      ? [`${prophet.state.name} believes ${deityName} demands that ${target.state.name} be sacrificed to protect the village.`]
      : [`${prophet.state.name} believes ${deityName} delivered an urgent warning that requires action in the village.`]
    return {
      response: `I accept this as a command from ${deityName} and will act on the parts I understand: ${command}`,
      emotionalState: demandsSacrifice ? 'determined' : 'afraid',
      derivedClaims,
      tasks: tasks.slice(0, 3),
    }
  }

  public maybeResolveReligiousConversion(event: SimulationEvent): void {
    if (!event.targetId || !/consider faith|believe in god|open your heart to|accept (?:god|the divine)/i.test(event.description)) return
    const believer = this.deps.getAgents().find((agent) => agent.state.id === event.agentId)
    const target = this.deps.getAgents().find((agent) => agent.state.id === event.targetId)
    if (
      !believer ||
      !target ||
      believer.state.beliefSystem.religiousStance !== 'believer' ||
      target.state.beliefSystem.religiousStance !== 'undecided'
    ) return
    const chance = Math.max(0.05, Math.min(0.75,
      0.15 + believer.state.personality.friendliness * 0.25 + believer.state.beliefSystem.faith / 250 +
      target.state.personality.curiosity * 0.2 - target.state.personality.caution * 0.15
    ))
    if (Math.random() < chance) {
      const formerStance = target.state.beliefSystem.religiousStance
      target.state.beliefSystem.religiousStance = 'believer'
      target.state.beliefSystem.faith = Math.max(25, target.state.beliefSystem.faith)
      const conversion = this.deps.eventBus.emit({
        type: 'religious_conversion', agentId: target.state.id, targetId: believer.state.id,
        actionType: ActionType.TALK, outcome: 'converted',
        description: `${target.state.name} converted from ${formerStance} to believer after speaking with ${believer.state.name}.`,
        causationIds: [event.id], worldStateDelta: { formerStance, religiousStance: 'believer' },
        observers: [believer.state.id, target.state.id],
      })
      believer.addRecentMemory(conversion)
      target.addRecentMemory(conversion)
      return
    }
    const attackChance = Math.min(0.3,
      believer.state.personality.aggression * 0.22 + believer.state.beliefSystem.faith / 1000 - believer.state.personality.caution * 0.1
    )
    if (Math.random() < attackChance && believer.distanceTo(target.state) <= 4) {
      this.deps.agentInteraction.handleAttack(believer, target, this.deps.getAgents())
    }
  }

  public maybeTriggerReligiousFervour(
    agent: Agent,
    rumour: Rumour,
    belief: Rumour['beliefs'][number]
  ): void {
    if (
      rumour.status === 'resolved' ||
      rumour.provenance.kind !== 'divine' ||
      belief.stance !== 'believer'
    ) return
    const deityConfidence = agent.state.beliefSystem.deities.find(
      (deity) => deity.name === (rumour.provenance.deityName ?? 'The Divine')
    )?.confidence ?? 0
    if (agent.state.beliefSystem.faith < 100 && deityConfidence < 100) return

    const target = this.deps.findAccusedAgent(rumour)
    if (!target?.state.alive || target.state.id === agent.state.id) return
    const fervourKey = `${rumour.id}:${agent.state.id}`
    if (
      this.state.religiousFervourCompletedKeys.has(fervourKey) ||
      this.state.religiousFervourIdeas.has(fervourKey)
    ) return

    const now = this.deps.getAbsoluteMinute()
    const believedForMinutes = Math.max(
      0,
      (this.deps.simManager.getSimTime() - belief.formedAt) / 6000
    )
    this.state.religiousFervourIdeas.set(fervourKey, {
      agentId: agent.state.id,
      rumourId: rumour.id,
      believedAtMinute: now - believedForMinutes,
      lastRollMinute: now,
    })
  }

  public updateReligiousRadicalisation(): void {
    // Register beliefs that reached full religious conviction after the claim
    // was first heard, not only beliefs that began at 100%.
    for (const rumour of this.deps.rumours.values()) {
      if (rumour.status === 'resolved' || rumour.archived || rumour.provenance.kind !== 'divine') continue
      for (const belief of rumour.beliefs) {
        const agent = this.deps.getAgents().find((candidate) => candidate.state.id === belief.agentId)
        if (agent?.state.alive) this.maybeTriggerReligiousFervour(agent, rumour, belief)
      }
    }

    const now = this.deps.getAbsoluteMinute()
    for (const [key, idea] of this.state.religiousFervourIdeas) {
      const agent = this.deps.getAgents().find((candidate) => candidate.state.id === idea.agentId && candidate.state.alive)
      const rumour = this.deps.rumours.get(idea.rumourId)
      const belief = rumour?.beliefs.find((candidate) => candidate.agentId === idea.agentId)
      const target = rumour ? this.deps.findAccusedAgent(rumour) : undefined
      const deityConfidence = agent && rumour
        ? agent.state.beliefSystem.deities.find(
            (deity) => deity.name === (rumour.provenance.deityName ?? 'The Divine')
          )?.confidence ?? 0
        : 0
      const remainsEligible =
        agent?.state.alive &&
        rumour?.status !== 'resolved' &&
        rumour?.provenance.kind === 'divine' &&
        belief?.stance === 'believer' &&
        (agent.state.beliefSystem.faith >= 100 || deityConfidence >= 100) &&
        target?.state.alive &&
        target.state.id !== agent.state.id
      if (!remainsEligible || !agent || !rumour || !target) {
        this.state.religiousFervourIdeas.delete(key)
        continue
      }
      if (this.state.religiousFervourTargets.has(agent.state.id)) continue
      if (now - idea.lastRollMinute < 30) continue

      idea.lastRollMinute = now
      const hoursBelieved = Math.max(0, (now - idea.believedAtMinute) / 60)
      const radicalisationMultiplier = Math.min(10, 1 + hoursBelieved * 0.5)
      const attackChance = Math.min(0.5, 0.02 * radicalisationMultiplier)
      if (Math.random() > attackChance) continue

      this.state.religiousFervourIdeas.delete(key)
      this.state.religiousFervourCompletedKeys.add(key)

      this.state.religiousFervourTargets.set(agent.state.id, target.state.id)
      agent.closeActiveConversation()
      this.deps.activeBlocks.delete(agent.state.id)
      const event = this.deps.eventBus.emit({
        type: 'religious_fervour',
        agentId: agent.state.id,
        targetId: target.state.id,
        actionType: ActionType.ATTACK,
        outcome: 'pursuit',
        description: `${agent.state.name} self-radicalised after believing the divine accusation for ${hoursBelieved.toFixed(1)} hours and set out to attack ${target.state.name}: "${rumour.text}"`,
        causationIds: [],
        worldStateDelta: {
          rumourId: rumour.id,
          faith: agent.state.beliefSystem.faith,
          hoursBelieved,
          radicalisationMultiplier,
          attackChance,
        },
        observers: [agent.state.id],
      })
      agent.addRecentMemory(event)
    }
  }

  public advanceReligiousFervour(): void {
    for (const [agentId, targetId] of this.state.religiousFervourTargets) {
      const agent = this.deps.getAgents().find((candidate) => candidate.state.id === agentId && candidate.state.alive)
      const target = this.deps.getAgents().find((candidate) => candidate.state.id === targetId && candidate.state.alive)
      if (!agent || !target) {
        this.state.religiousFervourTargets.delete(agentId)
        continue
      }
      if (this.deps.activeBlocks.get(agentId)?.action.action === 'sleep') continue

      if (agent.distanceTo(target.state) <= 4) {
        this.deps.activeBlocks.delete(agentId)
        this.state.religiousFervourTargets.delete(agentId)
        this.deps.startBlock(agent, {
          action: 'attack',
          target: target.state.name,
          reasoning: `Attacking ${target.state.name} in religious fervour`,
          dialogue: '',
          emotionalState: 'angry',
          durationMinutes: 5,
        })
        continue
      }

      const active = this.deps.activeBlocks.get(agentId)
      const needsNewPath =
        !active?.religiousFervour ||
        agent.state.path.length === 0 ||
        agent.state.pathIndex >= agent.state.path.length
      if (!needsNewPath) continue
      this.deps.activeBlocks.delete(agentId)
      this.deps.startBlock(agent, {
        action: 'move',
        target: target.state.name,
        reasoning: `Pursuing ${target.state.name} in religious fervour`,
        dialogue: '',
        emotionalState: 'angry',
        durationMinutes: 240,
      })
      const pursuit = this.deps.activeBlocks.get(agentId)
      if (pursuit) pursuit.religiousFervour = true
    }
  }

  public chooseDeityName(agent: Agent): string {
    const existing = [...agent.state.beliefSystem.deities]
      .sort((first, second) => second.confidence - first.confidence)[0]
    if (existing) return existing.name
    const names = ['The Watcher', 'The Lantern', 'The River Spirit', 'The Quiet Voice', 'The Sky Keeper']
    return names[Math.floor(Math.random() * names.length)]
  }

  public priestCorruptionChance(priest: Agent): number {
    const state = priest.state
    const faithGuard = state.beliefSystem.faith / 100
    const cautionGuard = state.personality.caution
    const sanityWeakness = (100 - state.sanity) / 100
    const curiosityLure = state.personality.curiosity
    const chance = 0.45 - faithGuard * 0.25 - cautionGuard * 0.15 + sanityWeakness * 0.25 + curiosityLure * 0.1
    return Math.max(0.05, Math.min(0.8, chance))
  }

  public maybeAppointProphet(agent: Agent, rumour: Rumour, deityName: string): void {
    if (rumour.origin !== 'whisper' || rumour.provenance.kind !== 'divine') return
    if (!this.deps.pacingAllows('prophet')) return // too early for anyone to be taken
    if (this.state.prophetAgentId) {
      const incumbent = this.deps.getAgents().find((candidate) => candidate.state.id === this.state.prophetAgentId)
      if (incumbent?.state.alive) return
      this.state.prophetAgentId = null
      this.state.prophetVacantAfterDeath = true
    }

    const isExistingCultLeader = agent.state.cult?.role === 'founder' || agent.state.cult?.role === 'leader'
    const isChurchOfChrist = agent.state.cult?.id.startsWith('cult_christian_') ?? false
    const goesSecret = isExistingCultLeader
    if (goesSecret && Math.random() >= this.priestCorruptionChance(agent)) {
      const resistedEvent = this.deps.eventBus.emit({
        type: 'prophet_appointed',
        agentId: agent.state.id,
        actionType: ActionType.IDLE,
        outcome: 'resisted',
        description: `${agent.state.name} felt something old and hungry stir behind the words "${rumour.text}", and clutched their faith against it.`,
        causationIds: [],
        worldStateDelta: { rumourId: rumour.id, deityName, resisted: true },
        observers: [agent.state.id],
      })
      agent.addRecentMemory(resistedEvent)
      return
    }

    this.state.prophetAgentId = agent.state.id
    this.state.prophetVacantAfterDeath = false
    this.state.lastDailyPropheticClaimDay = this.deps.getCurrentDay()
    const formerJob = agent.state.currentJob
    agent.state.prophetFormerJob = formerJob
    if (goesSecret) {
      agent.state.secretProphet = true
    } else {
      agent.state.currentJob = 'Prophet'
    }
    const partnerId = agent.getConversationPartnerId()
    const partner = partnerId ? this.deps.getAgents().find((candidate) => candidate.state.id === partnerId) : undefined
    if (partner) this.deps.conversationManager.closeConversation(agent, partner)
    else agent.closeActiveConversation()
    agent.state.path = []
    agent.state.pathIndex = 0
    this.deps.dailySchedules.delete(agent.state.id)
    this.deps.scheduleCursors.delete(agent.state.id)
    this.deps.decisionQueue.set(agent.state.id, [])
    if (!this.deps.isCourtActive()) this.deps.activeBlocks.delete(agent.state.id)
    const event = this.deps.eventBus.emit({
      type: 'prophet_appointed',
      agentId: agent.state.id,
      actionType: ActionType.IDLE,
      outcome: goesSecret ? 'became_secret_prophet' : 'became_prophet',
      description: goesSecret
        ? `${agent.state.name} still carries on as ${formerJob ?? 'before'}, but something else now looks out through their eyes -- they knelt in secret and submitted to the voice of ${deityName}, which had whispered: "${rumour.text}"`
        : `${agent.state.name} knelt and submitted to the voice of ${deityName}, which had whispered: "${rumour.text}" -- and became the village's Prophet.`,
      causationIds: [],
      worldStateDelta: {
        rumourId: rumour.id,
        formerJob,
        currentJob: agent.state.currentJob,
        deityName,
        secret: goesSecret,
      },
      observers: [agent.state.id],
    })
    this.deps.story.queueStoryMoment(
      isChurchOfChrist ? 'priest_corrupted' : goesSecret ? 'cult_leader_corrupted' : 'prophet_appointed',
      agent.state.name,
      isChurchOfChrist
        ? `${agent.state.name}, the village's own Priest and founder of The Church of Christ, secretly submitted to a whispered demand from ${deityName} -- "${rumour.text}" -- and accepted whatever forbidden truth it promised in return. To their congregation nothing appears to change; in private they now serve a far older and hungrier truth.`
        : goesSecret
        ? `${agent.state.name}, already the secret leader of ${agent.state.cult?.name ?? 'a hidden congregation'} while outwardly still working as ${formerJob ?? 'an ordinary villager'}, secretly submitted to a whispered demand from ${deityName} -- "${rumour.text}" -- and accepted whatever forbidden truth it promised in return. To their neighbours nothing appears to change; in private they now serve a far older and hungrier truth. Set this scene at their trade, not inside any church.`
        : `${agent.state.name}, a ${formerJob ?? 'commoner'} with no tie to any church or clergy, was at their ordinary work as a ${formerJob ?? 'commoner'} when they knelt where they stood and submitted to ${deityName}'s whispered demand -- "${rumour.text}" -- and became the village's Prophet, carrying whatever truth was bestowed on them in exchange. Set this scene at their trade, not inside any church.`,
      agent.state.id,
      event.id
    )
    agent.addRecentMemory(event)
    if (isChurchOfChrist) void this.corruptChurchOfChrist(agent, rumour, event.id)
    this.queuePropheticInterpretation(agent, rumour, deityName, event.id)
  }

  public async corruptChurchOfChrist(priest: Agent, rumour: Rumour, causationId: string): Promise<void> {
    const cult = priest.state.cult
    if (!cult) return
    const newName = await this.generateLovecraftianCultName(rumour.text)
    const deityName = rumour.provenance.deityName ?? 'The Divine'
    const corruptedFlock: Agent[] = []
    for (const member of this.deps.getAgents()) {
      if (member.state.cult?.id !== cult.id) continue
      member.state.cult.name = newName
      // The priest submitted first and is corrupted no less than the flock
      // that followed him, so his own belief in Christ takes the same heavy
      // hit -- only the "still an ordinary congregant" bookkeeping below is
      // priest-specific.
      const christDeity = member.state.beliefSystem.deities.find((candidate) => /^christ$/i.test(candidate.name))
      if (christDeity) christDeity.confidence = Math.max(0, christDeity.confidence - 65)
      let corruptedDeity = member.state.beliefSystem.deities.find((candidate) => candidate.name === deityName)
      if (!corruptedDeity) {
        corruptedDeity = { name: deityName, confidence: 35, revelationCount: 0 }
        member.state.beliefSystem.deities.push(corruptedDeity)
      } else {
        corruptedDeity.confidence = Math.min(100, corruptedDeity.confidence + 20)
      }
      corruptedDeity.revelationCount++
      if (member.state.id === priest.state.id) continue
      corruptedFlock.push(member)
    }
    cult.role = 'leader'
    priest.state.cultAgendas = this.deps.createCultLeaderAgendas(priest)
    const event = this.deps.eventBus.emit({
      type: 'cult_formed',
      agentId: priest.state.id,
      actionType: ActionType.TALK,
      outcome: 'corrupted',
      description: `In secret, ${priest.state.name} refounded the congregation of The Church of Christ as "${newName}" -- the price of the forbidden truth ${deityName} bestowed on ${pronounsOf(priest.state).object} after ${pronounsOf(priest.state).subject} submitted to the whisper: "${rumour.text}"`,
      causationIds: [causationId],
      worldStateDelta: { cultId: cult.id, cultName: newName, formerName: 'The Church of Christ', role: 'leader', secret: true },
      observers: [priest.state.id],
    })
    this.deps.story.queueStoryMoment(
      'church_corrupted',
      newName,
      `In secret, ${priest.state.name}, still outwardly the devout Priest of The Church of Christ, refounded its congregation under a new and hidden name: "${newName}" -- having submitted to a whisper from ${deityName} that promised ${pronounsOf(priest.state).object} forbidden knowledge: "${rumour.text}". Its old believers now serve something far older and hungrier, and none of the village's other faithful yet suspect.`,
      priest.state.id,
      event.id
    )
    if (corruptedFlock.length > 0) {
      this.deps.story.queueStoryMoment(
        'flock_corrupted',
        newName,
        `The moment ${priest.state.name} refounded The Church of Christ as "${newName}", every one of its ${corruptedFlock.length} remaining original congregants -- ${corruptedFlock.map((member) => member.state.name).join(', ')} -- had their own faith silently turned along with his. None of them know it happened; each still believes they worship Christ.`,
        priest.state.id,
        event.id
      )
    }
    priest.addRecentMemory(event)
  }

  public static readonly INNSMOUTH_CULT_NAMES = [
    'The Esoteric Order of the Deep',
    'Children of the Drowned Star',
    'The Sunken Covenant',
    'Brethren of the Black Tide',
    'The Order of the Weeping Fathom',
    'Congregation of the Deep Ones',
    'The Whispering Undertow',
  ]

  public async generateLovecraftianCultName(revelationText: string): Promise<string> {
    const fallback = ReligionSystem.INNSMOUTH_CULT_NAMES[
      Math.floor(Math.random() * ReligionSystem.INNSMOUTH_CULT_NAMES.length)
    ]
    if (this.deps.aiProvider?.isAvailable()) {
      try {
        return await this.deps.aiProvider.generateCultName(
          `A pious village priest has secretly abandoned their old faith for something ancient, oceanic, and inhuman, in the style of H. P. Lovecraft's Innsmouth`,
          revelationText
        )
      } catch (error) {
        console.warn('[AgentManager] Lovecraftian cult name generation failed; using curated fallback.', error)
        llmLog.fallback(VILLAGE, 'cult name')
      }
    }
    return fallback
  }

  public queuePropheticInterpretation(
    agent: Agent,
    rumour: Rumour,
    deityName: string,
    eventId?: string
  ): void {
    if (this.state.interpretedProphecyRumourIds.has(rumour.id)) return
    this.state.interpretedProphecyRumourIds.add(rumour.id)
    const partnerId = agent.getConversationPartnerId()
    const partner = partnerId ? this.deps.getAgents().find((candidate) => candidate.state.id === partnerId) : undefined
    if (partner) this.deps.conversationManager.closeConversation(agent, partner)
    else agent.closeActiveConversation()
    agent.state.path = []
    agent.state.pathIndex = 0
    this.deps.activeBlocks.delete(agent.state.id)
    this.deps.dailySchedules.delete(agent.state.id)
    this.deps.scheduleCursors.delete(agent.state.id)
    this.deps.enqueueDecision(agent.state.id, {
      type: 'prophecy',
      eventId,
      causationIds: eventId ? [eventId] : [],
      description: `As the village Prophet, you believe ${deityName} spoke through this revelation. Stop everything and privately interpret what you were told before speaking or acting.`,
      rumourId: rumour.id,
    })
  }

  public async applyPropheticInterpretation(
    agent: Agent,
    revelation: Rumour,
    interpretation: PropheticInterpretation,
    causationIds: string[]
  ): Promise<AgentAction> {
    const revelationDemandsSacrifice = /\b(?:sacrifice|must die|must be killed|kill someone|choose someone to die|offer (?:a|one) (?:person|villager|life))\b/i.test(revelation.text)
    const revelationDemandsSummon = /\b(?:summon|summoning ritual)\b/i.test(revelation.text)
    const responseEvent = this.deps.eventBus.emit({
      type: 'prophecy_response',
      agentId: agent.state.id,
      actionType: ActionType.IDLE,
      outcome: 'interpreted',
      description: `${agent.state.name} privately responds to the revelation: ${interpretation.response}`,
      causationIds,
      worldStateDelta: { rumourId: revelation.id, emotionalState: interpretation.emotionalState },
      observers: [agent.state.id],
    })
    agent.addRecentMemory(responseEvent)

    const normalizedRevelation = revelation.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    for (const claimText of interpretation.derivedClaims) {
      if (!revelationDemandsSacrifice && /\b(?:sacrifice|must die|must be killed|kill someone|choose someone to die)\b/i.test(claimText)) continue
      const normalizedClaim = claimText.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
      if (!normalizedClaim || normalizedClaim === normalizedRevelation) continue
      const derived = this.deps.createRumour(
        claimText,
        'mutated',
        agent.state.id,
        responseEvent.id,
        Math.max(0.55, Math.min(0.9, revelation.credibility * 0.85)),
        revelation.id,
        {
          kind: 'mutation',
          description: `${agent.state.name} interpreted a divine revelation into a new prophetic claim`,
        }
      )
      if (!derived.relatedRumourIds.includes(revelation.id)) derived.relatedRumourIds.push(revelation.id)
      if (!revelation.relatedRumourIds.includes(derived.id)) revelation.relatedRumourIds.push(derived.id)
      this.deps.registerAgentCreatedRumour(derived, agent, 'mutated', revelation)
      if (!derived.pendingFirstShareBy.includes(agent.state.id)) {
        derived.pendingFirstShareBy.push(agent.state.id)
      }
    }

    const tasks = interpretation.tasks.filter((task) =>
      (task.kind !== 'sacrifice' || revelationDemandsSacrifice) &&
      (task.kind !== 'summon' || revelationDemandsSummon)
    )
    if (
      !agent.state.cult &&
      !tasks.some((task) => task.kind === 'form_cult')
    ) {
      const cultClaim = interpretation.derivedClaims.find((claim) =>
        /\b(?:cult|religious group|fellowship|order of followers|sect)\b/i.test(claim)
      )
      if (cultClaim) {
        tasks.unshift({
          kind: 'form_cult',
          target: null,
          cultName: await this.deps.generateCultName(cultClaim, revelation.text),
          reasoning: `Putting the prophetic claim into practice: ${cultClaim}`,
        })
      }
    }
    for (const task of tasks) {
      let target = task.target ? this.deps.findAgentByName(task.target, this.deps.getAgents()) : undefined
      if (task.kind === 'sacrifice' && (!target?.state.alive || target.state.id === agent.state.id)) {
        target = this.deps.getAgents()
          .filter((candidate) => candidate.state.alive && candidate.state.id !== agent.state.id)
          .sort((first, second) => {
            const firstRelationship = agent.state.relationships.find((entry) => entry.agentId === first.state.id)?.strength ?? 50
            const secondRelationship = agent.state.relationships.find((entry) => entry.agentId === second.state.id)?.strength ?? 50
            return firstRelationship - secondRelationship
          })[0]
      }
      if (task.kind === 'sacrifice' && !target) continue
      let resolvedTarget = target?.state.name ?? task.target
      if (task.kind === 'summon') {
        // A command that cannot be carried out should say so, not vanish: otherwise the whisper appears to
        // have done nothing at all.
        const cannot = (why: string): void => {
          const failed = this.deps.eventBus.emit({
            type: 'prophetic_task_failed',
            agentId: agent.state.id,
            actionType: ActionType.IDLE,
            outcome: 'failed',
            description: `${agent.state.name} heard the command to begin the summoning ritual, but ${why}.`,
            causationIds: [responseEvent.id],
            worldStateDelta: { rumourId: revelation.id, task: task.kind },
            observers: [agent.state.id],
          })
          agent.addRecentMemory(failed)
        }
        if (!agent.state.cult || !['leader', 'founder'].includes(agent.state.cult.role)) { cannot('only the leader of a cult can lead one'); continue }
        const location = this.deps.findEmptySummoningBuilding(task.target, undefined, agent.state.cult.id)
        if (!location) { cannot('every possible ritual site is occupied'); continue }
        const members = this.deps.getAgents().filter((candidate) => candidate.state.alive && candidate.state.cult?.id === agent.state.cult?.id).length
        if (members < 3) cannot(`${agent.state.cult.name} has only ${members} living member${members === 1 ? '' : 's'} and a summoning needs three, so the rite will fail`)
        resolvedTarget = location.name
      }
      const resolvedTask = { ...task, target: resolvedTarget }
      const selectionEvent = this.deps.eventBus.emit({
        type: 'prophetic_task_selected',
        agentId: agent.state.id,
        targetId: target?.state.id,
        actionType: ActionType.IDLE,
        outcome: 'selected',
        description: task.kind === 'sacrifice' && target
          ? `${agent.state.name} selected ${target.state.name} to die as the commanded sacrifice: ${task.reasoning}`
          : `${agent.state.name} committed to a prophetic task (${task.kind}): ${task.reasoning}`,
        causationIds: [responseEvent.id],
        worldStateDelta: { rumourId: revelation.id, task: resolvedTask },
        observers: [agent.state.id],
      })
      agent.addRecentMemory(selectionEvent)
      this.deps.enqueueDecision(agent.state.id, {
        type: 'prophetic_task',
        rumourId: revelation.id,
        targetAgentId: target?.state.id,
        propheticTask: resolvedTask,
        description: `Fulfil the command derived from the revelation: ${task.reasoning}`,
        causationIds: [responseEvent.id, selectionEvent.id],
      })
    }

    return {
      action: 'idle',
      target: null,
      reasoning: `Reflecting on the divine command: ${interpretation.response}`,
      dialogue: '',
      emotionalState: interpretation.emotionalState,
      durationMinutes: 5,
    }
  }

  public buildPropheticTaskDecision(agent: Agent, task: PropheticTask): AgentAction {
    const target = task.target ? this.deps.findAgentByName(task.target, this.deps.getAgents()) : undefined
    const nearby = target?.state.alive && agent.distanceTo(target.state) <= 4
    if (task.kind === 'sacrifice' && target?.state.alive) {
      return {
        action: nearby ? 'attack' : 'move',
        target: target.state.name,
        reasoning: `[prophetic command] ${task.reasoning}`,
        dialogue: nearby ? `The revelation demands a sacrifice, and I have chosen you.` : '',
        emotionalState: 'determined',
        durationMinutes: nearby ? 5 : 30,
      }
    }
    if (['warn', 'protect', 'convert'].includes(task.kind) && target?.state.alive) {
      return {
        action: nearby ? 'talk' : 'move',
        target: target.state.name,
        reasoning: `[prophetic command] ${task.reasoning}`,
        dialogue: nearby ? `I need to tell you what the revelation has led me to believe.` : '',
        emotionalState: task.kind === 'protect' ? 'determined' : 'excited',
        durationMinutes: nearby ? 15 : 30,
      }
    }
    if (task.kind === 'form_cult') {
      return {
        action: 'idle',
        target: null,
        reasoning: `[prophetic command] Founding ${task.cultName || 'a new religious movement'}: ${task.reasoning}`,
        dialogue: '',
        emotionalState: 'determined',
        durationMinutes: 30,
      }
    }
    if (task.kind === 'summon') {
      return {
        action: 'summon',
        target: task.target,
        reasoning: `[prophetic command] ${task.reasoning}`,
        dialogue: '',
        emotionalState: 'determined',
        durationMinutes: 60,
      }
    }
    return {
      action: task.kind === 'gather' ? 'gather' : 'investigate',
      target: task.target,
      reasoning: `[prophetic command] ${task.reasoning}`,
      dialogue: '',
      emotionalState: 'determined',
      durationMinutes: 30,
    }
  }

  public reconcileProphetAppointment(): void {
    if (this.state.prophetAgentId) {
      const appointed = this.deps.getAgents().find((agent) => agent.state.id === this.state.prophetAgentId)
      if (appointed?.state.alive) return
      this.state.prophetAgentId = null
      this.state.prophetVacantAfterDeath = true
      return
    }
    // Historical revelations repair old saves only before the village has had
    // a Prophet. After a Prophet dies, succession waits for a new direct
    // divine whisper instead of recycling an old revelation.
    if (this.state.prophetVacantAfterDeath) return
    for (const rumour of this.deps.rumours.values()) {
      if (rumour.origin !== 'whisper' || rumour.provenance.kind !== 'divine') continue
      const acceptedBelief = rumour.beliefs.find((belief) =>
        belief.seeded === true && belief.stance === 'believer'
      )
      if (!acceptedBelief) continue
      const agent = this.deps.getAgents().find((candidate) =>
        candidate.state.id === acceptedBelief.agentId && candidate.state.alive
      )
      if (!agent) continue
      this.deps.applyRumourProvenanceBelief(rumour, agent, acceptedBelief, true)
      return
    }
  }

  public reconcileUninterpretedProphetRevelations(): void {
    if (!this.state.prophetAgentId) return
    const prophet = this.deps.getAgents().find((agent) => agent.state.id === this.state.prophetAgentId && agent.state.alive)
    if (!prophet) return
    const revelation = [...this.deps.rumours.values()].reverse().find((rumour) =>
      rumour.provenance.kind === 'divine' &&
      !this.state.interpretedProphecyRumourIds.has(rumour.id) &&
      rumour.beliefs.some((belief) =>
        belief.agentId === prophet.state.id && belief.seeded === true && belief.stance === 'believer'
      )
    )
    if (revelation) {
      this.queuePropheticInterpretation(
        prophet,
        revelation,
        revelation.provenance.deityName ?? 'The Divine'
      )
    }
  }

  public repairMalformedPropheticRumours(): void {
    const malformed = Array.from(this.deps.rumours.values()).filter((rumour) =>
      rumour.origin === 'mutated' &&
      rumour.provenance.description.includes('interpreted a divine revelation') &&
      /^\s*\[object Object\]\s*$/i.test(rumour.text)
    )
    if (malformed.length === 0) return

    const malformedIds = new Set(malformed.map((rumour) => rumour.id))
    const parentIds = new Set(malformed.map((rumour) => rumour.parentRumourId).filter((id): id is string => Boolean(id)))
    for (const id of malformedIds) this.deps.rumours.delete(id)
    for (const rumour of this.deps.rumours.values()) {
      rumour.relatedRumourIds = rumour.relatedRumourIds.filter((id) => !malformedIds.has(id))
    }
    for (const [agentId, triggers] of this.deps.decisionQueue) {
      this.deps.decisionQueue.set(agentId, triggers.filter((trigger) =>
        !trigger.rumourId || !malformedIds.has(trigger.rumourId)
      ))
    }

    const prophet = this.state.prophetAgentId
      ? this.deps.getAgents().find((agent) => agent.state.id === this.state.prophetAgentId && agent.state.alive)
      : undefined
    if (!prophet) return
    for (const parentId of parentIds) {
      const revelation = this.deps.rumours.get(parentId)
      if (!revelation || revelation.provenance.kind !== 'divine') continue
      this.deps.enqueueDecision(prophet.state.id, {
        type: 'prophecy',
        rumourId: revelation.id,
        description: 'Reinterpret the divine revelation because the previous derived claims were malformed.',
        causationIds: [],
      })
    }
  }

  public repairInvalidPropheticSacrifices(): void {
    const demandsSacrifice = (rumourId?: string): boolean => {
      const revelation = rumourId ? this.deps.rumours.get(rumourId) : undefined
      return Boolean(revelation && /\b(?:sacrifice|must die|must be killed|kill someone|choose someone to die|offer (?:a|one) (?:person|villager|life))\b/i.test(revelation.text))
    }
    const needsCultTask = new Map<string, Rumour>()

    for (const [agentId, active] of this.deps.activeBlocks) {
      if (active.propheticTask?.kind !== 'sacrifice' || demandsSacrifice(active.rumourId)) continue
      const prophet = this.deps.getAgents().find((agent) => agent.state.id === agentId)
      const revelation = active.rumourId ? this.deps.rumours.get(active.rumourId) : undefined
      this.deps.activeBlocks.delete(agentId)
      if (prophet) {
        const partnerId = prophet.getConversationPartnerId()
        const partner = partnerId ? this.deps.getAgents().find((agent) => agent.state.id === partnerId) : undefined
        if (partner) this.deps.conversationManager.closeConversation(prophet, partner)
        else prophet.closeActiveConversation()
        prophet.state.path = []
        prophet.state.pathIndex = 0
        prophet.state.lastReasoning = 'Cancelled an invented sacrifice because the divine revelation did not demand one.'
      }
      if (revelation && /\b(?:create|form|found|start|build)\b.{0,30}\b(?:cult|sect|fellowship|religious group)\b/i.test(revelation.text)) {
        needsCultTask.set(agentId, revelation)
      }
    }

    for (const [agentId, triggers] of this.deps.decisionQueue) {
      let removed = false
      const retained = triggers.filter((trigger) => {
        const invalid = trigger.propheticTask?.kind === 'sacrifice' && !demandsSacrifice(trigger.rumourId)
        if (invalid) {
          removed = true
          const revelation = trigger.rumourId ? this.deps.rumours.get(trigger.rumourId) : undefined
          if (revelation && /\b(?:create|form|found|start|build)\b.{0,30}\b(?:cult|sect|fellowship|religious group)\b/i.test(revelation.text)) {
            needsCultTask.set(agentId, revelation)
          }
        }
        return !invalid
      })
      if (removed) {
        if (retained.length > 0) this.deps.decisionQueue.set(agentId, retained)
        else this.deps.decisionQueue.delete(agentId)
      }
    }

    for (const rumour of this.deps.rumours.values()) {
      const parent = rumour.parentRumourId ? this.deps.rumours.get(rumour.parentRumourId) : undefined
      if (!parent || demandsSacrifice(parent.id)) continue
      if (!/\b(?:sacrifice|must die|must be killed|kill someone|chosen .* to die)\b/i.test(rumour.text)) continue
      if (!rumour.provenance.description.includes('interpreted a divine revelation')) continue
      rumour.status = 'resolved'
      rumour.resolvedAt = this.deps.getAbsoluteMinute()
      rumour.pendingFirstShareBy = []
      rumour.relatedRumourIds = []
      parent.relatedRumourIds = parent.relatedRumourIds.filter((id) => id !== rumour.id)
    }

    for (const [agentId, revelation] of needsCultTask) {
      const prophet = this.deps.getAgents().find((agent) => agent.state.id === agentId && agent.state.alive)
      if (!prophet || prophet.state.cult) continue
      const alreadyQueued = (this.deps.decisionQueue.get(agentId) ?? []).some((trigger) =>
        trigger.propheticTask?.kind === 'form_cult'
      )
      if (alreadyQueued) continue
      this.deps.enqueueDecision(agentId, {
        type: 'prophetic_task',
        rumourId: revelation.id,
        propheticTask: {
          kind: 'form_cult',
          target: null,
          cultName: `The Fellowship of ${prophet.state.name.split(' ')[0]}`,
          reasoning: `Fulfil the actual revelation by creating a cult: ${revelation.text}`,
        },
        description: `Create the cult requested by the revelation without inventing a sacrifice.`,
        causationIds: revelation.sourceEventId ? [revelation.sourceEventId] : [],
      })
    }
  }

  // The Entity is the end of the world and acts like it. Whenever it has no command to carry out it chooses
  // for itself what to ruin next: hunt a villager down until they are dead, or walk through a building and
  // tear it down. Nothing is spared and nothing is built; it only rests once nothing is left to destroy.
  // A user command still takes priority (commandDemon clears the block), and the Entity resumes afterwards.
  public updateDemonAutonomousBehavior(agent: Agent): void {
    if (!agent.state.alive || !agent.state.demon) return
    this.checkAnchors(agent)
    const leaves = agent.state.demon.withdrawsAtMinute
    if (leaves !== undefined && this.deps.getAbsoluteMinute() >= leaves) { this.withdrawEntity(agent); return }
    if (this.deps.activeBlocks.has(agent.state.id)) return

    const nearest = <T>(items: T[], at: (item: T) => { x: number; y: number }): T[] =>
      [...items].sort((a, b) => {
        const pa = at(a), pb = at(b)
        return Math.hypot(pa.x - agent.state.position.x, pa.y - agent.state.position.y) -
          Math.hypot(pb.x - agent.state.position.x, pb.y - agent.state.position.y)
      })
    // it does not turn on those whose worship holds it here
    const held = agent.state.demon.anchor?.cultId
    const living = nearest(
      this.deps.getAgents().filter((o) => o.state.alive && !o.state.demon && !(held && o.state.cult?.id === held)),
      (o) => o.state.position
    )
    const buildings = nearest(
      Array.from(this.deps.world.buildings.values()).filter((b) => isClosedBuilding(b) && !(held && b.type === BuildingType.CULT_SHRINE && b.cultId === held)),
      (b) => ({ x: b.position.x + b.size.x / 2, y: b.position.y + b.size.y / 2 })
    )
    // one of the few nearest, so it sweeps through the town instead of dithering on one spot
    const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * Math.min(3, items.length))]

    const hunt = living.length > 0 && (buildings.length === 0 || Math.random() < 0.6)
    if (hunt) {
      const prey = pick(living)
      const close = agent.distanceTo(prey.state) <= 4
      this.deps.startBlock(agent, {
        action: close ? 'attack' : 'move',
        target: prey.state.name,
        reasoning: `The Entity has chosen ${prey.state.name} and will not stop until they are dead.`,
        dialogue: '',
        emotionalState: 'angry',
        durationMinutes: close ? 4 : 60,
      })
      const block = this.deps.activeBlocks.get(agent.state.id)
      if (block) block.demonAttackTargetId = prey.state.id
      return
    }

    if (buildings.length > 0) {
      const building = pick(buildings)
      const centre = { x: building.position.x + building.size.x / 2, y: building.position.y + building.size.y / 2 }
      this.deps.startBlock(agent, {
        action: 'move',
        target: building.name,
        reasoning: `The Entity sets itself to ${building.name} and walks through it, leaving nothing standing.`,
        dialogue: '',
        emotionalState: 'angry',
        durationMinutes: 60,
      })
      // straight through the walls to its middle, not to the door
      agent.state.path = [centre]
      agent.state.pathIndex = 0
      return
    }

    this.deps.startBlock(agent, {
      action: 'rest',
      target: null,
      reasoning: 'Nothing is left standing. The Entity broods over the ruins.',
      dialogue: '',
      emotionalState: 'neutral',
      durationMinutes: 30,
    })
  }
}
