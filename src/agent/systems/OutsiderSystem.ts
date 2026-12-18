import { chooseRuse, type Ruse } from '@/agent/systems/Deception'
import { calledByInvestigator, describeFace, hasHeardOf, hearName, hearNamesIn, isInvestigatorAgent, nameForms, says, knowsNameOf, knowsTrade, recognise, recognises } from '@/agent/systems/Strangers'
import { Agent } from '@/agent/Agent'
import { ActionType, AgentAction, AgentState, Building, BuildingType } from '@/types'
import { doorOf, isClosedBuilding } from '@/utils/AStarPathfinder'
import { isCultist, isSteadfast, leadsCult } from '@/utils/Obsession'
import { getMode } from '@/modes/GameMode'
import { llmLog, VILLAGE } from '@/monitor/llmLog'
import { SystemDeps } from './SystemDeps'
import { isCosmicCult } from './Endings'

export interface OutsiderState {
  investigatorOutsiderSpawned: boolean
  examinerOutsiderSpawned: boolean
  // Cosmic Entity mode: how many investigators have come, which dead ones have been dealt with, and the
  // successor on the way (see entityInvestigatorTick)
  arrivals: number
  handledDead: string[]
  dueSuccessor?: { dueMinute: number; predecessorId: string; predecessorName: string; generating?: boolean; villager?: boolean; seeking?: Seeking }
  deathsSeen?: string[] // villagers whose death has already had its roll
}

// What brought them: a death. `byCult` is what really happened, which they do not know; `linked` is set
// once their own enquiries have led them to that cult.
type Seeking = NonNullable<NonNullable<AgentState['outsider']>['seeking']>

export interface InvestigatorStatus {
  name: string
  party?: number // members still alive, when a party has come
  suspicion: number
  daysLeft: number
  leaving: boolean
  relation?: string
  predecessorName?: string
  note?: string // the latest line in their notebook
}

export interface CaseFile {
  id: string
  name: string
  role?: string
  relation?: string
  predecessorName?: string
  status: 'investigating' | 'dead' | 'left'
  arrivedMinute: number
  suspicion: number
  suspects: { name: string; level: number; convinced: boolean }[]
  places: { name: string; confirmed: boolean }[]
  asked: string[]
  story: { minute: number; text: string; kind: string }[]
}

const DAY = 1440
const STAY_DAYS = 3 // how long a first look lasts before, with nothing found, they leave
const SUCCESSOR_ATTEMPTS = 3 // successors after the first investigator
export const DEATH_ROLL = 1 / 3 // the chance a death brings someone who knew them
const CULT_TALK = /\b(cults?|cultists?|sects?|coven|rituals?|sacrific\w*|summon\w*)\b/i
const ESTABLISHED = 3 // villagers who must believe a story of a cult before it counts for anything
const RELATIONS = ['a younger brother', 'an old friend', 'a partner on the force', 'a fiancée', 'a cousin', 'a former student']
// the party that comes last: the kind of people who make up a table of Call of Cthulhu investigators
const PARTY_ROLES = [
  { name: 'Antiquarian', title: 'Mr.' },
  { name: 'Doctor of Medicine', title: 'Dr.' },
  { name: 'Journalist', title: '' },
  { name: 'Private Detective', title: '' },
  { name: 'Professor', title: 'Prof.' },
]
const SURNAMES = ['Ashcroft', 'Whitlow', 'Harker', 'Pruitt', 'Calloway', 'Merrow', 'Danforth', 'Pickman']

export function createOutsiderState(): OutsiderState {
  return {
    investigatorOutsiderSpawned: false,
    examinerOutsiderSpawned: false,
    arrivals: 0,
    handledDead: [],
  }
}

export class OutsiderSystem {
  constructor(private deps: SystemDeps, public readonly state: OutsiderState) {}

  // Nobody is sent for. A death may bring someone who knew the dead, on a roll of the dice.
  maybeCreateInvestigatorOutsider(): void {
    const now = this.deps.getAbsoluteMinute()
    if (now === this.lastTickMinute) return
    this.lastTickMinute = now
    this.noteDeadInvestigators(now)
    this.rollForDeaths(now)
    const actives = this.deps.getAgents().filter((a) => a.state.alive && a.state.outsider?.kind === 'investigator')
    if (actives.length) { for (const a of actives) this.reviewDeparture(a, now); return }
    const due = this.state.dueSuccessor
    if (due && !due.generating && now >= due.dueMinute) void this.spawnSuccessor(now)
  }

  private rollForDeaths(now: number): void {
    const dead = this.deps.getAgents().filter((a) => !a.state.alive && !a.state.exiled && !a.state.demon && !a.state.outsider)
    // a village loaded from before this: its old dead are long buried
    if (!this.state.deathsSeen) { this.state.deathsSeen = now > DAY ? dead.map((a) => a.state.id) : [] }
    for (const victim of dead) {
      if (this.state.deathsSeen.includes(victim.state.id)) continue
      this.state.deathsSeen.push(victim.state.id)
      // one visitor at a time
      if (this.state.dueSuccessor || this.deps.getAgents().some((a) => a.state.alive && a.state.outsider?.kind === 'investigator')) continue
      const roll = Math.random()
      console.info(`[Outsider] ${victim.state.name} died: rolled ${roll.toFixed(2)}, ${roll < DEATH_ROLL ? 'someone is coming' : 'nobody comes'}.`)
      if (roll >= DEATH_ROLL) continue
      this.state.dueSuccessor = {
        dueMinute: now + DAY + Math.floor(Math.random() * DAY),
        predecessorId: victim.state.id,
        predecessorName: victim.state.name,
        villager: true,
        seeking: { deadId: victim.state.id, deadName: victim.state.name, byCult: this.cultBehind(victim) },
      }
    }
  }

  // Which cult, if any, is behind a death: its member struck the blow, the dead was one of its own, or the
  // Entity it called did it.
  private cultBehind(victim: Agent): string | undefined {
    const blow = [...this.deps.eventBus.getHistory()].reverse()
      .find((e) => e.type === 'death' && e.agentId === victim.state.id && e.targetId && e.targetId !== victim.state.id)
    const killer = this.deps.getAgents().find((a) => a.state.id === blow?.targetId)
    if (killer && isCosmicCult(killer.state.cult)) return killer.state.cult!.id
    if (killer?.state.demon) return this.deps.getAgents().find((a) => isCosmicCult(a.state.cult))?.state.cult!.id
    return isCosmicCult(victim.state.cult) ? victim.state.cult!.id : undefined
  }

