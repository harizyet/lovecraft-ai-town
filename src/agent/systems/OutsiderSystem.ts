import { Agent } from '@/agent/Agent'
import { ActionType, AgentAction, Building, BuildingType } from '@/types'
import { doorOf } from '@/utils/AStarPathfinder'
import { isCultist } from '@/utils/Obsession'
import { SystemDeps } from './SystemDeps'

export interface OutsiderState {
  investigatorOutsiderSpawned: boolean
  examinerOutsiderSpawned: boolean
}

export function createOutsiderState(): OutsiderState {
  return {
    investigatorOutsiderSpawned: false,
    examinerOutsiderSpawned: false,
  }
}

export class OutsiderSystem {
  constructor(private deps: SystemDeps, public readonly state: OutsiderState) {}

  maybeCreateInvestigatorOutsider(): void {
    if (this.state.investigatorOutsiderSpawned) return
    const deathIds = new Set(
      this.deps.eventBus.getHistory()
        .filter((event) => event.type === 'death' || event.outcome === 'death')
        .map((event) => event.type === 'death' ? event.agentId : event.targetId)
        .filter((agentId): agentId is string => Boolean(agentId))
    )
    for (const agent of this.deps.getAgents()) {
      if (!agent.state.alive && !agent.state.exiled) deathIds.add(agent.state.id)
    }
    if (this.deps.getAgents().length === 0 || deathIds.size < this.deps.getAgents().length * 0.5) return
    this.createOutsider('investigator')
  }

  canPriestCallExaminer(priest: Agent): boolean {
    if (this.state.examinerOutsiderSpawned || priest.state.currentJob !== 'Priest' || !priest.state.alive) return false
    const confirmedCultists = new Set(
      (priest.state.secretAffiliationKnowledge ?? [])
        .filter((entry) => entry.affiliation === 'cult')
        .map((entry) => entry.agentId)
    )
    return confirmedCultists.size >= 2
  }

