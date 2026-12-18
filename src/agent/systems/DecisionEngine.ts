import { Agent } from '@/agent/Agent'
import { ActionType, AgentAction, DailySchedule, DecisionTrigger, EmotionalState, LLMRequestStatus, RelationshipType, SimulationEvent } from '@/types'
import { LLMQueryStats, PropheticInterpretation } from '@/ai/AIProvider'
import { RumourSystem } from './RumourSystem'
import { CultSystem } from './CultSystem'
import { ReligionSystem } from './ReligionSystem'
import { JusticeSystem } from './JusticeSystem'
import { PoliticalSystem } from './PoliticalSystem'
import { StorySystem } from './StorySystem'
import { ScheduleSystem } from './ScheduleSystem'
import { SocialSystem } from './SocialSystem'
import { OutsiderSystem } from './OutsiderSystem'
import { SystemDeps } from './SystemDeps'
import { llmLog } from '@/monitor/llmLog'
import { isCalm, routineByRules } from '@/utils/Routine'

// Duplicated from AgentManager's module-level maps (kept private there)
// rather than imported, to avoid a circular import between AgentManager.ts
// and this file. Mirrors the approach already used by CultSystem.ts.
const ACTION_MAP: Record<string, ActionType> = {
  move: ActionType.MOVE,
  talk: ActionType.TALK,
  work: ActionType.WORK,
  rest: ActionType.REST,
  attack: ActionType.ATTACK,
  steal: ActionType.STEAL,
  destroy: ActionType.DESTROY,
  help: ActionType.HELP,
  flee: ActionType.FLEE,
  gather: ActionType.GATHER,
  eat: ActionType.EAT,
  sleep: ActionType.SLEEP,
  idle: ActionType.IDLE,
  investigate: ActionType.INVESTIGATE,
  interrogate: ActionType.INTERROGATE,
  call_examiner: ActionType.CALL_EXAMINER,
  cry: ActionType.CRY,
  pray: ActionType.PRAY,
  conjure: ActionType.CONJURE,
  summon: ActionType.SUMMON,
  resurrect: ActionType.RESURRECT,
  heal: ActionType.HEAL,
  bless: ActionType.BLESS,
  curse: ActionType.CURSE,
  ritual: ActionType.RITUAL,
  preach: ActionType.PREACH,
  invite_cult: ActionType.INVITE_CULT,
  build_shrine: ActionType.BUILD_SHRINE,
  bribe: ActionType.BRIBE,
}

const EMOTION_MAP: Record<string, EmotionalState> = {
  happy: EmotionalState.HAPPY,
  neutral: EmotionalState.NEUTRAL,
  sad: EmotionalState.SAD,
  angry: EmotionalState.ANGRY,
  afraid: EmotionalState.AFRAID,
  excited: EmotionalState.EXCITED,
  tired: EmotionalState.TIRED,
  hungry: EmotionalState.HUNGRY,
  panicked: EmotionalState.PANICKED,
  grieving: EmotionalState.GRIEVING,
  ambivalent: EmotionalState.AMBIVALENT,
  determined: EmotionalState.DETERMINED,
}

export interface DecisionEngineState {
  decisionQueue: Map<string, DecisionTrigger[]>
  pendingDecisions: Map<string, Promise<void>>
  llmRequestStatuses: Map<string, LLMRequestStatus>
  llmRequestInFlight: boolean
  // Plan and decision requests running side by side (each is for a different villager).
  // llmRequestInFlight stays the exclusive flag held by one-off requests such as story narration.
  sharedLLMRequests: number
  // Decisions answered by the rule-based post-conversation autopilot instead of the model.
  autopilotDecisions: number
  maxSharedLLMRequests: number
  // Bumped whenever a decision or request finishes, so a watchdog can tell the queue is moving.
  progress: number
  // After the watchdog breaks a stall: a staged restart, so the queue does not swamp the model again at once.
  recoveryUntil: number
  recoveryMaxConcurrent: number
  // The watchdog's reset epoch: decisions started before a reset must not touch the counters afterwards.
  counterEpoch: number
  queryEpoch: number
  llmQueryStats: LLMQueryStats
  processedEventIds: Set<string>
}

export function createDecisionEngineState(): DecisionEngineState {
  return {
    decisionQueue: new Map(),
    pendingDecisions: new Map(),
    llmRequestStatuses: new Map(),
    llmRequestInFlight: false,
    sharedLLMRequests: 0,
    autopilotDecisions: 0,
    // vLLM batches concurrent sequences, so a few requests in flight cost far less than
    // the same requests one after another (measured on a local vLLM box: 7.7 schedules/min at 3 in
    // flight, 18/min at 8). Browsers allow 6 connections per host over HTTP/1.1, so 6 is the
    // useful ceiling; the rest of vLLM's slots stay free for other clients. ?llmConcurrency=1 = serial.
    maxSharedLLMRequests: Math.max(1, Math.min(8, Number(new URLSearchParams(window.location.search).get('llmConcurrency')) || 6)),
    progress: 0,
    recoveryUntil: 0,
    recoveryMaxConcurrent: 2,
    counterEpoch: 0,
    queryEpoch: 0,
    llmQueryStats: { made: 0, successful: 0 },
    processedEventIds: new Set(),
  }
}

// Direct references to the other extracted systems -- DecisionEngine is the
// last thing extracted from AgentManager and depends on virtually all of
// them, so a narrow SystemDeps callback surface for each individual method
// it needs would balloon SystemDeps far more than a typed reference bag.
export interface DecisionEngineSystems {
  rumourSystem: RumourSystem
  cultSystem: CultSystem
  religionSystem: ReligionSystem
  justiceSystem: JusticeSystem
  politicalSystem: PoliticalSystem
  storySystem: StorySystem
  scheduleSystem: ScheduleSystem
  socialSystem: SocialSystem
  outsiderSystem: OutsiderSystem
}

export class DecisionEngine {
  constructor(
    private deps: SystemDeps,
    private systems: DecisionEngineSystems,
    public readonly state: DecisionEngineState
  ) {}

  isAgentRefreshCancellation(error: unknown): boolean {
    return error instanceof Error && error.message.includes('cancelled by an agent-state refresh')
  }

  shouldCancelRequestForCourt(agentId: string, label: string): boolean {
    // This guard exists to drop an agent's own routine LLM request (a daily
    // plan, a prophecy) when that same agent is urgently needed in a court
    // or policy vote. Story moment narration isn't that -- it's a global
    // chronicle entry that happens to be tagged with an agent's id only for
    // status-tracking, so it must never be cancelled just because that
    // agent (e.g. a prominent Priest) is also a court/policy participant.
    if (/court|verdict|policy|story moment/i.test(label)) return false
    if (this.systems.justiceSystem.state.activeCourtRumourId) {
      const court = this.deps.rumours.get(this.systems.justiceSystem.state.activeCourtRumourId)?.resolutionCourt
      if (court && (court.accusedAgentId === agentId || court.participantIds.includes(agentId))) return true
    }
    if (this.systems.politicalSystem.state.activePolicySessionId) {
      const session = this.systems.politicalSystem.state.policySessions.get(this.systems.politicalSystem.state.activePolicySessionId)
      if (session?.participantIds.includes(agentId)) return true
    }
    return false
  }