  // To them it is an ordinary killing until something says otherwise: a rite seen with their own eyes, or
  // talk of a cult that they have heard and that much of the village holds to (or an inquiry has borne out).
  private weighTheThread(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): void {
    const seeking = agent.state.outsider?.seeking
    if (!seeking || seeking.cultThread) return
    const living = new Set(this.deps.getAgents().filter((a) => a.state.alive && !a.state.outsider).map((a) => a.state.id))
    const talk = [...this.deps.rumours.values()].find((r) =>
      CULT_TALK.test(r.text) && (p.evidence ?? []).some((e) => e.text.includes(r.text)) &&
      (r.status === 'verified' || r.beliefs.filter((b) => b.stance === 'believer' && living.has(b.agentId)).length >= ESTABLISHED))
    const rite = this.cultSites().find((b) => this.riteSeen(agent, b))
    if (!talk && !rite) return
    seeking.cultThread = true
    this.note(agent, p, `${agent.state.name} can no longer treat the death of ${seeking.deadName} as an ordinary killing: ${rite ? `what they saw at ${rite.name} was no ordinary thing` : `too many here tell the same story: "${talk!.text}"`}.`)
  }

  private thinksOfCults(agent: Agent): boolean {
    const seeking = agent.state.outsider?.seeking
    return !seeking || Boolean(seeking.cultThread)
  }

  // Have their own enquiries led them to the cult that did it?
  private followTheThread(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): void {
    const seeking = agent.state.outsider?.seeking
    if (!seeking?.byCult || !seeking.cultThread || seeking.linked) return
    const theirs = (id: string): boolean => this.deps.getAgents().find((a) => a.state.id === id)?.state.cult?.id === seeking.byCult
    const convinced = (p.confirmedCultists ?? []).filter(theirs)
    const site = (p.confirmedSites ?? []).some((id) => this.deps.world.buildings.get(id)?.cultId === seeking.byCult)
    if (!convinced.length && !site) return
    seeking.linked = true
    this.note(agent, p, `${agent.state.name} is sure now that ${seeking.deadName} did not simply die: a circle meeting in secret is behind it, and they mean to have it out.`)
    for (const id of convinced) {
      const who = this.deps.getAgents().find((a) => a.state.id === id && a.state.alive)
      if (who) this.expose(agent, who)
    }
  }