  createOutsider(kind: 'investigator' | 'examiner', caller?: Agent): Agent | undefined {
    if (kind === 'investigator' ? this.state.investigatorOutsiderSpawned : this.state.examinerOutsiderSpawned) return undefined
    const woman = Math.random() < 0.4
    const baseName = kind === 'investigator'
      ? (woman ? 'Inspector Marian Vale' : 'Inspector Aldric Vale')
      : (woman ? 'Examiner Seraphine Grey' : 'Examiner Severin Grey')
    let name = baseName
    let suffix = 2
    while (this.deps.getAgents().some((agent) => agent.state.name === name)) name = `${baseName} ${suffix++}`
    const id = `outsider_${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const outsider = new Agent(
      id,
      name,
      this.deps.world,
      this.deps.simManager,
      kind === 'investigator' ? 'Investigator' : 'Examiner'
    )
    outsider.state.gender = woman ? 'female' : 'male'
    outsider.state.outsider = {
      kind,
      enteredAtMinute: this.deps.getAbsoluteMinute(),
      calledByAgentId: caller?.state.id,
    }
    if (kind === 'examiner') {
      outsider.state.beliefSystem.religiousStance = 'believer'
      outsider.state.beliefSystem.faith = Math.max(80, outsider.state.beliefSystem.faith)
      outsider.state.beliefSystem.deities = [{ name: 'God', confidence: 90, revelationCount: 0 }]
      outsider.state.knownCultGroups = (caller?.state.knownCultGroups ?? []).map((cult) => ({ ...cult }))
      outsider.state.secretAffiliationKnowledge = (caller?.state.secretAffiliationKnowledge ?? [])
        .filter((entry) => entry.affiliation === 'cult')
        .map((entry) => ({ ...entry }))
    }
    outsider.state.position = this.deps.findTownEntrance()
    this.deps.getAgents().push(outsider)
    this.deps.simManager.addAgent(outsider.state)
    this.deps.announceArrival(outsider, caller)
    this.deps.llmRequestStatuses.set(outsider.state.id, 'pending')
    if (kind === 'investigator') this.state.investigatorOutsiderSpawned = true
    else this.state.examinerOutsiderSpawned = true

    const destination = Array.from(this.deps.world.buildings.values()).find((building) =>
      building.type === (kind === 'investigator' ? BuildingType.GUARDHOUSE : BuildingType.CHURCH)
    ) ?? Array.from(this.deps.world.buildings.values()).find((building) => building.type === BuildingType.TOWN_SQUARE)
    if (destination) {
      outsider.moveTo(
        Math.round(destination.position.x + destination.size.x / 2),
        Math.round(destination.position.y + destination.size.y / 2)
      )
    }

    const witnesses = this.deps.getAgents().filter((agent) => agent.state.alive)
    const event = this.deps.eventBus.emit({
      type: 'outsider_arrival',
      agentId: outsider.state.id,
      targetId: caller?.state.id,
      actionType: ActionType.MOVE,
      outcome: `${kind}_arrived`,
      description: kind === 'investigator'
        ? `${outsider.state.name}, an Investigator from beyond the village, stepped off the evening coach to look into the cause of the recent deaths after word reached the county.`
        : `${outsider.state.name}, a Diocesan Examiner, arrived from the bishop's office to look into suspected cult activity after ${caller?.state.name ?? 'a Priest'} confirmed multiple cultists and called for aid.`,
      causationIds: [],
      worldStateDelta: {
        outsiderKind: kind,
        outsiderId: outsider.state.id,
        calledByAgentId: caller?.state.id,
      },
      observers: witnesses.map((agent) => agent.state.id),
    })
    for (const witness of witnesses) witness.addRecentMemory(event)
    this.deps.story.queueStoryMoment(
      kind === 'investigator' ? 'investigator_called' : 'examiner_called',
      outsider.state.name,
      event.description,
      outsider.state.id,
      event.id
    )
    return outsider
  }

  updateInvestigatorPatrolAndCombat(agent: Agent): void {
    if (!agent.state.alive) return
    if (agent.state.outsider?.kind === 'investigator' && !this.deps.getAgents().some((a) => a.state.alive && a.state.demon)) {
      if (this.cultConflict(agent)) return
    }

    // 1. Check for visible demons (distance <= 8)
    const demon = this.deps.getAgents().find(
      (a) => a.state.alive && a.state.demon && agent.distanceTo(a.state) <= 8
    )

    if (demon) {
      // If we see a demon, engage in combat!
      const active = this.deps.activeBlocks.get(agent.state.id)
      const distance = agent.distanceTo(demon.state)

      if (distance <= 4) {
        // Attack range!
        if (active?.action.action !== 'attack' || active.action.target !== demon.state.name) {
          // Cancel any active path/conversation
          agent.state.path = []
          agent.state.pathIndex = 0
          const partnerId = agent.getConversationPartnerId()
          if (partnerId) {
            const partner = this.deps.getAgents().find((a) => a.state.id === partnerId)
            if (partner) this.deps.conversationManager.closeConversation(agent, partner)
          }

          // Start attack block
          const action: AgentAction = {
            action: 'attack',
            target: demon.state.name,
            reasoning: `Entity sighted! Confronting the Entity ${demon.state.name}, though no mortal weapon can end it.`,
            emotionalState: 'determined',
            durationMinutes: 1,
          }
          this.deps.startBlock(agent, action, [], undefined, false)

          // Perform actual attack
          this.deps.agentInteraction.handleAttack(agent, demon, this.deps.getAgents())
        } else {
          // If the attack block is active, check if it's due to hit again
          const now = this.deps.getAbsoluteMinute()
          if (now >= active.endsAt) {
            // Hit again!
            this.deps.agentInteraction.handleAttack(agent, demon, this.deps.getAgents())
            // Reset block duration
            active.endsAt = now + 1
          }
        }
      } else {
        // Move towards demon
        if (active?.action.action !== 'move' || active.action.target !== demon.state.name) {
          // Close conversation if any
          const partnerId = agent.getConversationPartnerId()
          if (partnerId) {
            const partner = this.deps.getAgents().find((a) => a.state.id === partnerId)
            if (partner) this.deps.conversationManager.closeConversation(agent, partner)
          }
          agent.moveTo(Math.round(demon.state.position.x), Math.round(demon.state.position.y))
          const action: AgentAction = {
            action: 'move',
            target: demon.state.name,
            reasoning: `Approaching the Entity ${demon.state.name} to engage in combat.`,
            emotionalState: 'determined',
            durationMinutes: 5,
          }
          this.deps.startBlock(agent, action, [], undefined, false)
        }
      }
      return
    }

    // 2. If no demon, pursue any open lead on the cause of death that
    // brought the Investigator to town in the first place. Only fall back to
    // aimless building patrol once there is nothing left to investigate.
    const activeInvestigation = this.deps.activeBlocks.get(agent.state.id)
    if (activeInvestigation?.action.action === 'investigate' && activeInvestigation.rumourId) {
      return
    }

    const lead = [...this.deps.rumours.values()]
      .reverse()
      .find((rumour) =>
        this.deps.isRumourUnresolved(rumour.id) &&
        this.deps.isAgentUndecidedAboutRumour(agent.state.id, rumour.id) &&
        this.deps.getInvestigationAuthority(agent, rumour) !== null
      )

    if (lead) {
      const partnerId = agent.getConversationPartnerId()
      if (partnerId) {
        const partner = this.deps.getAgents().find((a) => a.state.id === partnerId)
        if (partner) this.deps.conversationManager.closeConversation(agent, partner)
      }

      const action: AgentAction = {
        action: 'investigate',
        target: null,
        reasoning: `Investigating the cause of death behind: ${lead.text}`,
        emotionalState: 'determined',
        durationMinutes: 30,
      }
      const authority = this.deps.getInvestigationAuthority(agent, lead) ?? 'criminal investigation into the cause of death'
      this.deps.prepareInvestigationDecision(agent, action, lead, authority)
      this.deps.startBlock(agent, action, [], lead.id, false)
      return
    }

    // 3. No demon, no open lead -- patrol town buildings for anything new
    // Initialize patrol state if not present
    if (!agent.state.investigatorPatrol) {
      agent.state.investigatorPatrol = {
        visitedBuildingIds: [],
      }
    }

    const patrol = agent.state.investigatorPatrol
    const buildings = Array.from(this.deps.world.buildings.values()).sort((a, b) => a.id.localeCompare(b.id))
    if (buildings.length === 0) return

    // If all buildings visited, reset the patrol cycle
    if (patrol.visitedBuildingIds.length >= buildings.length) {
      patrol.visitedBuildingIds = []
    }

    // Find the next building to patrol
    let nextBuilding = buildings.find((b) => !patrol.visitedBuildingIds.includes(b.id))
    if (!nextBuilding) {
      // Fallback
      nextBuilding = buildings[0]
    }

    patrol.currentBuildingId = nextBuilding.id

    const active = this.deps.activeBlocks.get(agent.state.id)
    const targetX = Math.round(nextBuilding.position.x + nextBuilding.size.x / 2)
    const targetY = Math.round(nextBuilding.position.y + nextBuilding.size.y / 2)

    // Calculate distance to the building center
    const dx = agent.state.position.x - targetX
    const dy = agent.state.position.y - targetY
    const distToBuilding = Math.sqrt(dx * dx + dy * dy)

    if (distToBuilding <= 1.5) {
      // Arrived! Start investigation if we are not already investigating it
      if (active?.action.action !== 'investigate' || active.action.target !== nextBuilding.name) {
        // Stop movement
        agent.state.path = []
        agent.state.pathIndex = 0

        const action: AgentAction = {
          action: 'investigate',
          target: nextBuilding.name,
          reasoning: `Canvassing ${nextBuilding.name} for leads on the cause of death.`,
          emotionalState: 'determined',
          durationMinutes: 10,
        }
        this.deps.startBlock(agent, action, [], undefined, false)
      } else {
        // If investigation block is finished (or when it completes in completeFinishedBlocks),
        // we add this building to visitedBuildingIds.
        const now = this.deps.getAbsoluteMinute()
        if (now >= active.endsAt) {
          if (!patrol.visitedBuildingIds.includes(nextBuilding.id)) {
            patrol.visitedBuildingIds.push(nextBuilding.id)
          }
          this.deps.activeBlocks.delete(agent.state.id)
        }
      }
    } else {
      // Move to building
      if (active?.action.action !== 'move' || active.action.target !== nextBuilding.name) {
        agent.moveTo(targetX, targetY)
        const action: AgentAction = {
          action: 'move',
          target: nextBuilding.name,
          reasoning: `Patrolling towards ${nextBuilding.name}.`,
          emotionalState: 'neutral',
          durationMinutes: 10,
        }
        this.deps.startBlock(agent, action, [], undefined, false)
      } else {
        // If they get stuck or path is empty but they haven't arrived, recalculate path
        if (agent.state.path.length === 0 || agent.state.pathIndex >= agent.state.path.length) {
          agent.moveTo(targetX, targetY)
        }
      }
    }
  }

  // ---- the Investigator against the cults ------------------------------------------------------------
  // Cultists will kill an Investigator who questions them, is suspicious of them or snoops about their
  // sites; and an Investigator who has confirmed a cult's site may burn it down to stop a summoning or to
  // destroy the cult. Returns true while the Investigator is busy carrying out a burning.

  private cultSites(): Building[] {
    const sites = new Map<string, Building>()
    for (const b of this.deps.world.buildings.values()) {
      if (b.cultId && !b.cultId.startsWith('cult_christian_')) sites.set(b.id, b)
    }
    for (const block of this.deps.activeBlocks.values()) {
      if (block.action.action !== 'summon' || !block.summonSite) continue
      const b = this.deps.world.getBuildingAt(Math.round(block.summonSite.x), Math.round(block.summonSite.y))
      if (b) sites.set(b.id, b)
    }
    return Array.from(sites.values())
  }

  private siteCentre(b: Building): { x: number; y: number } {
    return { x: b.position.x + b.size.x / 2, y: b.position.y + b.size.y / 2 }
  }

  private summoningAt(b: Building): boolean {
    for (const block of this.deps.activeBlocks.values()) {
      if (block.action.action !== 'summon' || !block.summonSite) continue
      const { x, y } = block.summonSite
      if (x >= b.position.x - 1 && x <= b.position.x + b.size.x + 1 && y >= b.position.y - 1 && y <= b.position.y + b.size.y + 1) return true
    }
    return false
  }

  private cultConflict(agent: Agent): boolean {
    const now = this.deps.getAbsoluteMinute()
    const p = (agent.state.investigatorPatrol ??= { visitedBuildingIds: [] })
    p.suspicion ??= {}
    p.siteWatch ??= {}
    p.confirmedSites ??= []
    p.confirmedCultists ??= []
    p.hunters ??= []
    if (now - (p.lastCultCheck ?? -99) >= 3) {
      p.lastCultCheck = now
      this.watchCults(agent, p, now)
      this.driveHunters(agent, p)
      if (!p.burnTargetId) this.considerBurning(agent, p)
    }
    return this.carryOutBurning(agent, p)
  }

  private watchCults(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, now: number): void {
    const partner = agent.getConversationPartnerId()
    const cultists = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider && isCultist(a.state))
    for (const c of cultists) {
      const d = agent.distanceTo(c.state)
      const gain = partner === c.state.id ? 8 : d <= 4 ? 3 : 0
      if (!gain) continue
      const level = Math.min(100, (p.suspicion![c.state.id] ?? 0) + gain)
      p.suspicion![c.state.id] = level
      if (level >= 50 && !p.confirmedCultists!.includes(c.state.id)) {
        p.confirmedCultists!.push(c.state.id)
        const ev = this.deps.eventBus.emit({
          type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.INVESTIGATE, targetId: c.state.id, outcome: 'confirmed',
          description: `${agent.state.name} has become convinced that ${c.state.name} belongs to a cult.`,
          causationIds: [], worldStateDelta: { cultId: c.state.cult?.id }, observers: [],
        })
        agent.addRecentMemory(ev)
        c.addRecentMemory(ev)
      }
    }
    for (const site of this.cultSites()) {
      const centre = this.siteCentre(site)
      const d = Math.hypot(agent.state.position.x - centre.x, agent.state.position.y - centre.y)
      const watched = p.siteWatch![site.id] ?? 0
      if (d <= Math.max(site.size.x, site.size.y) / 2 + 5) p.siteWatch![site.id] = watched + 3
      else if (watched > 0) p.siteWatch![site.id] = watched - 1
      if ((p.siteWatch![site.id] ?? 0) >= 9 && !p.confirmedSites!.includes(site.id)) {
        p.confirmedSites!.push(site.id)
        const ev = this.deps.eventBus.emit({
          type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.INVESTIGATE, outcome: 'site_confirmed',
          description: `${agent.state.name} has confirmed that ${site.name} is a cult's meeting place.`,
          causationIds: [], worldStateDelta: { buildingId: site.id, cultId: site.cultId }, observers: [],
        })
        agent.addRecentMemory(ev)
      }
    }
    // who decides to silence the Investigator: someone questioned and suspected, someone whose site is being
    // snooped about, or someone the Investigator has marked
    for (const c of cultists) {
      if (p.hunters!.includes(c.state.id) || p.hunters!.length >= 2) continue
      const d = agent.distanceTo(c.state)
      if (d > 12) continue
      let chance = 0
      if (partner === c.state.id && (p.suspicion![c.state.id] ?? 0) >= 20) chance = Math.max(chance, 0.12)
      for (const site of this.cultSites()) {
        if (site.cultId !== c.state.cult?.id && !this.summoningAt(site)) continue
        if ((p.siteWatch![site.id] ?? 0) >= 3) chance = Math.max(chance, 0.2)
      }
      if (p.confirmedCultists!.includes(c.state.id) && d <= 6) chance = Math.max(chance, 0.1)
      if (c.state.cult && ['leader', 'founder'].includes(c.state.cult.role)) chance *= 1.5
      if (chance > 0 && Math.random() < chance) {
        p.hunters!.push(c.state.id)
        const ev = this.deps.eventBus.emit({
          type: 'cult_hunt', agentId: c.state.id, actionType: ActionType.ATTACK, targetId: agent.state.id, outcome: 'resolved',
          description: `${c.state.name} resolved that ${agent.state.name} must not be allowed to learn any more, and went after them.`,
          causationIds: [], worldStateDelta: { cultId: c.state.cult?.id }, observers: [],
        })
        c.addRecentMemory(ev)
        agent.addRecentMemory(ev)
      }
    }
  }

  // The hunters close in and strike; the Investigator, armed, strikes back.
  private driveHunters(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): void {
    p.hunters = p.hunters!.filter((id) => {
      const h = this.deps.getAgents().find((a) => a.state.id === id)
      return Boolean(h?.state.alive) && agent.distanceTo(h!.state) <= 30
    })
    for (const id of p.hunters) {
      const h = this.deps.getAgents().find((a) => a.state.id === id)!
      if (agent.distanceTo(h.state) <= 4) {
        h.state.path = []
        h.state.pathIndex = 0
        this.deps.startBlock(h, { action: 'attack', target: agent.state.name, reasoning: `Silencing ${agent.state.name} before they expose the cult.`, dialogue: '', emotionalState: 'angry', durationMinutes: 3 }, [], undefined, false)
        this.deps.agentInteraction.handleAttack(h, agent, this.deps.getAgents())
        if (!agent.state.alive) return
        if (Math.random() < 0.6) this.deps.agentInteraction.handleAttack(agent, h, this.deps.getAgents())
      } else {
        const blk = this.deps.activeBlocks.get(h.state.id)
        if (blk?.action.action !== 'move' || blk.action.target !== agent.state.name) {
          h.moveTo(Math.round(agent.state.position.x), Math.round(agent.state.position.y))
          this.deps.startBlock(h, { action: 'move', target: agent.state.name, reasoning: `Hunting ${agent.state.name}.`, dialogue: '', emotionalState: 'angry', durationMinutes: 5 }, [], undefined, false)
        }
      }
    }
  }

  // Once a site is confirmed, the Investigator may resolve to burn it: urgently while a summoning is under
  // way there, and readily if the cult behind it is confirmed too.
  private considerBurning(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): void {
    for (const id of p.confirmedSites!) {
      const b = this.deps.world.buildings.get(id)
      if (!b) { p.confirmedSites = p.confirmedSites!.filter((x) => x !== id); continue }
      if ([BuildingType.TOWN_SQUARE, BuildingType.PARK, BuildingType.MARKET, BuildingType.FARM].includes(b.type)) continue // nothing there to burn
      const cultKnown = p.confirmedCultists!.some((cid) => this.deps.getAgents().find((a) => a.state.id === cid)?.state.cult?.id === b.cultId)
      const chance = this.summoningAt(b) ? 0.6 : cultKnown ? 0.2 : 0.07
      if (Math.random() >= chance) continue
      p.burnTargetId = id
      const ev = this.deps.eventBus.emit({
        type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.DESTROY, outcome: 'resolved_to_burn',
        description: `${agent.state.name} resolved to burn ${b.name} ${this.summoningAt(b) ? 'to stop the summoning rite held there' : 'to break the cult that meets there'}.`,
        causationIds: [], worldStateDelta: { buildingId: b.id }, observers: [],
      })
      agent.addRecentMemory(ev)
      return
    }
  }

  private carryOutBurning(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): boolean {
    if (!p.burnTargetId) return false
    const b = this.deps.world.buildings.get(p.burnTargetId)
    if (!b) { p.burnTargetId = undefined; return false }
    const door = doorOf(b)
    if (Math.hypot(agent.state.position.x - door.ax, agent.state.position.y - door.ay) > 3.5) {
      const blk = this.deps.activeBlocks.get(agent.state.id)
      if (blk?.action.action !== 'move' || blk.action.target !== b.name) {
        agent.moveTo(door.ax, door.ay + 1)
        this.deps.startBlock(agent, { action: 'move', target: b.name, reasoning: `Going to burn ${b.name}.`, dialogue: '', emotionalState: 'determined', durationMinutes: 10 }, [], undefined, false)
      } else if (agent.state.path.length === 0) agent.moveTo(door.ax, door.ay + 1)
      return true
    }
    // the rite is broken with the building: whoever was summoning there is scattered
    const summoners: string[] = []
    for (const [id, block] of Array.from(this.deps.activeBlocks.entries())) {
      if (block.action.action !== 'summon' || !block.summonSite) continue
      const { x, y } = block.summonSite
      if (x >= b.position.x - 1 && x <= b.position.x + b.size.x + 1 && y >= b.position.y - 1 && y <= b.position.y + b.size.y + 1) {
        this.deps.activeBlocks.delete(id)
        summoners.push(id)
      }
    }
    this.deps.worldInteraction.handleDestroy(agent, b.id, this.deps.getAgents())
    const ev = this.deps.eventBus.emit({
      type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.DESTROY, outcome: 'burned_site',
      description: `${agent.state.name} burned ${b.name}${summoners.length ? ', breaking the summoning rite held there' : ''}.`,
      causationIds: [], worldStateDelta: { buildingId: b.id, cultId: b.cultId, brokenRite: summoners.length > 0 }, observers: [],
    })
    this.deps.story.queueStoryMoment('world_event', `${b.name} Burned`, `${agent.state.name}, having confirmed that ${b.name} was a cult's meeting place, set it ablaze${summoners.length ? ' in the middle of a summoning rite, scattering those gathered there' : ''}.`, agent.state.id, ev.id)
    p.confirmedSites = p.confirmedSites!.filter((x) => x !== b.id)
    p.burnTargetId = undefined
    return false
  }
}