  // After a conversation ends the model chose "go somewhere" 62% of the time and "rest" 25%
  // (233 logged decisions; 33% of all decisions were this case), almost always to the next
  // planned stop, home, or the workplace, and almost always at home when it rested. A weighted
  // pick over the same options reproduces that without a request. Everything else (what to do
  // after moving, working, resting -- the choices that lead to a conversation and so need the
  // model's dialogue) still goes to the model, as do cultists, the unwell, anyone with a
  // reply to give and a random 15% of these so a chat can still continue.
  // ?autopilot=0 turns it off.
  private buildPostConversationDecision(agent: Agent, trigger: DecisionTrigger, mustRespondToPartner: boolean): AgentAction | null {
    if (trigger.type !== 'task_complete' || trigger.completedAction !== 'talk') return null
    if (new URLSearchParams(window.location.search).get('autopilot') === '0') return null
    const s = agent.state
    // The talk block usually ends while the conversation is still open (61 of 76 logged cases); the
    // model then chose move or rest 85% of the time. Only a partner waiting for a reply blocks this.
    if (mustRespondToPartner || agent.isInsane()) return null
    // The seeded Christian congregation is ordinary village life; every other cult, hidden
    // prophets and anti-cult organisers act on state the model reasons about.
    const inCovertCult = Boolean(s.cult && !s.cult.id.startsWith('cult_christian_'))
    if (inCovertCult || s.secretProphet || s.antiCultGroup || s.demon || s.currentJob === 'Prophet') return null
    if (s.health < 50) return null
    if (Math.random() < 0.15) return null

    const world = this.deps.world
    const here = world.getBuildingAt(Math.round(s.position.x), Math.round(s.position.y))?.name
    const home = this.deps.findBuildingOfType(agent, 'home')
    const work = this.deps.findJobBuilding(agent)
    const clock = this.deps.simManager.getDayNight()
    const minute = clock.hour * 60 + clock.minute
    const evening = minute >= 17 * 60 || minute < 6 * 60

    if (home && here === home.name && Math.random() < 0.75) {
      return {
        action: 'rest',
        target: null,
        reasoning: 'Finished talking; resting at home for a while.',
        dialogue: '',
        emotionalState: s.emotionalState,
        durationMinutes: 30 + Math.floor(Math.random() * 31),
      }
    }

    const options: { name: string; weight: number }[] = []
    const add = (name: string | null | undefined, weight: number) => {
      if (!name || name === here || weight <= 0 || options.some((option) => option.name === name)) return
      options.push({ name, weight })
    }
    const plannedStop = this.deps.getRemainingSchedule(agent.state.id)?.blocks.find((block) => block.target && block.target !== here)
    add(plannedStop?.target, 4)
    add(home?.name, evening ? 3 : 1)
    add(work?.name, evening ? 0 : 2)
    const others = world.getBuildings().filter((building) => building.name !== here)
    if (others.length > 0) add(others[Math.floor(Math.random() * others.length)].name, 1)
    const total = options.reduce((sum, option) => sum + option.weight, 0)
    if (total === 0) return null
    let roll = Math.random() * total
    const chosen = options.find((option) => (roll -= option.weight) < 0) ?? options[0]
    return {
      action: 'move',
      target: chosen.name,
      reasoning: `Finished talking; heading to ${chosen.name}.`,
      dialogue: '',
      emotionalState: s.emotionalState,
      durationMinutes: 15 + Math.floor(Math.random() * 21),
    }
  }

  // What a calm villager does when a task ends and the next planned block is not yet due: what the body needs
  // first, then company, then the day's work. Every target is a real person or building (so none can be made up),
  // and talk is never chosen here: walking toward someone is how a chat starts, and the encounter system gives it
  // its opener and the model its dialogue, once, instead of a 3,000-token decision for each villager.
  // 1 in 10 still goes to the model so the day is not uniform. ?autopilot=0 turns it off.
  private buildRoutineDecision(agent: Agent, trigger: DecisionTrigger, shadow = false): AgentAction | null {
    if (trigger.type !== 'task_complete') return null
    if (new URLSearchParams(window.location.search).get('autopilot') === '0') return null
    if (!shadow && Math.random() < 0.1) return null
    const s = agent.state
    const world = this.deps.world
    const here = world.getBuildingAt(Math.round(s.position.x), Math.round(s.position.y))?.name
    const home = this.deps.findBuildingOfType(agent, 'home')
    const work = this.deps.findJobBuilding(agent)
    const clock = this.deps.simManager.getDayNight()
    const minute = clock.hour * 60 + clock.minute
    const day = minute >= 6 * 60 && minute < 17 * 60
    // the next planned block is soon: let the plan have it
    const next = this.deps.getRemainingSchedule(s.id)?.blocks[0]
    const gap = next ? next.startMinute - minute : 90
    if (gap < 12 && gap > -30) return null
    const long = (low: number, high: number): number => Math.max(15, Math.min(gap > 0 ? gap : high, low + Math.floor(Math.random() * (high - low + 1))))

    const options: { weight: number; make: () => AgentAction }[] = []
    const act = (weight: number, make: () => AgentAction): void => { if (weight > 0) options.push({ weight, make }) }
    const mood = s.emotionalState
    const base = (action: string, target: string | null, reasoning: string, minutes: number): AgentAction =>
      ({ action, target, reasoning, dialogue: '', emotionalState: mood, durationMinutes: minutes })

    // hunger runs 0 to about 60 in practice; the model ate at any of it, most at midday and supper
    const mealtime = (minute >= 11 * 60 && minute < 14 * 60) || (minute >= 17 * 60 && minute < 20 * 60)
    if (s.needs.hunger >= 15) act((s.needs.hunger / 10) * (mealtime ? 2 : 0.5), () => base('eat', null, 'Hungry; going to get a meal.', 30))
    if (s.needs.energy <= 30 && home) act(5, () => base('rest', null, 'Worn out; going home to rest.', long(30, 60)))

    // company: someone they like, who is free to be walked up to; the lonelier and friendlier, the likelier
    const loneliness = (100 - s.needs.social) / 100
    const wantsCompany = 0.4 + s.personality.friendliness * 2 + loneliness * 2
    const free = this.deps.getAgents().filter((other) => other.state.id !== s.id && other.state.alive && !other.state.demon &&
      !other.isConversationActive() && other.state.currentJob !== 'Investigator')
    const liked = free.map((other) => {
      const rel = s.relationships.find((r) => r.agentId === other.state.id)
      const regard = rel?.type === RelationshipType.FRIEND || rel?.type === RelationshipType.ALLY || rel?.type === RelationshipType.ROMANTIC ? 3
        : rel?.type === RelationshipType.ENEMY || rel?.type === RelationshipType.FEAR ? 0 : 1
      return { other, regard }
    }).filter((x) => x.regard > 0)
    const pickPerson = (): Agent | null => {
      const total = liked.reduce((n, x) => n + x.regard, 0)
      if (!total) return null
      let roll = Math.random() * total
      return (liked.find((x) => (roll -= x.regard) < 0) ?? liked[0]).other
    }
    if (liked.length) {
      act(wantsCompany * 2, () => {
        const person = pickPerson()
        return person ? base('move', person.state.name, `Wanting company; going to find ${person.state.name}.`, long(15, 40)) : base('idle', null, 'Taking a moment.', 15)
      })
    }
    // somewhere people gather
    const hubs = world.getBuildings().filter((b) => ['tavern', 'market', 'church', 'town_square'].includes(String(b.type).toLowerCase()) && b.name !== here)
    if (hubs.length) act(day ? 0.8 : 1.2, () => { const hub = hubs[Math.floor(Math.random() * hubs.length)]; return base('move', hub.name, `Heading to ${hub.name}.`, long(20, 45)) })
    // the planned stop, a little early; the workplace by day; home by evening
    if (next?.target && next.target !== here && world.getBuildings().some((b) => b.name === next.target)) act(3, () => base('move', next.target!, `Heading to ${next.target} ahead of the day's plan.`, long(15, 30)))
    if (work && work.name !== here && day) act(3, () => base('work', work.name, `Back to work at ${work.name}.`, long(30, 90)))
    else if (work && day) act(2, () => base('work', work.name, 'Getting on with the work.', long(30, 90)))
    if (home && home.name !== here && !day) act(3, () => base('move', home.name, 'Heading home for the evening.', long(20, 40)))
    // staying where people are is how most chats start
    act(liked.some((x) => x.other.distanceTo(s) < 8) ? 2 + wantsCompany : 1, () => base('idle', null, 'Lingering a while.', 15 + Math.floor(Math.random() * 16)))

    const total = options.reduce((n, o) => n + o.weight, 0)
    if (total === 0) return null
    let roll = Math.random() * total
    return (options.find((o) => (roll -= o.weight) < 0) ?? options[0]).make()
  }