  // Somebody who came over a death goes after a cult only once they have traced that death to it.
  private afterTheCult(agent: Agent): boolean {
    const seeking = agent.state.outsider?.seeking
    return !seeking || Boolean(seeking.linked)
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

  createOutsider(kind: 'investigator' | 'examiner', caller?: Agent, successor?: {
    name: string; gender: 'male' | 'female'; relation: string; backstory: string; predecessorName: string
    role?: string; title?: string; quietStory?: boolean; seeking?: Seeking; civilian?: boolean
  }): Agent | undefined {
    if (!successor && (kind === 'investigator' ? this.state.investigatorOutsiderSpawned : this.state.examinerOutsiderSpawned)) return undefined
    const woman = successor ? successor.gender === 'female' : Math.random() < 0.4
    const baseName = successor
      ? (successor.role ? `${successor.title ? `${successor.title === 'Mr.' && woman ? 'Miss' : successor.title} ` : ''}${successor.name}` : successor.civilian ? successor.name : `Inspector ${successor.name}`)
      : kind === 'investigator'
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
      ...(successor ? { relation: successor.relation, predecessorName: successor.predecessorName, backstory: successor.backstory, role: successor.role, seeking: successor.seeking } : {}),
    }
    if (kind === 'investigator') {
      this.state.arrivals++
      const dead = this.deps.getAgents().filter((a) => !a.state.alive && !a.state.demon && !a.state.outsider && !a.state.exiled).length
      outsider.state.investigatorPatrol = {
        visitedBuildingIds: [],
        deadline: this.deps.getAbsoluteMinute() + STAY_DAYS * DAY,
        deathsAtArrival: dead,
      }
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
      description: successor
        ? `${outsider.state.name}, ${successor.relation} of the late ${successor.predecessorName}${successor.role ? ` and the party's ${successor.role}` : ''}, arrived on the evening coach to learn what became of them.`
        : kind === 'investigator'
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
    // villagers see only a stranger step off the coach
    const seen = kind === 'investigator' ? { ...event, description: 'A stranger stepped off the evening coach.' } : event
    for (const witness of witnesses) witness.addRecentMemory(witness === outsider ? event : seen)
    if (kind === 'investigator') this.log(outsider, successor ? `${event.description} ${successor.backstory}` : event.description, 'arrival')
    if (!successor?.quietStory) this.deps.story.queueStoryMoment(
      successor ? 'investigator_successor' : kind === 'investigator' ? 'investigator_called' : 'examiner_called',
      outsider.state.name,
      successor ? `${event.description} ${successor.backstory}` : event.description,
      outsider.state.id,
      event.id
    )
    return outsider
  }

  updateInvestigatorPatrolAndCombat(agent: Agent): void {
    if (!agent.state.alive) return
    // The case comes first, Entity or no: they act on what they believe, right or wrong.
    if (agent.state.outsider?.kind === 'investigator' && this.cultConflict(agent)) return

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
        // somebody here over a death does not chase every tale going until the trail leads further
        (this.afterTheCult(agent) || rumour.text.includes(agent.state.outsider!.seeking!.deadName)) &&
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

  // ---- the visit --------------------------------------------------------------------------------------
  // A suspicion bar shows how much of a case they have; with nothing found after a few days they leave, and
  // if they die another comes later, a relative or friend written by the model, carrying the dead one's notes.

  private lastTickMinute = -1

  // A dead investigator sets a successor on the road (both modes).
  private noteDeadInvestigators(now: number): void {
    for (const a of this.deps.getAgents()) {
      if (a.state.outsider?.kind !== 'investigator' || a.state.alive || a.state.exiled || this.state.handledDead.includes(a.state.id)) continue
      this.state.handledDead.push(a.state.id)
      this.log(a, `${a.state.name} did not survive the village. The inquiry ends here.`, 'end')
      if (this.state.arrivals <= SUCCESSOR_ATTEMPTS && !this.state.dueSuccessor) {
        this.state.dueSuccessor = {
          dueMinute: now + 2 * DAY + Math.floor(Math.random() * DAY),
          predecessorId: a.state.id,
          predecessorName: a.state.name,
          seeking: a.state.outsider.seeking,
        }
      }
    }
  }

  private async spawnSuccessor(now: number): Promise<void> {
    const due = this.state.dueSuccessor!
    const ai = this.deps.aiProvider
    // wait a while for the model to be free, then make do
    if (ai?.isAvailable() && this.deps.isLLMRequestInFlight() && now < due.dueMinute + 720) return
    due.generating = true
    // the last to come is not one person but a party, as in a table of Call of Cthulhu players
    const party = !due.villager && this.state.arrivals >= SUCCESSOR_ATTEMPTS
    const roles = party ? PARTY_ROLES.slice().sort(() => Math.random() - 0.5).slice(0, 3 + Math.round(Math.random())) : [undefined]
    const used = new Set<string>()
    const members: NonNullable<Parameters<OutsiderSystem['createOutsider']>[2]>[] = []
    for (const role of roles) {
      const profile = await this.makeSuccessorProfile(due, role, roles.length, used)
      used.add(profile.name)
      members.push({ ...profile, seeking: due.seeking, civilian: due.villager, role: role?.name, title: role?.title, predecessorName: due.predecessorName, quietStory: party })
    }
    this.state.dueSuccessor = undefined
    const made = members.map((m) => this.createOutsider('investigator', undefined, m)).filter((x): x is Agent => Boolean(x))
    if (party && made.length > 0) {
      const roster = made.map((m, i) => `${m.state.name} (${members[i].role}, ${members[i].relation})`).join('; ')
      const lead = made[0]
      const ev = this.deps.eventBus.emit({
        type: 'investigator_party', agentId: lead.state.id, actionType: ActionType.MOVE, outcome: 'party_arrived',
        description: `A party of ${made.length} came for the answers ${due.predecessorName} could not give: ${roster}.`,
        causationIds: [], worldStateDelta: { memberIds: made.map((m) => m.state.id) }, observers: [],
      })
      this.deps.story.queueStoryMoment('investigator_party', 'The Investigating Party', `${ev.description} ${members.map((m) => m.backstory).join(' ')}`, lead.state.id, ev.id)
    }
  }

  private async makeSuccessorProfile(
    due: NonNullable<OutsiderState['dueSuccessor']>,
    role: { name: string; title: string } | undefined,
    partySize: number,
    used: Set<string>
  ): Promise<{ name: string; gender: 'male' | 'female'; relation: string; backstory: string }> {
    const ai = this.deps.aiProvider
    if (ai?.isAvailable() && !this.deps.isLLMRequestInFlight()) {
      this.deps.setLLMRequestInFlight(true)
      try {
        const who = role
          ? ` They come as the ${role.name} of a party of ${partySize} friends and colleagues of the dead investigator, who have joined forces to find out what happened; give this one a distinct person, not a copy of the others${used.size ? ` (already named: ${[...used].join(', ')})` : ''}.`
          : ' Someone who knew them is coming to find out what happened.'
        const profile = await this.deps.runLLMRequestWithRetry(
          'narrative',
          'investigator successor',
          () => ai.generateInvestigatorSuccessor(
            `The dead ${due.villager ? 'villager' : 'investigator'} was ${due.predecessorName}. They died in the village, word reached the newcomer by day ${this.deps.getCurrentDay()}, and they know no more of how than the village's own newspaper says.${who}`
          ),
          2
        )
        if (!used.has(profile.name)) return profile
      } catch (error) {
        if (!this.deps.isAgentRefreshCancellation(error)) console.warn('[Outsider] Successor text failed; using a fallback.', error)
        llmLog.fallback(VILLAGE, 'investigator successor')
      } finally {
        this.deps.setLLMRequestInFlight(false)
      }
    }
    const woman = Math.random() < 0.4
    const relation = RELATIONS[Math.floor(Math.random() * RELATIONS.length)]
    const free = SURNAMES.filter((n) => ![...used].some((u) => u.endsWith(n)))
    const surname = (free.length ? free : SURNAMES)[Math.floor(Math.random() * (free.length || SURNAMES.length))]
    return {
      name: `${woman ? 'Eleanor' : 'Samuel'} ${surname}`,
      gender: woman ? 'female' : 'male',
      relation,
      backstory: role
        ? `${woman ? 'She' : 'He'} joined the party as its ${role.name}, to learn what became of ${due.predecessorName}.`
        : `Having had no word from ${due.predecessorName} in days, ${woman ? 'she' : 'he'} came to the village to ask what had become of them.`,
    }
  }

  // How much of a case the investigator has: the cultists and sites they have confirmed, the dead since
  // they came, the corruption they can see, and any head start from a predecessor's notes. The Entity
  // walking the streets settles it.
  private suspicionOf(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): number {
    if (this.deps.getAgents().some((a) => a.state.alive && a.state.demon)) return 100
    const dead = this.deps.getAgents().filter((a) => !a.state.alive && !a.state.demon && !a.state.outsider && !a.state.exiled).length
    const since = Math.max(0, dead - (p.deathsAtArrival ?? dead))
    const top = Math.max(0, ...Object.values(p.suspicion ?? {}))
    const total = 22 * (p.confirmedCultists?.length ?? 0) + 35 * (p.confirmedSites?.length ?? 0) + 6 * since + 0.25 * top
    return Math.max(0, Math.min(100, Math.round(total)))
  }

  // Past their deadline with no real case, they pack up and go; with one, they stay another day.
  private reviewDeparture(agent: Agent, now: number): void {
    const p = (agent.state.investigatorPatrol ??= { visitedBuildingIds: [] })
    p.suspicionLevel = this.suspicionOf(agent, p)
    p.deadline ??= (agent.state.outsider?.enteredAtMinute ?? now) + STAY_DAYS * DAY
    if (p.leaving) return
    // The one they named is gone and nothing else holds their attention: to them, the matter is settled.
    const agents = this.deps.getAgents()
    const gone = (p.confirmedCultists ?? []).map((id) => agents.find((a) => a.state.id === id)).find((a) => a && !a.state.alive)
    const others = Object.entries(p.suspicion ?? {}).some(([id, v]) => v >= 40 && agents.some((a) => a.state.id === id && a.state.alive))
    if (gone && !others && !this.entityAbroad()) {
      p.closedOn = gone.state.name
      this.deps.recordInvestigatorEffect('casesClosed', 1)
    } else {
      if (now < p.deadline) return
      if ((p.suspicionLevel >= 35 && this.afterTheCult(agent)) || this.entityAbroad()) { p.deadline = now + DAY; return }
    }
    p.leaving = true
    p.burnTargetId = undefined
    p.hunters = []
    this.deps.activeBlocks.delete(agent.state.id)
    p.exit = this.deps.findTownEntrance()
    p.leavingSince = now
    agent.moveTo(Math.round(p.exit.x), Math.round(p.exit.y))
  }

  private walkOut(agent: Agent): boolean {
    const entrance = (agent.state.investigatorPatrol!.exit ??= this.deps.findTownEntrance())
    // if the road out is blocked they still go, in the end
    const stuck = this.deps.getAbsoluteMinute() - (agent.state.investigatorPatrol!.leavingSince ?? 0) > 240
    if (!stuck && Math.hypot(agent.state.position.x - entrance.x, agent.state.position.y - entrance.y) > 2) {
      if (agent.state.path.length === 0 || agent.state.pathIndex >= agent.state.path.length) agent.moveTo(Math.round(entrance.x), Math.round(entrance.y))
      return true
    }
    const name = agent.state.name
    agent.closeActiveConversation()
    this.deps.activeBlocks.delete(agent.state.id)
    this.deps.decisionQueue.delete(agent.state.id)
    this.deps.pendingDecisions.delete(agent.state.id)
    this.deps.llmRequestStatuses.delete(agent.state.id)
    agent.state.path = []
    agent.state.pathIndex = 0
    agent.state.alive = false
    const closed = agent.state.investigatorPatrol?.closedOn
    agent.state.exiled = { atMinute: this.deps.getAbsoluteMinute(), courtSessionId: '', reason: closed ? 'left the village, believing the matter settled' : 'left the village, having found nothing' }
    const event = this.deps.eventBus.emit({
      type: 'investigator_left', agentId: agent.state.id, actionType: ActionType.MOVE, outcome: closed ? 'case_closed' : 'found_nothing',
      description: closed ? `${name} left the village on the morning coach, satisfied that the trouble ended with ${closed}.` : `${name} left the village on the morning coach, having found nothing and no proof of anything strange.`,
      causationIds: [], worldStateDelta: { suspicion: agent.state.investigatorPatrol?.suspicionLevel ?? 0 },
      observers: this.deps.getAgents().filter((a) => a.state.alive).map((a) => a.state.id),
    })
    this.log(agent, event.description, 'end')
    for (const a of this.deps.getAgents()) if (a.state.alive) a.addRecentMemory(event)
    this.deps.story.queueStoryMoment(closed ? 'investigator_closed' : 'investigator_left', name, event.description, agent.state.id, event.id)
    return true
  }

  // Everything the player's casebook shows: each investigator who has come, how their inquiry stands, and its story.
  getCasebook(): CaseFile[] {
    const name = (id: string): string => this.deps.getAgents().find((a) => a.state.id === id)?.state.name ?? 'someone'
    return this.deps.getAgents()
      .filter((a) => a.state.outsider?.kind === 'investigator')
      .sort((x, y) => (x.state.outsider!.enteredAtMinute - y.state.outsider!.enteredAtMinute))
      .map((a) => {
        const p = a.state.investigatorPatrol
        const o = a.state.outsider!
        const status: CaseFile['status'] = a.state.alive ? 'investigating' : a.state.exiled ? 'left' : 'dead'
        const bname = (id: string): string | undefined => this.deps.world.buildings.get(id)?.name
        return {
          id: a.state.id,
          name: a.state.name,
          role: o.role,
          relation: o.relation,
          predecessorName: o.predecessorName,
          status,
          arrivedMinute: o.enteredAtMinute,
          suspicion: p?.suspicionLevel ?? 0,
          suspects: Object.entries(p?.suspicion ?? {}).filter(([, v]) => v >= 15).sort((x, y) => y[1] - x[1]).map(([id, v]) => ({ name: name(id), level: Math.round(v), convinced: (p?.confirmedCultists ?? []).includes(id) })),
          places: [...new Set([...(p?.suspectedSites ?? []), ...(p?.confirmedSites ?? [])])].map((id) => ({ name: bname(id) ?? 'a building that is gone', confirmed: (p?.confirmedSites ?? []).includes(id) })),
          asked: Object.keys(p?.interviewed ?? {}).map(name),
          story: (p?.notebook ?? []).map((n) => ({ minute: n.minute, text: n.text, kind: n.kind ?? 'note' })),
        }
      })
  }

  // What the Entity HUD shows.
  getInvestigatorStatus(): InvestigatorStatus | { pending: true } | { none: true; arrivals: number } {
    const live = this.deps.getAgents().filter((x) => x.state.alive && x.state.outsider?.kind === 'investigator')
    if (live.length === 0) {
      if (this.state.dueSuccessor) return { pending: true }
      return { none: true, arrivals: this.state.arrivals }
    }
    const now = this.deps.getAbsoluteMinute()
    const lead = live[0]
    const ps = live.map((a) => a.state.investigatorPatrol)
    const partyRole = lead.state.outsider?.role
    return {
      name: live.length > 1 ? `The investigating party (${live.length})` : lead.state.name,
      party: live.length > 1 ? live.length : undefined,
      suspicion: Math.max(0, ...ps.map((p) => p?.suspicionLevel ?? 0)),
      daysLeft: Math.max(0, (Math.max(...ps.map((p) => p?.deadline ?? now)) - now) / DAY),
      leaving: ps.every((p) => p?.leaving),
      relation: partyRole ? undefined : lead.state.outsider?.relation,
      predecessorName: lead.state.outsider?.predecessorName,
      note: live.flatMap((a) => a.state.investigatorPatrol?.notebook ?? []).sort((x, y) => y.minute - x.minute)[0]?.text,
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
    if (p.leaving) return this.walkOut(agent)
    if (now - (p.lastCultCheck ?? -99) >= 3) {
      p.lastCultCheck = now
      this.watchCults(agent, p, now)
      this.weighTheThread(agent, p)
      this.followTheThread(agent, p)
      p.suspicionLevel = this.suspicionOf(agent, p)
      this.driveHunters(agent, p)
      if (!p.burnTargetId && this.afterTheCult(agent)) this.considerBurning(agent, p)
    }
    if (this.carryOutBurning(agent, p)) return true
    return this.casework(agent, p)
  }

  private watchCults(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, now: number): void {
    const partner = agent.getConversationPartnerId()
    const cultists = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider && isCultist(a.state))
    // the real meeting places (which their people guard) and whatever the Investigator has been led to suspect
    const watchList = new Map(this.cultSites().map((b) => [b.id, b]))
    for (const id of p.suspectedSites ?? []) { const b = this.deps.world.buildings.get(id); if (b) watchList.set(id, b) }
    for (const site of watchList.values()) {
      const centre = this.siteCentre(site)
      const d = Math.hypot(agent.state.position.x - centre.x, agent.state.position.y - centre.y)
      const watched = p.siteWatch![site.id] ?? 0
      if (d <= Math.max(site.size.x, site.size.y) / 2 + 5) p.siteWatch![site.id] = watched + 3
      else if (watched > 0) p.siteWatch![site.id] = watched - 1
      // standing about outside a building proves nothing: it is confirmed only if someone has pointed them at it
      if ((p.siteWatch![site.id] ?? 0) >= 9 && (p.suspectedSites ?? []).includes(site.id) && !p.confirmedSites!.includes(site.id) && this.thinksOfCults(agent)) {
        p.confirmedSites!.push(site.id)
        const ev = this.deps.eventBus.emit({
          type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.INVESTIGATE, outcome: 'site_confirmed',
          description: `${agent.state.name} is satisfied that ${site.name} is a cult's meeting place.`,
          causationIds: [], worldStateDelta: { buildingId: site.id, cultId: site.cultId }, observers: [],
        })
        agent.addRecentMemory(ev)
        this.log(agent, ev.description, 'note')
        this.record(p, 'observation', `You watched ${site.name} and are sure what you saw there was not ordinary.`)
      }
    }
    // who decides to silence the Investigator: someone questioned and suspected, someone whose site is being
    // snooped about, or someone the Investigator has marked
    for (const c of cultists) {
      if (p.hunters!.includes(c.state.id) || p.hunters!.length >= 2) continue
      const d = agent.distanceTo(c.state)
      if (d > 12) continue
      let chance = 0
      if (partner === c.state.id) chance = Math.max(chance, (p.suspicion![c.state.id] ?? 0) >= 20 ? 0.12 : 0.06)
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
        this.log(agent, `${c.state.name} has taken against ${agent.state.name} and is coming for them.`, 'threat')
      }
    }
  }

  // ---- casework: they come knowing only what the Gazette printed, and find out the rest by asking ------------

  private readGazette(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): void {
    p.gazetteRead ??= []
    for (const k of this.deps.getPublicKillings()) {
      if (p.gazetteRead.includes(k.victimId)) continue
      p.gazetteRead.push(k.victimId)
      for (const id of [k.killerId, k.victimId]) {
        const named = this.deps.getAgents().find((a) => a.state.id === id)
        if (named) hearName(agent, named)
      }
      // the Gazette is taken at face value: it names the killer, so the killer is a suspect
      p.suspicion![k.killerId] = Math.max(p.suspicion![k.killerId] ?? 0, 45)
      this.record(p, 'gazette', `${k.killerName} killed ${k.victimName}.`)
      this.note(agent, p, `The Gazette says ${k.killerName} killed ${k.victimName}. ${agent.state.name} takes that as fact and wants to speak with ${k.killerName}.`)
      p.nextTarget ??= k.killerId
    }
  }

  // One line in the investigator's casebook (shown to the player in Entity mode).
  private log(agent: Agent, text: string, kind: 'arrival' | 'note' | 'threat' | 'fire' | 'end'): void {
    const p = (agent.state.investigatorPatrol ??= { visitedBuildingIds: [] })
    ;(p.notebook ??= []).push({ minute: this.deps.getAbsoluteMinute(), text, kind })
    if (p.notebook.length > 80) p.notebook.shift()
  }

  private note(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, text: string, targetId?: string): void {
    this.log(agent, text, 'note')
    const ev = this.deps.eventBus.emit({
      type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.INVESTIGATE, targetId, outcome: 'notebook',
      description: text, causationIds: [], worldStateDelta: { suspicion: p.suspicionLevel ?? 0 }, observers: [],
    })
    agent.addRecentMemory(ev)
  }

  private chooseInterviewee(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): Agent | undefined {
    const now = this.deps.getAbsoluteMinute()
    const people = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider && a.state.id !== agent.state.id)
    // a name alone does not say which of these people it belongs to
    const named = people.find((a) => a.state.id === p.nextTarget && recognises(agent, a))
    if (named) return named
    const fresh = people.filter((a) => now - (p.interviewed?.[a.state.id] ?? -9999) > 600)
    // those the case already points at first, then whoever is nearest
    return fresh.sort((x, y) => ((recognises(agent, y) ? p.suspicion?.[y.state.id] ?? 0 : 0) - (recognises(agent, x) ? p.suspicion?.[x.state.id] ?? 0 : 0)) || agent.distanceTo(x.state) - agent.distanceTo(y.state))[0]
  }

  private defaultQuestion(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, target: Agent): string {
    const pred = agent.state.outsider?.predecessorName
    const intro = knowsNameOf(target, agent) ? '' : `I'm ${agent.state.name}. `
    if (recognises(agent, target) && (p.suspicion?.[target.state.id] ?? 0) >= 40) return `${intro}I'm told you're a name in the Gazette. I'd like to hear in your own words what happened. What do you know of the deaths in the village?`
    const seeking = agent.state.outsider?.seeking
    if (seeking) return `${intro}I knew ${seeking.deadName}. I've come to find out how they died. What can you tell me?`
    if (pred) return `${intro}I'm looking into what became of ${pred}, who came here before me. Did you speak with them, or notice anything strange since?`
    return `${intro}I've come about the deaths in this village. Might I have your name, and ask whether you've noticed anything strange lately?`
  }

  // Someone forthcoming will point out a person the Investigator has only heard named.
  private pointOut(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, guide: Agent): void {
    if (guide.state.personality.friendliness < 0.5) return
    const wanted = this.deps.getAgents()
      .filter((a) => a.state.alive && !a.state.outsider && a !== guide && hasHeardOf(agent, a) && !recognises(agent, a))
      .sort((x, y) => (p.suspicion?.[y.state.id] ?? 0) - (p.suspicion?.[x.state.id] ?? 0))[0]
    if (!wanted) return
    recognise(agent, wanted)
    this.note(agent, p, `${calledByInvestigator(agent, guide, this.deps.getAgents())} pointed out ${wanted.state.name} to ${agent.state.name}.`, wanted.state.id)
  }