  // The model sometimes names a place or person that is not there ("the church bell", "Mr Harlow"). Rather than
  // waste the answer, point it at the closest real name sharing a word with it; no second request.
  private snapTarget(decision: AgentAction, agent: Agent): void {
    const target = decision.target?.trim()
    if (!target || !['move', 'talk', 'help', 'steal', 'attack', 'interrogate', 'investigate', 'flee'].includes(decision.action)) return
    if (this.deps.resolveTarget(target) !== null) return
    const words = target.toLowerCase().split(/[^a-z']+/).filter((w) => w.length > 2 && !['the', 'and', 'old', 'mrs', 'mr', 'miss'].includes(w))
    if (!words.length) return
    const names = [
      ...this.deps.getAgents().filter((a) => a.state.alive && a.state.id !== agent.state.id).map((a) => a.state.name),
      ...this.deps.world.getBuildings().map((b) => b.name),
    ]
    let best: string | null = null
    let bestScore = 0
    for (const name of names) {
      const parts = name.toLowerCase().split(/[^a-z']+/)
      const score = words.filter((w) => parts.includes(w)).length
      if (score > bestScore) { best = name; bestScore = score }
    }
    if (best) {
      decision.target = best
    }
  }

  // Dev aid (?logDecisions=1): records what the model chose alongside the villager's full state,
  // so rule-based replacements for routine decisions can be scored against it offline.
  // Read it with `JSON.stringify(window.__decisionLog)`. Does nothing unless the flag is set.
  private recordDecisionForAnalysis(
    agent: Agent,
    trigger: DecisionTrigger,
    schedule: DailySchedule | undefined,
    decision: AgentAction,
    source: 'model' | 'autopilot' = 'model'
  ): void {
    if (new URLSearchParams(window.location.search).get('logDecisions') !== '1') return
    const state = agent.state
    const here = this.deps.world.getBuildingAt(Math.round(state.position.x), Math.round(state.position.y))
    const clock = this.deps.simManager.getDayNight()
    const log = ((window as unknown as { __decisionLog?: unknown[] }).__decisionLog ??= [])
    log.push({
      agent: state.name,
      source,
      trigger: trigger.type,
      completed: trigger.completedAction ?? null,
      triggerText: trigger.description.slice(0, 160),
      job: state.currentJob ?? null,
      home: this.deps.findBuildingOfType(agent, 'home')?.name ?? null,
      jobBuilding: this.deps.findJobBuilding(agent)?.name ?? null,
      at: here ? { name: here.name, type: here.type } : null,
      day: clock.day,
      minute: clock.hour * 60 + clock.minute,
      hunger: Math.round(state.needs.hunger),
      energy: Math.round(state.needs.energy),
      social: Math.round(state.needs.social),
      wealth: Math.round(state.wealth),
      health: Math.round(state.health),
      mood: state.emotionalState,
      personality: state.personality,
      nearby: agent.getNearbyAgents(this.deps.getAgents()).map((other) => other.state.name),
      inConversation: agent.isConversationActive(),
      cult: Boolean(state.cult),
      insane: agent.isInsane(),
      plan: schedule?.blocks.slice(0, 2).map((block) => ({ start: block.startMinute, action: block.action, target: block.target })) ?? [],
      decision: { action: decision.action, target: decision.target, dialogue: Boolean(decision.dialogue), duration: decision.durationMinutes, mood: decision.emotionalState },
      // what the rule would have done, to score it against the model
      rule: source === 'model' && trigger.type === 'task_complete' ? (() => { const r = this.buildRoutineDecision(agent, trigger, true); return r ? { action: r.action, target: r.target, duration: r.durationMinutes } : null })() : undefined,
      calm: isCalm(agent),
    })
  }

  enqueueDecision(agentId: string, trigger: DecisionTrigger): void {
    // A catatonic villager makes no decisions at all.
    if (this.deps.getAgents().find((a) => a.state.id === agentId)?.state.madness?.kind === 'catatonia') return
    const queue = this.state.decisionQueue.get(agentId) ?? []
    if (trigger.eventId && queue.some((queued) => queued.eventId === trigger.eventId)) return
    if (trigger.type === 'world_event' || trigger.type === 'prophecy' || trigger.type === 'seek_cult_leader') queue.unshift(trigger)
    else queue.push(trigger)
    this.state.decisionQueue.set(agentId, queue)
    const queuedName = this.deps.getAgents().find((a) => a.state.id === agentId)?.state.name
    const free = !this.state.pendingDecisions.has(agentId) && !this.systems.scheduleSystem.state.activeBlocks.has(agentId)
    if (queuedName && free) llmLog.queued(queuedName)
    if (!this.state.pendingDecisions.has(agentId)) {
      const agent = this.deps.getAgents().find((a) => a.state.id === agentId)
      const isInvestigator = agent?.state.currentJob === 'Investigator' || agent?.state.outsider?.kind === 'investigator'
      this.state.llmRequestStatuses.set(agentId, isInvestigator ? 'idle' : 'pending')
    }
  }

  mergeTriggers(triggers: DecisionTrigger[]): DecisionTrigger {
    const primary = triggers[triggers.length - 1]
    const rumourId = [...triggers].reverse().find((trigger) => trigger.rumourId)?.rumourId
    return {
      ...primary,
      rumourId,
      description: triggers.map((trigger) => trigger.description).join('\n'),
      causationIds: [...new Set(triggers.flatMap((trigger) => trigger.causationIds))],
    }
  }

  applyReputationEffect(event: SimulationEvent): void {
    const actor = this.deps.getAgents().find((agent) => agent.state.id === event.agentId)
    if (!actor) return

    let delta = 0
    if (event.type === 'attack') delta = event.outcome === 'death' ? -15 : -10
    else if (event.type === 'theft' && event.outcome === 'success') delta = -12
    else if (event.type === 'destroy_building' && event.outcome === 'destroyed') delta = -10
    else if (event.type === 'help' && event.outcome === 'healed') delta = 6
    else if (event.type === 'build' && event.outcome === 'built') delta = 4
    else if (event.type === 'investigation' && event.actionType === ActionType.INVESTIGATE) delta = 3

    if (delta !== 0) {
      actor.state.reputation = Math.max(0, Math.min(100, actor.state.reputation + delta))
    }
  }

  handleDecisionEvent(event: SimulationEvent): void {
    if (this.state.processedEventIds.has(event.id)) return
    this.state.processedEventIds.add(event.id)
    if (this.state.processedEventIds.size > 1000) {
      this.state.processedEventIds = new Set(Array.from(this.state.processedEventIds).slice(-500))
    }
    this.applyReputationEffect(event)

    if (event.worldStateDelta.summoningInvitation === true) return

    if (event.type === 'weather') {
      for (const agent of this.deps.getAgents().filter((candidate) => candidate.state.alive)) {
        agent.addRecentMemory(event)
      }
      return
    }

    if (event.type === 'attack' && event.outcome === 'injury' && event.targetId) {
      this.systems.justiceSystem.sendAttackVictimToAuthority(event)
    }

    const interactionEvent =
      event.type === 'conversation' ||
      event.type === 'attack' ||
      event.type === 'theft' ||
      event.type === 'death' ||
      (event.type === 'help' && event.outcome === 'healed')
    if (interactionEvent && event.targetId && event.targetId !== event.agentId) {
      const target = this.deps.getAgents().find((candidate) => candidate.state.id === event.targetId)
      const speaker = this.deps.getAgents().find((candidate) => candidate.state.id === event.agentId)
      const conversation = event.type === 'conversation' ? target?.getActiveConversation() : null
      if (conversation && conversation.exchanges.length >= conversation.maxTurns) {
        if (target && speaker) this.deps.conversationManager.closeConversation(target, speaker)
      } else if (
        event.type === 'conversation' &&
        this.systems.socialSystem.state.pregeneratedConversations.has(this.systems.socialSystem.conversationPairKey(event.agentId, event.targetId))
      ) {
        // The rest of this exchange is pre-written; advancePregeneratedConversations drives it directly.
      } else {
        this.enqueueDecision(event.targetId, {
          type: 'interaction',
          description: event.description,
          eventId: event.id,
          causationIds: [event.id],
        })
      }
    }

    if (event.type === 'conversation') {
      this.systems.rumourSystem.maybeSpreadRumour(event)
      this.systems.religionSystem.maybeResolveReligiousConversion(event)
    }

    this.systems.rumourSystem.maybeCreateNaturalRumour(event)

    const notableWorldEvent = ['death', 'destroy_building', 'build'].includes(event.type)
    if (notableWorldEvent) {
      const source = this.deps.getAgents().find((candidate) => candidate.state.id === event.agentId)
      if (!source) return
      for (const observer of this.deps.getAgents()) {
        if (!observer.state.alive || observer.state.id === event.agentId || observer.state.id === event.targetId) continue
        if (observer.distanceTo(source.state) <= 8) {
          observer.addRecentMemory(event)
          this.enqueueDecision(observer.state.id, {
            type: 'world_event',
            description: event.description,
            eventId: event.id,
            causationIds: [event.id],
          })
        }
      }
    }
  }

  processDecisionQueue(): void {
    if (!this.deps.aiProvider?.isAvailable() || !this.canStartSharedRequest() || this.systems.storySystem.hasPendingNarrations()) return

    const queuedAgents = Array.from(this.state.decisionQueue.entries()).sort(
      ([firstId, firstTriggers], [secondId, secondTriggers]) =>
        Number(secondTriggers.some((trigger) => trigger.type === 'prophecy' || trigger.type === 'prophetic_task' || trigger.type === 'seek_cult_leader')) -
        Number(firstTriggers.some((trigger) => trigger.type === 'prophecy' || trigger.type === 'prophetic_task' || trigger.type === 'seek_cult_leader')) ||
        Number(secondTriggers.some((trigger) => trigger.type === 'world_event')) -
        Number(firstTriggers.some((trigger) => trigger.type === 'world_event')) ||
        Number(this.systems.rumourSystem.hasPriorityConstableRumour(secondId, secondTriggers)) -
        Number(this.systems.rumourSystem.hasPriorityConstableRumour(firstId, firstTriggers))
    )
    for (const [agentId, triggers] of queuedAgents) {
      if (!this.canStartSharedRequest()) return
      if (triggers.length === 0 || this.state.pendingDecisions.has(agentId)) continue
      if (this.systems.scheduleSystem.state.activeBlocks.has(agentId) && !triggers.some((trigger) =>
        trigger.type === 'prophecy' || trigger.type === 'prophetic_task' || trigger.type === 'world_event' || trigger.type === 'seek_cult_leader'
      )) continue
      const agent = this.deps.getAgents().find((candidate) => candidate.state.id === agentId)
      if (!agent?.state.alive) {
        this.state.decisionQueue.delete(agentId)
        continue
      }
      const isInvestigator = agent.state.currentJob === 'Investigator' || agent.state.outsider?.kind === 'investigator'
      if (agent.state.demon || isInvestigator) {
        this.state.decisionQueue.delete(agentId)
        continue
      }

      // by rule, a finished task needs no thought: the plan or the usual duties carry on, and in the gap before the
      // next planned block a calm villager does what their needs, nature and company suggest (buildRoutineDecision)
      let ruled: AgentAction | null = null
      // ?shadowRules=1 (with ?logDecisions=1): ask the model for these too, and log what the rule would have done
      if (routineByRules() && new URLSearchParams(window.location.search).get('shadowRules') !== '1' && isCalm(agent) && !agent.isConversationActive() &&
        triggers.every((t) => !t.rumourId && (t.type === 'task_complete' || t.type === 'day_start' || t.type === 'idle_recovery'))) {
        // someone near has a rumour to hear or tell: that conversation is the model's (the rumour spreading is the point)
        // (not at night: everyone is sent to bed then, so a chat at three in the morning is not the point)
        const night = !this.deps.simManager.getDayNight().isDaytime
        const rumourNear = !night && agent.getNearbyAgents(this.deps.getAgents()).some((other) => this.deps.hasRumourPropagationOpportunity(agent, other))
        // at night the plan (sleep) carries on; by day the rule decides
        if (!rumourNear && !night) ruled = triggers.every((t) => t.type === 'task_complete') ? this.buildRoutineDecision(agent, triggers[triggers.length - 1]) : null
        if (!ruled && !rumourNear) {
          this.state.decisionQueue.delete(agentId)
          this.state.llmRequestStatuses.set(agentId, 'idle')
          llmLog.dequeued(agent.state.name)
          continue
        }
      }

      const priorityProphecyIndex = triggers.findIndex((candidate) =>
        candidate.type === 'prophecy' || candidate.type === 'prophetic_task' || candidate.type === 'seek_cult_leader'
      )
      const priorityWorldEventIndex = priorityProphecyIndex < 0
        ? triggers.findIndex((candidate) => candidate.type === 'world_event')
        : -1
      const priorityRumourIndex = priorityProphecyIndex < 0 && priorityWorldEventIndex < 0 && agent.state.currentJob === 'Constable'
        ? triggers.findIndex((candidate) => candidate.rumourId &&
            this.systems.rumourSystem.isRumourUnresolved(candidate.rumourId) &&
            this.systems.rumourSystem.isAgentUndecidedAboutRumour(agentId, candidate.rumourId))
        : -1
      const selectedTriggers = priorityProphecyIndex >= 0
        ? triggers.splice(priorityProphecyIndex, 1)
        : priorityWorldEventIndex >= 0
        ? triggers.splice(priorityWorldEventIndex, 1)
        : priorityRumourIndex >= 0
        ? triggers.splice(priorityRumourIndex, 1)
        : triggers.splice(0)
      const trigger = this.mergeTriggers(selectedTriggers)
      llmLog.dequeued(agent.state.name)
      const promise = (async () => {
        const conversationPartnerId = agent.getConversationPartnerId()
        const conversation = agent.getActiveConversation()
        const lastExchange = conversation?.exchanges[conversation.exchanges.length - 1]
        const mustRespondToPartner =
          conversationPartnerId !== null &&
          lastExchange !== undefined &&
          lastExchange.speakerId !== agentId
        const schedule = this.deps.getRemainingSchedule(agentId)
        let decision: AgentAction
        const autopilot = ruled ?? (selectedTriggers.length === 1
          ? this.buildPostConversationDecision(agent, trigger, mustRespondToPartner)
          : null)
        if (autopilot) {
          decision = autopilot
          this.state.autopilotDecisions++
          this.recordDecisionForAnalysis(agent, trigger, schedule, decision, 'autopilot')
          this.state.llmRequestStatuses.set(agentId, 'idle')
        } else if (trigger.type === 'prophetic_task' && trigger.propheticTask) {
          decision = this.systems.religionSystem.buildPropheticTaskDecision(agent, trigger.propheticTask)
        } else if (trigger.type === 'seek_cult_leader') {
          decision = this.systems.cultSystem.buildSeekCultLeaderDecision(agent)
        } else if (trigger.type === 'prophecy' && trigger.rumourId) {
          const revelation = this.deps.rumours.get(trigger.rumourId)
          if (!revelation) return
          const deityName = revelation.provenance.deityName ?? 'The Divine'
          let interpretation: PropheticInterpretation
          try {
            interpretation = await this.deps.runLLMRequestWithRetry(
              agentId,
              `${agent.state.name} prophetic interpretation`,
              () => this.deps.aiProvider!.interpretDivineRevelation(
                agent.state.name,
                this.deps.promptBuilder.buildPropheticInterpretationPrompt(
                  agent, this.deps.getAgents(), revelation.text, deityName
                )
              ),
              4
            )
          } catch (error) {
            if (this.isAgentRefreshCancellation(error)) return
            console.warn(`[AgentManager] ${agent.state.name}'s prophetic interpretation failed after four attempts; using a command-aware fallback.`, error)
            llmLog.fallback(agent.state.name, 'revelation')
            interpretation = this.systems.religionSystem.buildFallbackPropheticInterpretation(agent, revelation, deityName)
          }
          decision = await this.systems.religionSystem.applyPropheticInterpretation(agent, revelation, interpretation, trigger.causationIds)
        } else {
          const prompt = this.deps.promptBuilder.buildTriggeredDecisionPrompt(
            agent,
            this.deps.getAgents(),
            trigger,
            schedule,
            this.systems.socialSystem.state.lastActions.get(agentId),
            this.deps.conversationManager.getConversationContext(agent, this.deps.getAgents()),
            [
              trigger.rumourId ? this.systems.rumourSystem.buildBeliefActionContext(agent, trigger.rumourId) : '',
              this.systems.rumourSystem.buildRumourConversationContext(agent, conversationPartnerId),
            ].filter(Boolean).join('\n')
          )
          decision = await this.deps.runLLMRequestWithRetry(
            agentId,
            `${agent.state.name} ${trigger.type} decision`,
            () => this.deps.aiProvider!.decide(agent.state.name, prompt, mustRespondToPartner ? 'reply in conversation' : trigger.type)
          )
          this.snapTarget(decision, agent)
          this.recordDecisionForAnalysis(agent, trigger, schedule, decision)
        }
        if (
          trigger.type !== 'world_event' && trigger.type !== 'prophecy' &&
          this.state.decisionQueue.get(agentId)?.some((queued) => queued.type === 'world_event' || queued.type === 'prophecy')
        ) {
          if (!autopilot) llmLog.discarded(agent.state.name)
          return
        }
        const activeCourt = this.systems.justiceSystem.state.activeCourtRumourId
          ? this.deps.rumours.get(this.systems.justiceSystem.state.activeCourtRumourId)?.resolutionCourt
          : undefined
        if (
          activeCourt &&
          (activeCourt.participantIds.includes(agent.state.id) ||
            activeCourt.accusedAgentId === agent.state.id)
        ) {
          // This request began before court was convened. Discard its stale
          // result so it cannot pull a participant away from the proceeding.
          llmLog.discarded(agent.state.name)
          return
        }
        if (this.systems.scheduleSystem.state.activeBlocks.get(agentId)?.summonLeaderId) {
          // Discard a response requested before ritual selection so it cannot
          // replace deterministic following with a conversational reaction.
          llmLog.discarded(agent.state.name)
          return
        }
        if (mustRespondToPartner && conversationPartnerId) {
          this.systems.socialSystem.forceConversationResponse(agent, decision, conversationPartnerId)
        }
        if (trigger.rumourId && trigger.type !== 'prophecy' && trigger.type !== 'prophetic_task') {
          const rumour = this.deps.rumours.get(trigger.rumourId)
          if (rumour && this.systems.rumourSystem.findKnownDeceased(agent, rumour)) {
            decision.emotionalState = 'grieving'
          }
          const authority = rumour ? this.systems.rumourSystem.getInvestigationAuthority(agent, rumour) : null
          const constableMayInvestigate = agent.state.currentJob === 'Constable' && rumour?.status === 'investigating'
          const shouldInvestigate = rumour && authority && !rumour.archived &&
            this.systems.rumourSystem.isAgentUndecidedAboutRumour(agentId, rumour.id) &&
            (rumour.status === 'unverified' || constableMayInvestigate) &&
            !rumour.investigatorIds.includes(agent.state.id)
          if (shouldInvestigate && rumour && authority) {
            if (mustRespondToPartner) {
              this.systems.rumourSystem.ensureRumourMentioned(agent, decision, rumour, false)
              this.enqueueDecision(agentId, {
                type: 'rumour',
                description: `Follow up on your authority to investigate this rumour: "${rumour.text}"`,
                rumourId: rumour.id,
                causationIds: trigger.causationIds,
              })
            } else {
              this.systems.rumourSystem.prepareInvestigationDecision(agent, decision, rumour, authority)
            }
          } else if (
            rumour &&
            !this.systems.rumourSystem.isAgentUndecidedAboutRumour(agentId, rumour.id) &&
            decision.action === 'investigate'
          ) {
            decision.action = 'work'
            decision.target = this.deps.findJobBuilding(agent)?.name ?? null
            decision.dialogue = ''
            decision.durationMinutes = 30
            decision.reasoning = `Returning to regular duties after deciding the rumour is ${this.systems.rumourSystem.getOrCreateRumourBelief(rumour, agent).stance === 'believer' ? 'credible' : 'not credible'}`
          }
          if (rumour) {
            const belief = this.systems.rumourSystem.getOrCreateRumourBelief(rumour, agent)
            if (
              belief.stance === 'believer' &&
              decision.justiceResponse &&
              this.systems.rumourSystem.findAccusedAgent(rumour)?.state.id !== agent.state.id
            ) {
              belief.justiceResponse = decision.justiceResponse
              belief.justiceResponseExplicit = true
            }
          }
          if (rumour && ['talk', 'attack', 'steal', 'help'].includes(decision.action)) {
            const mutation = this.systems.rumourSystem.maybeMutateRumour(agent, rumour)
            if (mutation.id !== rumour.id && decision.action === 'talk') {
              const mutationLine = `The story may be different now: ${mutation.text}`
              decision.dialogue = decision.dialogue?.trim()
                ? `${decision.dialogue.trim()} ${mutationLine}`
                : mutationLine
            }
          }
          if (rumour) this.systems.rumourSystem.attachHostileActionToBelief(agent, rumour, decision)
          this.systems.rumourSystem.recordRumourResponse(trigger.rumourId, agent, decision)
        }
        if (trigger.type === 'idle_recovery') {
          const socialTarget = this.deps.getAgents().find((candidate) =>
            candidate.state.id === trigger.targetAgentId &&
            candidate.state.alive &&
            !candidate.isConversationActive()
          ) ?? this.systems.socialSystem.findNearestAvailableSocialTarget(agent)
          if (socialTarget) {
            const nearby = agent.distanceTo(socialTarget.state) <= 4
            decision.action = nearby ? 'talk' : 'move'
            decision.target = socialTarget.state.name
            decision.durationMinutes = nearby ? 15 : 30
            decision.reasoning = `[idle recovery] Seeking out ${socialTarget.state.name} for social contact after prolonged inactivity.`
            if (nearby && !decision.dialogue?.trim()) {
              decision.dialogue = `Hi, ${socialTarget.state.name.split(' ')[0]}. I thought I'd come see how you're doing.`
            }
          } else {
            decision.action = 'work'
            decision.target = this.deps.findJobBuilding(agent)?.name ?? null
            decision.reasoning = '[idle recovery] Staying occupied because nobody is currently available to talk.'
            decision.durationMinutes = 30
          }
        }
        const isAlreadySleeping = this.systems.scheduleSystem.state.activeBlocks.get(agent.state.id)?.action.action === 'sleep'
        const isInReligiousFervour = this.systems.religionSystem.state.religiousFervourTargets.has(agent.state.id)
        if (agent.state.alive && !isAlreadySleeping && !isInReligiousFervour) {
          this.systems.scheduleSystem.startBlock(agent, decision, trigger.causationIds, trigger.rumourId, false, trigger.propheticTask)
        }
      })()

      this.state.sharedLLMRequests++
      const pendingRumourInvestigation = trigger.rumourId
        ? this.systems.rumourSystem.isAgentUndecidedAboutRumour(agentId, trigger.rumourId) &&
          Boolean(this.systems.rumourSystem.getInvestigationAuthority(agent, this.deps.rumours.get(trigger.rumourId)!))
        : false
      const pendingLabel = trigger.type === 'rumour'
        ? pendingRumourInvestigation
          ? 'planning a rumour investigation'
          : 'reacting to a rumour'
        : trigger.type === 'prophecy'
          ? 'interpreting a divine revelation'
        : trigger.type === 'prophetic_task'
          ? 'fulfilling a prophetic command'
        : trigger.type === 'interaction'
          ? 'thinking about an interaction'
          : trigger.type === 'idle_recovery'
            ? 'looking for someone to talk to'
          : 'thinking'
      this.systems.scheduleSystem.state.pendingActivityLabels.set(agentId, pendingLabel)
      this.state.pendingDecisions.set(agentId, promise)
      const startedInEpoch = this.state.counterEpoch
      promise
        .catch((error) => {
          console.error(`[AgentManager] Failed to apply ${agent.state.name}'s completed decision:`, error)
        })
        .finally(() => {
          this.state.progress++
          // A decision that outlived a watchdog reset must not undo the reset's bookkeeping.
          if (this.state.pendingDecisions.get(agentId) === promise) {
            this.state.pendingDecisions.delete(agentId)
            this.systems.scheduleSystem.state.pendingActivityLabels.delete(agentId)
          }
          if (startedInEpoch === this.state.counterEpoch) this.state.sharedLLMRequests = Math.max(0, this.state.sharedLLMRequests - 1)
        })
    }
  }

  canStartSharedRequest(): boolean {
    // just after a stall was broken, only a couple of requests at a time, so the model is not swamped again
    const cap = performance.now() < this.state.recoveryUntil ? Math.min(this.state.maxSharedLLMRequests, this.state.recoveryMaxConcurrent) : this.state.maxSharedLLMRequests
    return !this.state.llmRequestInFlight && this.state.sharedLLMRequests < cap
  }

  executeLLMDecision(agent: Agent, decision: AgentAction, causationIds: string[] = []): string {
    const actionType = ACTION_MAP[decision.action] ?? ActionType.IDLE
    const emotion = EMOTION_MAP[decision.emotionalState] ?? EmotionalState.NEUTRAL

    agent.state.emotionalState = emotion
    agent.state.lastReasoning = decision.reasoning
    let targetId: string | null = null
    let description = decision.reasoning

    switch (decision.action) {
      case 'move': {
        const target = this.deps.resolveTarget(decision.target)
        if (target) {
          agent.moveTo(target.x, target.y)
          description = `Moving to ${decision.target ?? 'a location'}`
        } else {
          const randomPos = this.deps.findRandomWalkablePosition()
          agent.moveTo(randomPos.x, randomPos.y)
          description = 'Wandering'
        }
        break
      }

      case 'talk': {
        agent.state.path = []
        agent.state.pathIndex = 0
        const nearby = agent.getNearbyAgents(this.deps.getAgents())
        if (nearby.length > 0) {
          const targetAgent = decision.target
            ? this.deps.findAgentByName(decision.target, nearby)
            : nearby[Math.floor(Math.random() * nearby.length)]
          if (targetAgent) this.systems.rumourSystem.ensurePendingRumourShare(agent, targetAgent, decision)
          if (
            targetAgent &&
            agent.state.seekingCultJoin &&
            targetAgent.state.cult?.id === agent.state.seekingCultJoin.cultId &&
            ['leader', 'founder'].includes(targetAgent.state.cult.role)
          ) {
            this.systems.cultSystem.completeWillingCultJoin(agent, targetAgent)
          }
          if (
            targetAgent &&
            agent.state.beliefSystem.religiousStance === 'believer' &&
            targetAgent.state.beliefSystem.religiousStance === 'undecided'
          ) {
            const conversionChance = Math.min(0.45, 0.08 + agent.state.beliefSystem.faith / 300)
            if (Math.random() < conversionChance) {
              const appeal = `I hope you will consider faith in God and keep your heart open to belief.`
              decision.dialogue = decision.dialogue?.trim()
                ? `${decision.dialogue.trim()} ${appeal}`
                : appeal
            }
          }
          if (targetAgent && decision.dialogue) {
            const simTime = this.deps.simManager.getSimTime()
            const status = this.deps.conversationManager.checkConversationEligibility(agent, targetAgent, simTime)

            if (status === 'tooFar') {
              description = `${targetAgent.state.name} is too far to talk to`
            } else if (status === 'busy') {
              description = `${targetAgent.state.name} is already talking to someone else`
            } else if (status === 'cooldown') {
              description = 'Too soon to talk to them again'
            } else if (status === 'active') {
              const added = this.deps.conversationManager.addTurn(agent, targetAgent, decision.dialogue, simTime)
              if (added) {
                this.deps.agentInteraction.handleConversation(agent, targetAgent, decision.dialogue)
                targetId = targetAgent.state.id
                description = `Continuing conversation with ${targetAgent.state.name}: ${decision.dialogue}`
              } else {
                description = `Could not continue conversation with ${targetAgent.state.name}`
              }
            } else {
              const topic = decision.reasoning || 'general'
              const started = this.deps.conversationManager.initiateConversation(
                agent,
                targetAgent,
                decision.dialogue,
                topic,
                simTime
              )
              if (started) {
                this.deps.agentInteraction.handleConversation(agent, targetAgent, decision.dialogue)
                this.systems.socialSystem.maybeBatchGenerateConversation(agent, targetAgent, agent, decision.dialogue, topic)
                targetId = targetAgent.state.id
                description = `Started conversation with ${targetAgent.state.name}: ${decision.dialogue}`
              } else {
                description = `Could not start conversation with ${targetAgent.state.name}`
              }
            }
          } else if (!decision.dialogue) {
            description = 'Wanted to talk but had nothing to say'
          }
        }
        break
      }

      case 'work': {
        agent.state.path = []
        agent.state.pathIndex = 0
        this.deps.worldInteraction.handleWork(agent, this.deps.getAgents())
        description = 'Working'
        break
      }

      case 'investigate': {
        const destination = this.deps.resolveTarget(decision.target)
        if (destination) agent.moveTo(destination.x, destination.y)
        else {
          agent.state.path = []
          agent.state.pathIndex = 0
        }
        description = decision.reasoning
        break
      }

      case 'interrogate': {
        const target = decision.target ? this.deps.findAgentByName(decision.target, this.deps.getAgents()) : undefined
        targetId = target?.state.id ?? null
        if (target?.state.alive && agent.distanceTo(target.state) > 4) {
          agent.moveTo(Math.round(target.state.position.x), Math.round(target.state.position.y))
          description = `${agent.state.name} is approaching ${target.state.name} for interrogation.`
        } else {
          agent.state.path = []
          agent.state.pathIndex = 0
          description = target
            ? `${agent.state.name} began interrogating ${target.state.name} about a hidden affiliation.`
            : `${agent.state.name} could not identify anyone to interrogate.`
        }
        break
      }

      case 'call_examiner': {
        agent.state.path = []
        agent.state.pathIndex = 0
        const examiner = this.systems.outsiderSystem.createOutsider('examiner', agent)
        targetId = examiner?.state.id ?? null
        description = examiner
          ? `${agent.state.name} called upon ${examiner.state.name}, an Examiner from outside the town.`
          : `${agent.state.name} could not call another Examiner.`
        break
      }

      case 'rest': {
        const home = this.deps.findBuildingOfType(agent, 'home')
        if (home) {
          agent.moveTo(home.position.x + 1, home.position.y + 1)
          agent.rest()
          description = 'Resting at home'
        } else {
          agent.state.path = []
          agent.state.pathIndex = 0
          agent.rest()
          description = 'Taking a rest'
        }
        break
      }

      case 'cry': {
        agent.state.path = []
        agent.state.pathIndex = 0
        description = decision.reasoning || `${agent.state.name} stopped to cry`
        break
      }

      case 'pray':
      case 'conjure':
      case 'summon':
      case 'resurrect':
      case 'heal':
      case 'bless':
      case 'curse':
      case 'ritual': {
        agent.state.path = []
        agent.state.pathIndex = 0
        const target = decision.target ? this.deps.findAgentByName(decision.target, this.deps.getAgents()) : undefined
        targetId = target?.state.id ?? null
        description = `${agent.state.name} began the ${decision.action} rite${target ? ` for ${target.state.name}` : ''}: ${decision.reasoning}`
        break
      }

      case 'preach': {
        const cult = agent.state.cult
        const shrine = cult ? this.systems.cultSystem.findCultShrine(cult.id) : undefined
        const convertTarget = cult ? this.systems.cultSystem.findNearestConvertTarget(agent, cult) : undefined
        const preachApproachRadius = CultSystem.PREACH_LISTEN_RADIUS - 3
        if (convertTarget && agent.distanceTo(convertTarget.state) > preachApproachRadius) {
          decision.target = convertTarget.state.name
          agent.moveTo(Math.round(convertTarget.state.position.x), Math.round(convertTarget.state.position.y))
          description = `${agent.state.name} set out from ${shrine ? shrine.name : 'their sanctuary'} to seek out ${convertTarget.state.name} and preach to them.`
        } else if (convertTarget) {
          decision.target = convertTarget.state.name
          agent.state.path = []
          agent.state.pathIndex = 0
          description = `${agent.state.name} began preaching to ${convertTarget.state.name}: ${decision.reasoning}`
        } else if (shrine) {
          const center = this.systems.cultSystem.getSummoningBuildingCenter(shrine)
          if (Math.hypot(agent.state.position.x - center.x, agent.state.position.y - center.y) > 3) {
            agent.moveTo(center.x, center.y)
            description = `${agent.state.name} traveled toward ${shrine.name} to preach before the congregation.`
          } else {
            agent.state.path = []
            agent.state.pathIndex = 0
            description = `${agent.state.name} began preaching at ${shrine.name}: ${decision.reasoning}`
          }
        } else {
          agent.state.path = []
          agent.state.pathIndex = 0
          description = `${agent.state.name} began the preach rite: ${decision.reasoning}`
        }
        break
      }

      case 'build_shrine': {
        agent.state.path = []
        agent.state.pathIndex = 0
        description = `${agent.state.name} began raising a shrine for ${agent.state.cult?.name ?? 'their cult'}: ${decision.reasoning}`
        break
      }

      case 'invite_cult': {
        const target = decision.target ? this.deps.findAgentByName(decision.target, this.deps.getAgents()) : undefined
        targetId = target?.state.id ?? null
        if (target?.state.alive && agent.distanceTo(target.state) > 4) {
          agent.moveTo(target.state.position.x, target.state.position.y)
        } else {
          agent.state.path = []
          agent.state.pathIndex = 0
        }
        description = target
          ? `${agent.state.name} prepared an invitation for ${target.state.name} to join ${agent.state.cult?.name ?? 'their cult'}.`
          : `${agent.state.name} wanted to recruit a cult member but named no villager.`
        break
      }

      case 'bribe': {
        const target = decision.target ? this.deps.findAgentByName(decision.target, this.deps.getAgents()) : undefined
        targetId = target?.state.id ?? null
        if (target?.state.alive && agent.distanceTo(target.state) > 4) {
          agent.moveTo(target.state.position.x, target.state.position.y)
        } else {
          agent.state.path = []
          agent.state.pathIndex = 0
        }
        description = target
          ? this.systems.politicalSystem.canAttemptCultBribery(agent, target)
            ? `${agent.state.name} approached ${target.state.name} to offer them a bribe to join ${agent.state.cult?.name ?? 'their cult'}.`
            : `${agent.state.name} approached ${target.state.name} to offer them a bribe to win their favor.`
          : `${agent.state.name} wanted to offer a bribe but named no villager.`
        break
      }

      case 'sleep': {
        const home = this.deps.findBuildingOfType(agent, 'home')
        if (home) {
          agent.moveTo(home.position.x + 1, home.position.y + 1)
          description = `Going home to sleep at ${home.name}`
        } else {
          agent.state.path = []
          agent.state.pathIndex = 0
          description = 'Sleeping where they are because no home is available'
        }
        break
      }

      case 'eat': {
        // The village has no restaurant or shop, so meals come from the tavern, the market
        // and the farm. The farm's fare is free; the market is cheap; the tavern costs most.
        const meals: Array<[string, number]> = [['tavern', 10], ['market', 5], ['farm', 0], ['restaurant', 10], ['shop', 5]]
        const options = meals
          .map(([type, price]) => ({ building: this.deps.findBuildingOfType(agent, type), price }))
          .filter((option): option is { building: import('@/types').Building; price: number } => option.building !== null)
        // the first place they can afford; failing that the cheapest (the farm feeds anyone)
        const choice =
          options.find((option) => agent.state.wealth >= option.price) ??
          [...options].sort((first, second) => first.price - second.price)[0]
        const eatBuilding = choice?.building ?? null
        const cost = choice?.price ?? 0
        if (eatBuilding) {
          agent.moveTo(eatBuilding.position.x + 1, eatBuilding.position.y + 1)
          agent.eat(Math.min(cost, agent.state.wealth))
          description = `Eating at ${eatBuilding.name}`
        } else {
          description = 'Looked for a meal but found nowhere to eat'
        }
        break
      }

      case 'attack': {
        const nearby = agent.getNearbyAgents(this.deps.getAgents())
        if (nearby.length > 0) {
          const targetAgent = decision.target
            ? nearby.find((a) => a.state.name === decision.target)
            : nearby[Math.floor(Math.random() * nearby.length)]
          if (targetAgent) {
            agent.state.path = []
            agent.state.pathIndex = 0
            const result = this.deps.agentInteraction.handleAttack(agent, targetAgent, this.deps.getAgents())
            targetId = targetAgent.state.id
            description = `Attacked ${targetAgent.state.name}${result.died ? ' and killed them' : ' and hurt them'}`
          }
        }
        break
      }

      case 'steal': {
        const nearby = agent.getNearbyAgents(this.deps.getAgents())
        if (nearby.length > 0) {
          const targetAgent = decision.target
            ? this.deps.findAgentByName(decision.target, nearby)
            : nearby[Math.floor(Math.random() * nearby.length)]
          if (!targetAgent) break
          agent.state.path = []
          agent.state.pathIndex = 0
          this.deps.agentInteraction.handleSteal(agent, targetAgent, this.deps.getAgents())
          targetId = targetAgent.state.id
          description = `Tried to steal from ${targetAgent.state.name}`
        }
        break
      }

      case 'destroy': {
        const targetBuilding = decision.target
          ? Array.from(this.deps.world.buildings.values()).find(
              (b) => b.name.toLowerCase() === decision.target!.toLowerCase()
            )
          : null
        // arson: only a named building, and only from its doorstep (handleDestroy walks them there first)
        if (targetBuilding) {
          this.deps.worldInteraction.handleDestroy(agent, targetBuilding.id, this.deps.getAgents())
          description = `Set fire to ${targetBuilding.name}`
        }
        break
      }

      case 'help': {
        agent.state.path = []
        agent.state.pathIndex = 0
        const nearby = agent.getNearbyAgents(this.deps.getAgents())
        const injured = nearby.find((a) => a.state.health < 50)
        if (injured) {
          this.deps.agentInteraction.handleHelp(agent, injured)
          targetId = injured.state.id
          description = `Helped ${injured.state.name} recover health`
        }
        break
      }

      case 'flee': {
        const threatId = decision.target
          ? this.deps.getAgents().find((a) => a.state.name === decision.target)?.state.id
          : null
        if (threatId) {
          this.deps.agentInteraction.handleFlee(agent, threatId, this.deps.getAgents())
          description = `Fleeing from ${decision.target}`
        } else {
          const fleePos = this.deps.findRandomWalkablePosition()
          agent.moveTo(fleePos.x, fleePos.y)
          description = 'Fleeing to safety'
        }
        break
      }

      case 'gather': {
        agent.state.path = []
        agent.state.pathIndex = 0
        const gathered = this.deps.worldInteraction.handleGather(agent)
        description = gathered ? 'Gathered resources' : 'Nothing to gather here'
        break
      }

      case 'idle':
      default:
        agent.state.path = []
        agent.state.pathIndex = 0
        description = decision.reasoning || 'Idling'
        break
    }

    const eventId = this.deps.logAction(agent, actionType, targetId, description, causationIds)

    if (decision.action === 'talk' && targetId && agent.state.cult &&
      agent.state.cult.role === 'leader') {
      const listener = this.deps.getAgents().find((candidate) => candidate.state.id === targetId)
      if (listener?.state.alive) {
        this.systems.cultSystem.advanceCultConversionFromConversation(agent, listener, agent.state.cult, eventId)
      }
    }

    this.systems.socialSystem.state.lastActions.set(agent.state.id, { action: decision.action, timestamp: this.deps.simManager.getSimTime() })

    if (decision.dialogue) {
      const nearby = agent.getNearbyAgents(this.deps.getAgents())
      if (nearby.length > 0) {
        console.log(`[${agent.state.name}]: "${decision.dialogue}"`)
      }
    }
    return eventId
  }
}