  private casework(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>): boolean {
    const now = this.deps.getAbsoluteMinute()
    const blk = this.deps.activeBlocks.get(agent.state.id)
    if (blk?.action.action === 'investigate' && blk.rumourId) return false // an inquiry into a rumour is under way
    this.readGazette(agent, p)
    if (p.assessing) return true
    let iv = p.interview
    if (!iv) {
      if (now < (p.casePause ?? 0)) return false
      const target = this.chooseInterviewee(agent, p)
      if (!target) return false
      iv = p.interview = { targetId: target.state.id, stage: 'approach', startedAt: now, question: p.nextQuestion || this.defaultQuestion(agent, p, target) }
      if (target.state.id === p.nextTarget) p.nextTarget = undefined
      p.nextQuestion = undefined
      this.deps.startBlock(agent, { action: 'investigate', target: target.state.name, reasoning: `Questioning ${calledByInvestigator(agent, target, this.deps.getAgents())}.`, dialogue: '', emotionalState: 'determined', durationMinutes: 40 }, [], undefined, false)
    }
    const target = this.deps.getAgents().find((a) => a.state.id === iv!.targetId)
    const abandon = (): boolean => {
      p.interview = undefined
      p.casePause = now + 20
      this.deps.activeBlocks.delete(agent.state.id)
      return false
    }
    if (!target?.state.alive) return abandon()
    const cm = this.deps.conversationManager
    const simTime = this.deps.simManager.getSimTime()
    if (iv.stage === 'approach') {
      if (now - iv.startedAt > 150) return abandon()
      const eligibility = cm.checkConversationEligibility(agent, target, simTime)
      if (eligibility === 'tooFar') {
        if (agent.state.path.length === 0 || agent.state.pathIndex >= agent.state.path.length) agent.moveTo(Math.round(target.state.position.x), Math.round(target.state.position.y))
        return true
      }
      if (eligibility === 'busy') return now - iv.startedAt > 60 ? abandon() : true
      const started = eligibility === 'active'
        ? cm.addTurn(agent, target, iv.question, simTime)
        : cm.initiateConversation(agent, target, iv.question, `an interview with ${agent.state.name}`, simTime, true)
      if (!started) return abandon()
      this.deps.agentInteraction.handleConversation(agent, target, iv.question, [])
      iv.ruse = this.ruseFor(target)
      iv.stage = 'asked'
      iv.askedAt = now
      return true
    }
    // asked: wait for an answer
    const conv = agent.getActiveConversation()
    const replied = Boolean(conv?.exchanges.some((e) => e.speakerId === target.state.id))
    if (!replied && now - (iv.askedAt ?? now) < 40) return true
    const ai = this.deps.aiProvider
    if (ai?.isAvailable() && this.deps.isLLMRequestInFlight() && now - (iv.askedAt ?? now) < 120) return true
    // a liar has their story ready whether or not a better one came to them
    if (!replied && iv.ruse && cm.addTurn(target, agent, iv.ruse.line, simTime)) this.deps.agentInteraction.handleConversation(target, agent, iv.ruse.line, [])
    const transcript = (conv?.exchanges ?? []).slice(-6).map((e) => `${e.speakerName}: ${e.dialogue}`)
    // names spoken in the answer are now known names
    for (const e of conv?.exchanges ?? []) if (e.speakerId === target.state.id) hearNamesIn(agent, e.dialogue, this.deps.getAgents())
    p.assessing = true
    void this.assess(agent, p, target, transcript)
    return true
  }

  private async assess(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, target: Agent, transcript: string[]): Promise<void> {
    const now = this.deps.getAbsoluteMinute()
    const ai = this.deps.aiProvider
    let result: Awaited<ReturnType<NonNullable<typeof ai>['generateInvestigatorCaseNote']>> | undefined
    const ruse = p.interview?.ruse
    const told = this.takeStatement(agent, p, target, transcript)
    // a mind that is giving way starts to doubt the people it came with
    const frayed = agent.state.sanity < 50
    const suspects = (): Agent[] => this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && a.state.id !== agent.state.id && (!a.state.outsider || (frayed && a.state.outsider.kind === 'investigator')))
    try {
      if (ai?.isAvailable() && !this.deps.isLLMRequestInFlight()) {
        const people = suspects()
        const everyone = this.deps.getAgents()
        const called = (a: Agent): string => calledByInvestigator(agent, a, everyone)
        const seen = (a: Agent): string => {
          const who = recognises(agent, a) ? a.state.name : describeFace(a, everyone)
          const trade = isInvestigatorAgent(a) ? 'Investigator' : knowsTrade(agent, a) ? a.state.currentJob : undefined
          return `${who}${trade ? ` (${trade})` : ''}${p.interviewed?.[a.state.id] !== undefined ? ' [already asked]' : ''}`
        }
        const faceless = people.filter((a) => hasHeardOf(agent, a) && !recognises(agent, a)).map((a) => a.state.name)
        const buildings = Array.from(this.deps.world.buildings.values()).filter((b) => isClosedBuilding(b) || b.cultId)
        const gazette = this.deps.getPublicKillings().map((k) => `${k.killerName} killed ${k.victimName}`)
        const pred = agent.state.outsider?.predecessorName
        const prompt = [
          `You are ${agent.state.name}${pred ? `, come to find out what became of ${pred}` : ', come about the deaths in the village'}. Day ${this.deps.getCurrentDay()}.`,
          `What the Gazette has printed (true): ${gazette.length ? gazette.join('; ') : 'nothing that names anyone'}.`,
          `What has reached you (source in brackets; only the Gazette is certain): ${(p.evidence ?? []).slice(-12).map((e) => `[${e.source}${e.from ? ` from ${e.from}` : ''}] ${e.text}`).join(' | ') || 'nothing yet'}.`,
          `Whom you suspect now (0-100): ${Object.entries(p.suspicion ?? {}).filter(([, v]) => v >= 10).map(([id, v]) => `${(people.some((a) => a.state.id === id) ? called(people.find((a) => a.state.id === id)!) : 'someone gone')} ${Math.round(v)}${p.confirmedCultists?.includes(id) ? ' (you are convinced)' : ''}`).join(', ') || 'no one'}.`,
          ...(!this.thinksOfCults(agent) ? ['So far as you know this is an ordinary killing: look for a quarrel, money, land, jealousy or grief. You have no reason to suppose any cult, sect, rite or secret meeting, so do not; name no place unless the crime itself touches it.'] : []),
          ...(agent.state.outsider?.seeking ? [agent.state.outsider.seeking.linked
            ? `You have traced the death of ${agent.state.outsider.seeking.deadName} to a circle that meets in secret. Find out who belongs to it and where.`
            : `You are here for one thing: to learn how ${agent.state.outsider.seeking.deadName} died and who is to blame. Ask about that, and follow only where it leads.`] : []),
          ...(frayed ? ['You have barely slept and your nerves are going. Coincidences look like design, and you are no longer sure of your own companions.'] : []),
          `Your notebook so far: ${(p.notebook ?? []).slice(-4).map((n) => n.text).join(' | ') || 'empty'}.`,
          `The people here (refer to them exactly as written; you learn a name or trade only when it is told to you): ${people.map(seen).join(', ')}.`,
          ...(faceless.length ? [`Names you have heard but cannot yet put a face to: ${faceless.join(', ')}.`] : []),
          'Villagers do not know your name or your business unless you have told them. Put either into nextQuestion only if you mean the person to know it.',
          `Buildings (use these names only): ${buildings.map((b) => b.name).join(', ')}.`,
          `You have just spoken with ${called(target)}:\n${transcript.map((l) => l.startsWith(`${target.state.name}:`) ? `${called(target)}${l.slice(target.state.name.length)}` : l).join('\n') || '(they said nothing)'}`,
        ].join('\n')
        this.deps.setLLMRequestInFlight(true)
        try {
          result = await this.deps.runLLMRequestWithRetry('narrative', 'investigator case note', () => ai.generateInvestigatorCaseNote(prompt), 2)
        } finally {
          this.deps.setLLMRequestInFlight(false)
        }
      }
    } catch (error) {
      if (!this.deps.isAgentRefreshCancellation(error)) console.warn('[Outsider] Case note failed; making do.', error)
      llmLog.fallback(VILLAGE, 'investigator case note')
    }
    try {
      const people = this.deps.getAgents()
      const find = (name: string): Agent | undefined => {
        const said = name.toLowerCase().trim()
        return people.find((a) => a.state.alive && ((hasHeardOf(agent, a) && a.state.name.toLowerCase() === said) || (!a.state.outsider && describeFace(a, people) === said)))
      }
      if (result) {
        for (const a of result.assessments) {
          const who = find(a.name)
          if (who && who.state.id !== agent.state.id) this.weigh(agent, p, who, a.delta, a.reason)
        }
        for (const pl of result.places) {
          const b = Array.from(this.deps.world.buildings.values()).find((x) => x.name.toLowerCase() === pl.building.toLowerCase())
          if (b && !(p.suspectedSites ??= []).includes(b.id)) p.suspectedSites.push(b.id)
        }
        const next = result.nextInterviewee ? find(result.nextInterviewee) : undefined
        if (next && next.state.id !== target.state.id) p.nextTarget = next.state.id
        if (result.nextQuestion) p.nextQuestion = result.nextQuestion
        this.note(agent, p, result.note, target.state.id)
      } else {
        // without a model, every telling of a story counts again, whoever first told it
        for (const t of told) if (t.about) this.weigh(agent, p, t.about, t.delta, `${calledByInvestigator(agent, target, people)} ${t.delta > 0 ? 'told a story about them' : 'spoke up for them'}`)
        if (ruse?.kind === 'place' && ruse.buildingId && !(p.suspectedSites ??= []).includes(ruse.buildingId)) p.suspectedSites.push(ruse.buildingId)
        this.note(agent, p, `${agent.state.name} spoke with ${calledByInvestigator(agent, target, people)} and learned little that could be relied on.`, target.state.id)
      }
    } finally {
      ;(p.interviewed ??= {})[target.state.id] = now
      this.pointOut(agent, p, target)
      this.persuadeToLeave(agent, p, target)
      p.interview = undefined
      p.assessing = false
      p.casePause = now + 45
      this.deps.conversationManager.closeConversation(agent, target)
      this.deps.activeBlocks.delete(agent.state.id)
    }
  }

  private record(p: NonNullable<Agent['state']['investigatorPatrol']>, source: 'gazette' | 'testimony' | 'rumour' | 'observation', text: string, from?: string): void {
    ;(p.evidence ??= []).push({ minute: this.deps.getAbsoluteMinute(), source, from, text: text.slice(0, 240) })
    if (p.evidence.length > 60) p.evidence.shift()
  }

  private ruseFor(target: Agent): Ruse | undefined {
    const talkedOf = new Set<string>()
    for (const r of this.deps.rumours.values()) {
      const about = r.archived ? undefined : this.deps.findAccusedAgent(r)
      if (about) talkedOf.add(about.state.id)
    }
    return chooseRuse(target, this.deps.getAgents(), talkedOf, Array.from(this.deps.world.buildings.values()).filter((b) => isClosedBuilding(b)))
  }

  // What one villager had to say: their answers, and the stories they believe and pass along. A story heard
  // from three people is written down three times.
  private takeStatement(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, target: Agent, transcript: string[]): { about?: Agent; delta: number }[] {
    const said = transcript.filter((l) => l.startsWith(`${target.state.name}:`)).map((l) => l.slice(target.state.name.length + 1).trim()).join(' ')
    const speaker = calledByInvestigator(agent, target, this.deps.getAgents())
    if (said) this.record(p, 'testimony', said, speaker)
    const memory = target.state.halfMemory
    if (memory && said && !(p.evidence ?? []).some((e) => e.text.includes(memory))) {
      this.record(p, 'testimony', `Pressed about old times, they let this slip: ${memory}`, speaker)
    }
    // a cultist does not pass on what is said against their own
    const own = isCosmicCult(target.state.cult) ? target.state.cult!.id : undefined
    const stories = Array.from(this.deps.rumours.values())
      .filter((r) => !r.archived && r.beliefs.some((b) => b.agentId === target.state.id && b.stance === 'believer'))
      .filter((r) => !own || this.deps.findAccusedAgent(r)?.state.cult?.id !== own)
      .slice(-2)
    for (const r of stories) {
      hearNamesIn(agent, r.text, this.deps.getAgents())
      this.record(p, 'rumour', r.text, speaker)
    }
    const told: { about?: Agent; delta: number }[] = stories.map((r) => {
      const about = this.deps.findAccusedAgent(r)
      return { about: about && about.state.id !== target.state.id ? about : undefined, delta: 12 }
    })
    // what a liar actually got said counts like anything else; only the research figures know better
    const ruse = p.interview?.ruse
    if (ruse && said) {
      const about = this.deps.getAgents().find((a) => a.state.id === ruse.aboutId)
      const place = ruse.buildingId ? this.deps.world.buildings.get(ruse.buildingId) : undefined
      const delivered = about ? says(said, nameForms(about.state.name)) : place ? said.includes(place.name) : true
      if (delivered) {
        this.deps.recordInvestigatorEffect('liesTold', 1)
        if (about) told.push({ about, delta: ruse.kind === 'vouch' ? -12 : 12 })
      }
    }
    return told
  }

  // Moves a suspicion. Enough of it is a conviction, which is made public; a conviction can also be given up.
  private weigh(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, who: Agent, delta: number, reason: string): void {
    const id = who.state.id
    const level = Math.max(0, Math.min(100, ((p.suspicion ??= {})[id] ?? 0) + delta))
    p.suspicion[id] = level
    const convinced = (p.confirmedCultists ??= []).includes(id)
    if (level >= 50 && !convinced) {
      p.confirmedCultists.push(id)
      this.deps.recordInvestigatorEffect('convictions', 1)
      this.note(agent, p, `${agent.state.name} is now convinced ${calledByInvestigator(agent, who, this.deps.getAgents())} is involved: ${reason}`, id)
      if (this.afterTheCult(agent)) this.expose(agent, who)
      else this.followTheThread(agent, p)
    } else if (level < 30 && convinced) {
      p.confirmedCultists = p.confirmedCultists.filter((x) => x !== id)
      this.deps.recordInvestigatorEffect('revisions', 1)
      this.note(agent, p, `${agent.state.name} no longer believes ${calledByInvestigator(agent, who, this.deps.getAgents())} is involved: ${reason}`, id)
    }
  }

  // What an Investigator can do to a cult without any weapon: make what they know public. Only someone who
  // really is a cultist is exposed by it. The charge goes to whoever can act on it (which is what can bring
  // a court), and to anyone nearby; the faith of that cult's members is shaken.
  private expose(agent: Agent, cultist: Agent): void {
    if (cultist.state.accusedByInvestigator) return
    // whether they are right changes what follows in the village, never what the Investigator is told
    const truly = isCosmicCult(cultist.state.cult)
    const cult = truly ? cultist.state.cult : undefined
    cultist.state.accusedByInvestigator = { minute: this.deps.getAbsoluteMinute(), by: agent.state.id, truly }
    this.deps.recordInvestigatorEffect(truly ? 'accusationsTrue' : 'accusationsFalse', 1)
    const people = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider && a.state.id !== cultist.state.id)
    const rumour = this.deps.createRumour(`${agent.state.acquaintance?.toldName.length ? agent.state.name : 'A stranger in the village'} says ${cultist.state.name} is a secret cultist.`, 'natural', agent.state.id, undefined, 0.85)
    rumour.groundTruth = truly
    let told = 0
    for (const other of people) {
      if (cult && other.state.cult?.id === cult.id) continue
      const authority = Boolean(this.deps.getInvestigationAuthority(other, rumour))
      if (!authority && agent.distanceTo(other.state) > 14) continue
      this.deps.deliverRumour(rumour, other, agent.state.id, [], false)
      told++
      const belief = rumour.beliefs.find((b) => b.agentId === other.state.id)
      // an authority shown the evidence takes it seriously enough to act on
      if (authority && belief) { belief.stance = 'believer'; belief.confidence = 0.95 }
    }
    const shaken = cult ? this.shakeFaith(cult.id, 10) : 0
    cultist.state.reputation = Math.max(0, cultist.state.reputation - 10)
    this.deps.recordInvestigatorEffect('exposures', 1)
    this.deps.recordInvestigatorEffect('faithLost', shaken)
    const ev = this.deps.eventBus.emit({
      type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.TALK, targetId: cultist.state.id, outcome: 'exposed',
      description: `${agent.state.name} named ${cultist.state.name} publicly as a secret cultist.`,
      causationIds: [], worldStateDelta: { cultId: cult?.id, rumourId: rumour.id, told, faithLost: shaken }, observers: people.map((a) => a.state.id),
    })
    agent.addRecentMemory(ev)
    cultist.addRecentMemory(ev)
    this.log(agent, ev.description, 'note')
  }

  // Lowers the faith of a cult's members (the steadfast and the devoted do not move); returns the total lost.
  private shakeFaith(cultId: string, amount: number): number {
    let lost = 0
    for (const a of this.deps.getAgents()) {
      if (!a.state.alive || a.state.cult?.id !== cultId || a.state.devoted || isSteadfast(a.state)) continue
      const before = a.state.beliefSystem.faith
      a.state.beliefSystem.faith = Math.max(0, before - amount)
      lost += before - a.state.beliefSystem.faith
    }
    return lost
  }

  // A cultist whose faith is already thin may be talked out of it over an interview.
  private persuadeToLeave(agent: Agent, p: NonNullable<Agent['state']['investigatorPatrol']>, target: Agent): void {
    const cult = target.state.cult
    if (!cult || !target.state.alive || !isCultist(target.state) || leadsCult(target.state) || target.state.devoted || isSteadfast(target.state)) return
    const faith = target.state.beliefSystem.faith
    if (faith >= 55 || Math.random() >= 0.2 + (55 - faith) / 100) return
    this.deps.renounceCult(target)
    this.deps.recordInvestigatorEffect('defections', 1)
    this.note(agent, p, `${target.state.name} has turned away from ${cult.name} after talking with ${agent.state.name}.`, target.state.id)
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
      const seen = this.riteSeen(agent, b)
      const chance = seen ? 0.6 : this.entityAbroad() ? 0.5 : p.confirmedCultists!.length ? 0.2 : 0.07
      if (Math.random() >= chance) continue
      p.burnTargetId = id
      const ev = this.deps.eventBus.emit({
        type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.DESTROY, outcome: 'resolved_to_burn',
        description: `${agent.state.name} resolved to burn ${b.name} ${seen ? 'to stop the rite held there' : 'to break the cult they believe meets there'}.`,
        causationIds: [], worldStateDelta: { buildingId: b.id }, observers: [],
      })
      agent.addRecentMemory(ev)
      this.log(agent, ev.description, 'fire')
      return
    }
    // with the thing itself in the street, a mere suspicion may be enough
    const guess = (p.suspectedSites ?? []).find((id) => this.deps.world.buildings.has(id))
    if (guess && this.entityAbroad() && Math.random() < 0.2) { p.confirmedSites!.push(guess) }
  }

  // a rite is only known of if the Investigator is near enough to see it
  private riteSeen(agent: Agent, b: Building): boolean {
    const c = this.siteCentre(b)
    return this.summoningAt(b) && Math.hypot(agent.state.position.x - c.x, agent.state.position.y - c.y) <= 12
  }

  private entityAbroad(): boolean {
    return this.deps.getAgents().some((a) => a.state.alive && a.state.demon)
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
    this.deps.recordInvestigatorEffect('sitesBurned', 1)
    if (summoners.length) this.deps.recordInvestigatorEffect('ritesBroken', 1)
    if (b.cultId && !b.cultId.startsWith('cult_christian_')) this.deps.recordInvestigatorEffect('faithLost', this.shakeFaith(b.cultId, 15))
    else this.deps.recordInvestigatorEffect('innocentSitesBurned', 1)
    const ev = this.deps.eventBus.emit({
      type: 'investigator_suspicion', agentId: agent.state.id, actionType: ActionType.DESTROY, outcome: 'burned_site',
      description: `${agent.state.name} burned ${b.name}${summoners.length ? ', breaking the summoning rite held there' : ''}.`,
      causationIds: [], worldStateDelta: { buildingId: b.id, cultId: b.cultId, brokenRite: summoners.length > 0 }, observers: [],
    })
    this.deps.story.queueStoryMoment('world_event', `${b.name} Burned`, `${agent.state.name}, certain that ${b.name} was a cult's meeting place, set it ablaze${summoners.length ? ' in the middle of a summoning rite, scattering those gathered there' : ''}.`, agent.state.id, ev.id)
    this.log(agent, ev.description, 'fire')
    p.confirmedSites = p.confirmedSites!.filter((x) => x !== b.id)
    p.burnTargetId = undefined
    return false
  }
}
