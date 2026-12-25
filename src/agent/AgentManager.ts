import { PastSystem, createPastState } from './systems/PastSystem'
import { GrudgeMurder } from '@/agent/systems/GrudgeMurder'
import { PrivateTalk } from '@/agent/systems/PrivateTalk'
import { SermonSystem, SermonKind } from '@/agent/systems/SermonSystem'
import { MurderInquiry, createMurderState } from '@/agent/systems/MurderInquiry'
import { BeliefSystem } from './systems/BeliefSystem'
import { PacingState, advancePacing, createPacingState } from './systems/Pacing'
import { MS_PER_GAME_HOUR } from './WorldConditions'
import { isInvestigatorAgent, strangerLabel } from '@/agent/systems/Strangers'
import { Agent } from '@/agent/Agent'
import { World } from '@/world/World'
import { SimulationManager } from '@/simulation/SimulationManager'
import {
  ActionType,
  EmotionalState,
  AgentAction,
  DailySchedule,
  DecisionTrigger,
  LLMRequestStatus,
  Rumour,
  WeatherCondition,
  PolicySession,
  StoryMoment,
  SimulationEvent,
  IllustrationShot,
  BuildingType,
  StoryMomentKind,
} from '@/types'
import { AIProvider, LLMPerformanceStats, LLMQueryStats, PropheticTask } from '@/ai/AIProvider'
import { PromptBuilder } from '@/ai/PromptBuilder'
import { EventBus } from '@/interaction/EventBus'
import { AgentInteraction } from '@/interaction/AgentInteraction'
import { WorldInteraction } from '@/interaction/WorldInteraction'
import { ConversationManager } from '@/interaction/ConversationManager'
import { SystemDeps, ShotCandidates } from '@/agent/systems/SystemDeps'
import { StorySystem, createStoryState } from '@/agent/systems/StorySystem'
import { PoliticalSystem, createPoliticalState } from '@/agent/systems/PoliticalSystem'
import { JusticeSystem, createCourtState } from '@/agent/systems/JusticeSystem'
import { RumourSystem, createRumourState } from '@/agent/systems/RumourSystem'
import { RomanceSystem } from '@/agent/systems/RomanceSystem'
import { isClosedBuilding } from '@/utils/AStarPathfinder'
import { InvestigationMetrics, measureInvestigations } from '@/agent/systems/InvestigationMetrics'
import { classify, isCosmicCult, trackHolds, WorldReading } from '@/agent/systems/Endings'
import { getMode } from '@/modes/GameMode'
import type { Gift } from '@/modes/UpgradeTree'
import { ReligionSystem, createReligionState, emptyTelemetry, Telemetry } from '@/agent/systems/ReligionSystem'
import { ObsessionSystem } from './systems/ObsessionSystem'
import { CultSystem, createCultState } from '@/agent/systems/CultSystem'
import { CultRivalry } from '@/agent/systems/CultRivalry'
import { MadnessSystem } from './systems/MadnessSystem'
import { NarrativeSystem, createNarrativeState } from './systems/NarrativeSystem'
import { NewsDesk } from './systems/NewsDesk'
import { OutsiderSystem, createOutsiderState } from '@/agent/systems/OutsiderSystem'
import { SocialSystem, createSocialState } from '@/agent/systems/SocialSystem'
import { ScheduleSystem, createScheduleState } from '@/agent/systems/ScheduleSystem'
import { DecisionEngine, DecisionEngineSystems, createDecisionEngineState } from '@/agent/systems/DecisionEngine'
import { EnvironmentSystem, createEnvironmentState } from '@/agent/systems/EnvironmentSystem'
import { RelicSystem, createRelicState } from '@/agent/systems/RelicSystem'
import { isPotent } from '@/utils/Obsession'
import { llmLog, VILLAGE } from '@/monitor/llmLog'


export class AgentManager {
  private agents: Agent[]
  private world: World
  private simManager: SimulationManager
  private aiProvider: AIProvider | null
  private promptBuilder: PromptBuilder
  private currentDay: number
  private rumours: Map<string, Rumour>
  private outsiderSystem!: OutsiderSystem
  // high-water marks and holds that the ending check needs (see Endings.ts); saved with the game
  private endingTracker: { peakResidents: number; peakCosmic: number; collapseSince: number | null; dissolvedSince: number | null } = { peakResidents: 0, peakCosmic: 0, collapseSince: null, dissolvedSince: null }
  private madnessSystem!: MadnessSystem
  private pastSystem!: PastSystem
  private beliefSystem!: BeliefSystem
  private murderInquiry!: MurderInquiry
  private grudgeMurder!: GrudgeMurder
  private privateTalk!: PrivateTalk
  private sermonSystem!: SermonSystem
  private pacing: PacingState = createPacingState()
  private narrativeSystem!: NarrativeSystem
  private newsDesk!: NewsDesk
  private romanceSystem!: RomanceSystem
  private socialSystem!: SocialSystem
  private scheduleSystem!: ScheduleSystem
  private decisionEngine!: DecisionEngine

  private eventBus: EventBus
  private agentInteraction: AgentInteraction
  private worldInteraction: WorldInteraction
  private conversationManager: ConversationManager
  private storySystem!: StorySystem
  // Set by the simulation when the 3D renderer is in use: takes a picture for a chronicle story.
  private illustrator: ((shot: IllustrationShot) => Promise<string | null>) | null = null
  private politicalSystem!: PoliticalSystem
  private justiceSystem!: JusticeSystem
  private rumourSystem!: RumourSystem
  private religionSystem!: ReligionSystem
  private cultSystem!: CultSystem
  private cultRivalry!: CultRivalry
  private obsessionSystem!: ObsessionSystem
  private environmentSystem!: EnvironmentSystem
  private relicSystem!: RelicSystem

  constructor(
    world: World,
    simManager: SimulationManager,
    aiProvider: AIProvider | null = null,
    sharedEventBus: EventBus | null = null
  ) {
    this.agents = []
    this.world = world
    this.simManager = simManager
    this.aiProvider = aiProvider
    this.promptBuilder = new PromptBuilder()
    this.currentDay = 0
    this.rumours = new Map()

    this.eventBus = sharedEventBus ?? new EventBus()
    this.agentInteraction = new AgentInteraction(this.eventBus)
    this.agentInteraction.setWorld(world)
    this.agentInteraction.nowMinute = () => this.getAbsoluteMinute()
    this.worldInteraction = new WorldInteraction(world, this.eventBus)
    this.worldInteraction.nowMinute = () => this.getAbsoluteMinute()
    this.conversationManager = new ConversationManager(this.eventBus)

    this.setupSystems()
    this.setupEventListeners()
  }

  // Builds the shared SystemDeps object (closures over this AgentManager's
  // own fields/bound methods) and instantiates the three extracted
  // subsystems. Cross-system callbacks (e.g. deps.getCourtCenter calling
  // into justiceSystem) are safe to wire before their target system is
  // assigned below: they're closures resolved at call time, not at
  // construction time.
  private setupSystems(): void {
    const socialState = createSocialState()
    const scheduleState = createScheduleState()
    const decisionEngineState = createDecisionEngineState()
    const deps: SystemDeps = {
      announceArrival: (outsider, caller) => this.newsDesk.outsiderArrived(outsider, caller),
      getPublicKillings: () => this.newsDesk?.publicKillings() ?? [],
      getIllustrator: () => this.illustrator,
      getShotCandidates: () => this.buildShotCandidates(),
      getAgents: () => this.agents,
      world: this.world,
      eventBus: this.eventBus,
      aiProvider: this.aiProvider,
      promptBuilder: this.promptBuilder,
      simManager: this.simManager,
      story: {
        hasPendingNarrations: () => this.storySystem.hasPendingNarrations(),
        queueStoryMoment: (kind, title, facts, agentId, sourceEventId) =>
          this.storySystem.queueStoryMoment(kind, title, facts, agentId, sourceEventId),
        queueFirstCultRecruitMoment: (leader, cultId, cultName, recruit, sourceEventId) =>
          this.storySystem.queueFirstCultRecruitMoment(leader, cultId, cultName, recruit, sourceEventId),
        queueBelieverPoachedMoment: (recruiter, cultId, cultName, convert, formerCultName, sourceEventId) =>
          this.storySystem.queueBelieverPoachedMoment(recruiter, cultId, cultName, convert, formerCultName, sourceEventId),
        queueArticle: (format, kind, title, facts, agentId, sourceEventId) =>
          this.storySystem.queueArticle(format, kind, title, facts, agentId, sourceEventId),
        queueFirstDeityAbilityMoment: (ability, facts, agentId, sourceEventId) =>
          this.storySystem.queueFirstDeityAbilityMoment(ability, facts, agentId, sourceEventId),
      },
      agentInteraction: this.agentInteraction,
      worldInteraction: this.worldInteraction,
      conversationManager: this.conversationManager,

      activeBlocks: scheduleState.activeBlocks,
      decisionQueue: decisionEngineState.decisionQueue,
      dailySchedules: scheduleState.dailySchedules,
      scheduleCursors: scheduleState.scheduleCursors,
      pendingDecisions: decisionEngineState.pendingDecisions,
      pendingActivityLabels: scheduleState.pendingActivityLabels,
      llmRequestStatuses: decisionEngineState.llmRequestStatuses,
      rumours: this.rumours,
      getCurrentDay: () => this.currentDay,
      // Exclusive callers (courts, story narration, votes) wait for every shared request too.
      isLLMRequestInFlight: () => this.decisionEngine.state.llmRequestInFlight || this.decisionEngine.state.sharedLLMRequests > 0,
      canStartSharedLLMRequest: () => this.decisionEngine.canStartSharedRequest(),
      beginSharedLLMRequest: () => { this.decisionEngine.state.sharedLLMRequests++ },
      endSharedLLMRequest: () => { this.decisionEngine.state.sharedLLMRequests = Math.max(0, this.decisionEngine.state.sharedLLMRequests - 1) },
      setLLMRequestInFlight: (value) => {
        this.decisionEngine.state.llmRequestInFlight = value
        this.exclusiveSince = value ? performance.now() : 0
        if (!value) this.decisionEngine.state.progress++
      },

      isCourtActive: () => this.justiceSystem.state.activeCourtRumourId !== null,
      isPolicyVoteActive: () => this.politicalSystem.state.activePolicySessionId !== null,

      getAbsoluteMinute: () => this.getAbsoluteMinute(),
      getMinuteOfDay: () => this.getMinuteOfDay(),
      getTownCorruptionLevel: () => this.getTownCorruptionLevel(),
      raiseMapCorruption: (floor) => this.environmentSystem.raiseWholeMap(floor),
      recordInvestigatorEffect: (key, amount) => { const t = this.religionSystem.state.telemetry; (t.investigator ??= {})[key] = (t.investigator[key] ?? 0) + amount },
      recordSummonRitual: (participants, cultId) => { this.religionSystem.state.summonRitual = { participants, cultId } },
      setCorruptionAnomaly: (id, x, y, radius, intensity, name) => this.environmentSystem.setAnomaly(id, x, y, radius, intensity, name),
      clearCorruptionAnomaly: (id) => this.environmentSystem.clearAnomaly(id),

      runLLMRequestWithRetry: (agentId, label, request, maxAttempts) =>
        this.runLLMRequestWithRetry(agentId, label, request, maxAttempts),
      isAgentRefreshCancellation: (error) => this.isAgentRefreshCancellation(error),

      enqueueDecision: (agentId, trigger) => this.enqueueDecision(agentId, trigger),
      startBlock: (agent, action, causationIds, rumourId, fallback, propheticTask) =>
        this.startBlock(agent, action, causationIds, rumourId, fallback, propheticTask),
      resolveTarget: (targetName) => this.resolveTarget(targetName),
      findBuildingOfType: (agent, type) => this.findBuildingOfType(agent, type),
      findJobBuilding: (agent) => this.findJobBuilding(agent),
      findRandomWalkablePosition: () => this.findRandomWalkablePosition(),
      getAgentState: (id) => this.getAgentState(id),

      findAccusedAgent: (rumour) => this.rumourSystem.findAccusedAgent(rumour),
      getRelatedRumourCluster: (seed) => this.rumourSystem.getRelatedRumourCluster(seed),
      deliverRumour: (rumour, recipient, sourceAgentId, causationIds, forceSeedBelief, directExperience) =>
        this.rumourSystem.deliverRumour(rumour, recipient, sourceAgentId, causationIds, forceSeedBelief, directExperience),
      getInvestigationAuthority: (agent, rumour) => this.rumourSystem.getInvestigationAuthority(agent, rumour),
      judgeRomanceRumour: (rumour, hearer, belief) => this.romanceSystem.judge(rumour, hearer, belief),
      createRumour: (text, origin, sourceAgentId, sourceEventId, credibility, parentRumourId, provenance) =>
        this.rumourSystem.createRumour(text, origin, sourceAgentId, sourceEventId, credibility, parentRumourId, provenance),
      registerAgentCreatedRumour: (rumour, agent, kind, parent) =>
        this.rumourSystem.registerAgentCreatedRumour(rumour, agent, kind, parent),
      applyRumourProvenanceBelief: (rumour, agent, belief, forceAcceptance) =>
        this.rumourSystem.applyRumourProvenanceBelief(rumour, agent, belief, forceAcceptance),
      applyExistentialWitnessReaction: (witness, sourceText, severityHint, insanitySource) =>
        this.rumourSystem.applyExistentialWitnessReaction(witness, sourceText, severityHint, insanitySource),
      resolveExistentialReaction: (recipient, interpretation, severity, sourceText, insanitySource) =>
        this.rumourSystem.resolveExistentialReaction(recipient, interpretation, severity, sourceText, insanitySource),

      voiceHeard: (agent, deityName, words) => this.obsessionSystem.voiceHeard(agent, deityName, words),
      createVoiceRelic: (leader, inscription, deityName, forbidden, object) => { this.relicSystem.createVoiceRelic(leader, inscription, deityName, forbidden, object) },
      renounceCult: (agent) => this.cultSystem.leaveCultAndBecomeEnemy(agent, 1),
      findProvenCult: () => this.cultSystem.findProvenCult(),
      promoteCultSuccessor: (formerLeader, preferredSuccessorId, reason) =>
        this.cultSystem.promoteCultSuccessor(formerLeader, preferredSuccessorId, reason),
      isConversionImmune: (agent) => this.cultSystem.isConversionImmune(agent),
      hasOpposingPoliticalCamps: (leader, candidate) => this.cultSystem.hasOpposingPoliticalCamps(leader, candidate),
      fulfillCultRequests: (cultId, matches, eventId) => this.cultSystem.fulfillCultRequests(cultId, matches, eventId),
      disbandCult: (cultId, cultName) => this.cultSystem.disbandCult(cultId, cultName),
      tryMakePriestHostile: (priest, cultist, cause, causationId) =>
        this.cultSystem.tryMakePriestHostile(priest, cultist, cause, causationId),
      createCultLeaderAgendas: (leader) => this.cultSystem.createCultLeaderAgendas(leader),
      findEmptySummoningBuilding: (requestedName, ignoredAgentIds, preferredCultId) =>
        this.cultSystem.findEmptySummoningBuilding(requestedName, ignoredAgentIds, preferredCultId),
      fulfillRequestsFromGodAbility: (ability, target, weatherCondition, eventId) =>
        this.cultSystem.fulfillRequestsFromGodAbility(ability, target, weatherCondition, eventId),
      generateCultName: (claimText, revelationText) => this.cultSystem.generateCultName(claimText, revelationText),
      maybeTriggerWillingCultJoin: (target, deityName, causationId) =>
        this.cultSystem.maybeTriggerWillingCultJoin(target, deityName, causationId),
      applyTimedBlessing: (recipient, sourceAgentId, sourceCultId) =>
        this.cultSystem.applyTimedBlessing(recipient, sourceAgentId, sourceCultId),

      getCultCourtDirection: (voter, court) => this.cultSystem.getCultCourtDirection(voter, court),
      applyCultCourtInfluence: (voter, accused, court, vote) =>
        this.cultSystem.applyCultCourtInfluence(voter, accused, court, vote),

      chooseDeityName: (agent) => this.religionSystem.chooseDeityName(agent),
      maybeTriggerReligiousFervour: (agent, rumour, belief) => this.religionSystem.maybeTriggerReligiousFervour(agent, rumour, belief),
      maybeAppointProphet: (agent, rumour, deityName) => this.religionSystem.maybeAppointProphet(agent, rumour, deityName),
      queuePropheticInterpretation: (agent, rumour, deityName, eventId) =>
        this.religionSystem.queuePropheticInterpretation(agent, rumour, deityName, eventId),
      applyResurrectionInsanity: (target, sourceName, includeExecuteVoterInsanity) =>
        this.religionSystem.applyResurrectionInsanity(target, sourceName, includeExecuteVoterInsanity),
      getProphetAgentId: () => this.religionSystem.state.prophetAgentId,
      getDemonSummonCredits: () => this.religionSystem.state.demonSummonCredits,
      grantDemonSummonCredit: (site) => {
        // There is one Entity at a time and it cannot be destroyed, so the summon
        // charge never stacks past one and none is granted while it is in the world.
        // (If it withdraws, a fresh rite can call it again.)
        if (
          this.religionSystem.state.demonSummonCredits < 1 &&
          !this.agents.some((agent) => agent.state.demon)
        ) {
          this.religionSystem.state.demonSummonCredits = 1
          this.religionSystem.state.demonSummonSites = [site]
        }
        return this.religionSystem.state.demonSummonCredits
      },
      maybeCreateForbiddenRelic: (agent, rumour, causationId) =>
        this.relicSystem.maybeCreateRelicFromInvestigation(agent, rumour, causationId),
      createSchemeRelic: (leader, scheme, building, severity, containsForbiddenKnowledge) =>
        this.relicSystem.createSchemeRelic(leader, scheme, building, severity, containsForbiddenKnowledge),

      banishAgent: (agent, reason, policySessionId) => this.banishAgent(agent, reason, policySessionId),

      getCourtCenter: () => this.justiceSystem.getCourtCenter(),
      isWeakCourtStatement: (statement) => this.justiceSystem.isWeakCourtStatement(statement),
      resumeSchedulesAfterCourt: (participantIds) => this.justiceSystem.resumeSchedulesAfterCourt(participantIds),
      updateAgentJusticeResponse: (rumour, agent, belief) => this.justiceSystem.updateAgentJusticeResponse(rumour, agent, belief),

      findAgentByName: (targetName, candidates) => this.findAgentByName(targetName, candidates),
      formatAbsoluteMinute: (minute) => this.formatAbsoluteMinute(minute),
      findTownEntrance: () => this.findTownEntrance(),

      lastActions: socialState.lastActions,
      hasRumourPropagationOpportunity: (a, b) => this.rumourSystem.hasRumourPropagationOpportunity(a, b),
      buildRumourConversationContext: (agent, otherAgentId) =>
        this.rumourSystem.buildRumourConversationContext(agent, otherAgentId),
      maybeAddRumourToConversation: (agent, partner, decision) =>
        this.rumourSystem.maybeAddRumourToConversation(agent, partner, decision),
      getActiveCourtRumourId: () => this.justiceSystem.state.activeCourtRumourId,
      getRemainingSchedule: (agentId) => this.getRemainingSchedule(agentId),

      executeLLMDecision: (agent, decision, causationIds) => this.executeLLMDecision(agent, decision, causationIds),
      ensureBelieverPrayerBlock: (agent, blocks, minuteOfDay) =>
        this.religionSystem.ensureBelieverPrayerBlock(agent, blocks, minuteOfDay),
      findCultShrine: (cultId) => this.cultSystem.findCultShrine(cultId),
      isVisibleCultActivity: (action) => this.cultSystem.isVisibleCultActivity(action),
      hasNearbyPriest: (agent) => this.cultSystem.hasNearbyPriest(agent),
      formCult: (prophet, task, causationId) => this.cultSystem.formCult(prophet, task, causationId),
      gatherCultForSummoning: (leader, action) => this.cultSystem.gatherCultForSummoning(leader, action),
      getSummoningParticipantSlot: (site, index) => this.cultSystem.getSummoningParticipantSlot(site, index),
      advanceSummoningProcess: (leader, active, now) => this.cultSystem.advanceSummoningProcess(leader, active, now),
      getSummoningBuildingCenter: (building) => this.cultSystem.getSummoningBuildingCenter(building),
      completeCultAbility: (agent, action, causationId) => this.cultSystem.completeCultAbility(agent, action, causationId),
      completeCultShrineConstruction: (leader, causationId) =>
        this.cultSystem.completeCultShrineConstruction(leader, causationId),
      attemptCultRecruitment: (prophet, target, task, causationId) =>
        this.cultSystem.attemptCultRecruitment(prophet, target, task, causationId),
      coordinateScheduledSummons: () => this.cultSystem.coordinateScheduledSummons(),
      isAgentUndecidedAboutRumour: (agentId, rumourId) => this.rumourSystem.isAgentUndecidedAboutRumour(agentId, rumourId),
      isRumourUnresolved: (rumourId) => this.rumourSystem.isRumourUnresolved(rumourId),
      prepareInvestigationDecision: (agent, decision, rumour, authority) =>
        this.rumourSystem.prepareInvestigationDecision(agent, decision, rumour, authority),
      completeAffiliationInterrogation: (interrogator, action, causationId) =>
        this.rumourSystem.completeAffiliationInterrogation(interrogator, action, causationId),
      completeRumourInvestigation: (rumourId, agent, causationId) =>
        this.rumourSystem.completeRumourInvestigation(rumourId, agent, causationId),
      canAttemptCultBribery: (briber, target) => this.politicalSystem.canAttemptCultBribery(briber, target),
      attemptCultBribery: (briber, target, reasoning, causationId) =>
        this.politicalSystem.attemptCultBribery(briber, target, reasoning, causationId),
      attemptFavorBribery: (briber, target, reasoning, causationId) =>
        this.politicalSystem.attemptFavorBribery(briber, target, reasoning, causationId),
      resetCrossSystemStateForRefresh: () => {
        this.socialSystem.state.lastActions.clear()
        this.socialSystem.state.activeEncounterPairs.clear()
        this.cultSystem.state.cultMobTargets.clear()
        this.religionSystem.state.religiousFervourTargets.clear()
        this.justiceSystem.state.activeCourtRumourId = null
        if (this.politicalSystem.state.activePolicySessionId) {
          const activeSession = this.politicalSystem.state.policySessions.get(this.politicalSystem.state.activePolicySessionId)
          if (activeSession && activeSession.status !== 'resolved') this.politicalSystem.state.policySessions.delete(activeSession.id)
          this.politicalSystem.state.activePolicySessionId = null
        }
      },
      canPriestCallExaminer: (priest) => this.outsiderSystem.canPriestCallExaminer(priest),
      isExaminerOutsiderSpawned: () => this.outsiderSystem.state.examinerOutsiderSpawned,
      findNearestAvailableSocialTarget: (agent) => this.socialSystem.findNearestAvailableSocialTarget(agent),
      bumpQueryEpoch: () => ++this.decisionEngine.state.queryEpoch,
      setCurrentDay: (day) => { this.currentDay = day },
      logAction: (agent, actionType, targetId, description, causationIds) =>
        this.logAction(agent, actionType, targetId, description, causationIds),
      isLLMSaturated: () => {
        const load = this.getLLMLoad()
        return !!load && load.waiting >= Math.max(3, load.capacity)
      },
      suppressEncounters: (ids, minutes) => this.socialSystem.suppressEncounters(ids, minutes),
      afflictMadness: (agent, demon, how, causationIds) => { this.madnessSystem.afflict(agent, demon, how, causationIds) },
      glimpse: (agent, loss, cause, how) => { this.madnessSystem.glimpse(agent, loss, cause, how) },
      madnessAttackTarget: (agent) => this.madnessSystem.overrideAction(agent)?.target ?? null,
    }
    this.madnessSystem = new MadnessSystem(deps)
    this.pastSystem = new PastSystem(deps, createPastState())
    // (NarrativeSystem is created after the political and rumour systems exist; see below.)

    this.storySystem = new StorySystem(deps, createStoryState())
    this.justiceSystem = new JusticeSystem(deps, createCourtState())
    this.politicalSystem = new PoliticalSystem(deps, createPoliticalState())
    this.storySystem.rivalryPending = () => this.cultRivalry.pending(this.getAbsoluteMinute())
    this.storySystem.aldermanVotePending = () => this.politicalSystem.aldermanVotePending()
    this.rumourSystem = new RumourSystem(deps, createRumourState())
    this.romanceSystem = new RomanceSystem(deps)
    this.religionSystem = new ReligionSystem(deps, createReligionState())
    this.narrativeSystem = new NarrativeSystem(deps, createNarrativeState(), this.politicalSystem, this.rumourSystem)
    this.newsDesk = new NewsDesk(deps, (kind) => this.narrativeSystem.publicFacts(kind))
    this.politicalSystem.connectNarrative(
      (session, passed) => this.narrativeSystem.resolveVote(session, passed),
      (camp) => this.narrativeSystem.getVoteBias(camp)
    )
    this.obsessionSystem = new ObsessionSystem(deps)
    this.cultSystem = new CultSystem(deps, createCultState())
    this.cultRivalry = new CultRivalry(deps, this.cultSystem)
    this.cultSystem.treeNodes = () => this.religionSystem.state.unlockedNodes
    this.environmentSystem = new EnvironmentSystem(deps, createEnvironmentState())
    this.relicSystem = new RelicSystem(deps, createRelicState())
    this.outsiderSystem = new OutsiderSystem(deps, createOutsiderState())
    this.murderInquiry = new MurderInquiry(deps)
    this.grudgeMurder = new GrudgeMurder(deps)
    this.privateTalk = new PrivateTalk(deps, this.cultSystem)
    this.sermonSystem = new SermonSystem(deps, this.cultSystem, this.privateTalk)
    this.newsDesk.isFound = (id) => this.murderInquiry.isFound(id)
    this.justiceSystem.underInquiry = (claim) => this.murderInquiry.covers(claim)
    this.beliefSystem = new BeliefSystem(
      deps,
      (agent, action) => { if (!this.justiceSystem.state.activeCourtRumourId) this.scheduleSystem.startBlock(agent, action) },
      (founder, name, deity, cause) => this.cultSystem.foundFromBelief(founder, name, deity, cause),
      (joiner, founder, deity) => this.cultSystem.joinFromBelief(joiner, founder, deity),
    )
    this.socialSystem = new SocialSystem(deps, socialState)
    this.scheduleSystem = new ScheduleSystem(deps, scheduleState)
    const decisionEngineSystems: DecisionEngineSystems = {
      rumourSystem: this.rumourSystem,
      cultSystem: this.cultSystem,
      religionSystem: this.religionSystem,
      justiceSystem: this.justiceSystem,
      politicalSystem: this.politicalSystem,
      storySystem: this.storySystem,
      scheduleSystem: this.scheduleSystem,
      socialSystem: this.socialSystem,
      outsiderSystem: this.outsiderSystem,
    }
    this.decisionEngine = new DecisionEngine(deps, decisionEngineSystems, decisionEngineState)
  }

  private setupEventListeners(): void {
    this.eventBus.on('*', (event) => {
      if ([ActionType.ATTACK, ActionType.STEAL, ActionType.DESTROY].includes(event.actionType)) {
        console.log(`[EVENT] ${event.description}`)
      }
      this.decisionEngine.handleDecisionEvent(event)
      this.beliefSystem?.onEvent(event)
      this.murderInquiry?.onEvent(event)
      this.newsDesk?.onEvent(event)
      this.religionSystem.registerGodInvocation(event)
      this.religionSystem.registerInfluence(event)
      const given = event.worldStateDelta as { cultSacrifice?: boolean; cultId?: string }
      if (given.cultSacrifice && event.outcome === 'death' && given.cultId) this.cultSystem.quickenSummoning(given.cultId)
      this.cultSystem.fulfillPunishmentRequestsFromEvent(event)
      this.cultSystem.handleCultLeaderKilled(event)
      this.handleOutsiderKilled(event)
    })
  }

  // An Investigator or Examiner is an outsider called in specifically to protect
  // or judge the village; their death is a distinct narrative beat from an
  // ordinary villager's, so it's detected here off the same 'attack' death
  // event handleCultLeaderKilled already watches, rather than threading a
  // story-moment call through every kill path (combat, sacrifice) that could
  // end an outsider's life.
  private handleOutsiderKilled(event: SimulationEvent): void {
    if (event.type !== 'attack' || event.outcome !== 'death' || !event.targetId) return
    const victim = this.agents.find((agent) => agent.state.id === event.targetId)
    const kind = victim?.state.outsider?.kind
    if (!victim || (kind !== 'investigator' && kind !== 'examiner')) return
    this.storySystem.queueStoryMoment(
      kind === 'investigator' ? 'investigator_killed' : 'examiner_killed',
      victim.state.name,
      event.description,
      victim.state.id,
      event.id
    )
  }



  public resetSchedulesLocationsAndQueries(): { success: boolean; message: string; relocated: number } {
    return this.scheduleSystem.resetSchedulesLocationsAndQueries()
  }




  // A villager returning from the dead is a shock to whoever watched them die.
  // Ordinary witnesses of the earlier death have a chance to break; when the
  // deceased was executed by a resolution court and a deity is the one
  // reversing that verdict, everyone who voted to execute them additionally
  // risks going insane over having condemned someone now walking again.




  public initialize(count: number): void {
    this.agents = Agent.createAgentPool(count, this.world, this.simManager)
    console.log(`Created ${this.agents.length} agents`)
    for (const agent of this.agents) {
      this.decisionEngine.state.llmRequestStatuses.set(agent.state.id, 'pending')
      console.log(
        `  - ${agent.state.name} (${agent.state.currentJob}, ${agent.state.politicalCamp?.name}, wealth ${agent.state.wealth}) at (${Math.round(agent.state.position.x)}, ${Math.round(agent.state.position.y)})`
      )
    }
    this.romanceSystem.seed(this.getAbsoluteMinute())
    this.religionSystem.seedInitialChristianCult()

    if (this.aiProvider?.isAvailable()) {
      console.log('[AgentManager] LLM decisions enabled')
    } else {
      console.warn('[AgentManager] Waiting for the LLM before requesting daily schedules')
    }
  }

  // A freshly generated village that includes a Priest starts with that
  // Priest already leading a small, established Christian congregation
  // rather than beginning entirely irreligious. This only seeds a new
  // village; restored saves keep whatever cult state they already had.

  public createSnapshot(): Record<string, unknown> {
    return {
      agents: this.agents.map((agent) => ({
        state: agent.state,
        conversations: Array.from(agent.conversations.values()),
      })),
      lastActions: Array.from(this.socialSystem.state.lastActions.entries()),
      dailySchedules: Array.from(this.scheduleSystem.state.dailySchedules.entries()),
      scheduleCursors: Array.from(this.scheduleSystem.state.scheduleCursors.entries()),
      activeBlocks: Array.from(this.scheduleSystem.state.activeBlocks.entries()),
      decisionQueue: Array.from(this.decisionEngine.state.decisionQueue.entries()),
      currentDay: this.currentDay,
      processedEventIds: Array.from(this.decisionEngine.state.processedEventIds),
      llmRequestStatuses: Array.from(this.decisionEngine.state.llmRequestStatuses.entries()),
      activeEncounterPairs: Array.from(this.socialSystem.state.activeEncounterPairs),
      lastEncounterMinute: Array.from(this.socialSystem.state.lastEncounterMinute.entries()),
      rumours: Array.from(this.rumours.entries()),
      rumourTimes: 'minutes',
      rumourCounter: this.rumourSystem.state.rumourCounter,
      naturalRumourKeys: Array.from(this.rumourSystem.state.naturalRumourKeys),
      rumourMutationKeys: Array.from(this.rumourSystem.state.rumourMutationKeys),
      lastRumourInventionMinute: Array.from(this.rumourSystem.state.lastRumourInventionMinute.entries()),
      llmQueryStats: this.decisionEngine.state.llmQueryStats,
      activeCourtRumourId: this.justiceSystem.state.activeCourtRumourId,
      courtCounter: this.justiceSystem.state.courtCounter,
      policySessions: Array.from(this.politicalSystem.state.policySessions.entries()),
      activePolicySessionId: this.politicalSystem.state.activePolicySessionId,
      policyCounter: this.politicalSystem.state.policyCounter,
      lastPolicyVoteDay: this.politicalSystem.state.lastPolicyVoteDay,
      cultRivalry: this.cultRivalry.save(),
      recentPolicyProposalIds: this.politicalSystem.state.recentPolicyProposalIds,
      religiousFervourCompletedKeys: Array.from(this.religionSystem.state.religiousFervourCompletedKeys),
      religiousFervourIdeas: Array.from(this.religionSystem.state.religiousFervourIdeas.entries()),
      religiousFervourTargets: Array.from(this.religionSystem.state.religiousFervourTargets.entries()),
      divineEvangelismKeys: Array.from(this.rumourSystem.state.divineEvangelismKeys),
      prophetAgentId: this.religionSystem.state.prophetAgentId,
      prophetVacantAfterDeath: this.religionSystem.state.prophetVacantAfterDeath,
      idleSinceMinute: Array.from(this.scheduleSystem.state.idleSinceMinute.entries()),
      interpretedProphecyRumourIds: Array.from(this.religionSystem.state.interpretedProphecyRumourIds),
      lastDailyPropheticClaimDay: this.religionSystem.state.lastDailyPropheticClaimDay,
      godInterventionCredits: this.religionSystem.state.godInterventionCredits,
      influence: this.religionSystem.state.influence,
      unlockedNodes: this.religionSystem.state.unlockedNodes,
      lastTideDay: this.religionSystem.state.lastTideDay,
      lastGodInvocation: this.religionSystem.state.lastGodInvocation,
      lastInvokedDeityName: this.religionSystem.state.lastInvokedDeityName,
      lastCultMobCheckMinute: Array.from(this.cultSystem.state.lastCultMobCheckMinute.entries()),
      cultMobCooldownUntil: Array.from(this.cultSystem.state.cultMobCooldownUntil.entries()),
      cultMobTargets: Array.from(this.cultSystem.state.cultMobTargets.entries()),
      cultShrineCommandIssued: Array.from(this.cultSystem.state.cultShrineCommandIssued),
      investigatorOutsiderSpawned: this.outsiderSystem.state.investigatorOutsiderSpawned,
      examinerOutsiderSpawned: this.outsiderSystem.state.examinerOutsiderSpawned,
      outsiderExtra: { arrivals: this.outsiderSystem.state.arrivals, handledDead: this.outsiderSystem.state.handledDead, dueSuccessor: this.outsiderSystem.state.dueSuccessor, deathsSeen: this.outsiderSystem.state.deathsSeen },
      demonSummonCredits: this.religionSystem.state.demonSummonCredits,
      demonSummonSites: this.religionSystem.state.demonSummonSites,
      summonRitual: this.religionSystem.state.summonRitual,
      endingTracker: this.endingTracker,
      telemetry: this.religionSystem.state.telemetry,
      environmentCorruption: Array.from(this.environmentSystem.state.corruption.entries()),
      environmentAnnouncedTileKeys: Array.from(this.environmentSystem.state.announcedTileKeys),
      environmentLandCorruptedEverNarrated: this.environmentSystem.state.landCorruptedEverNarrated,
      environmentSustainedHighMinutes: Array.from(this.environmentSystem.state.sustainedHighMinutes.entries()),
      environmentBlightedTileKeys: Array.from(this.environmentSystem.state.blightedTileKeys),
      environmentEldritchBlightEverNarrated: this.environmentSystem.state.eldritchBlightEverNarrated,
      relicCounter: this.relicSystem.state.relicCounter,
      lastCultSchemeProposalDay: this.cultSystem.state.lastCultSchemeProposalDay,
      // the story so far: chronicle, village paper, world events and plots, and what the paper has reported
      story: this.storySystem.exportState(),
      narrative: this.narrativeSystem.exportState(),
      pacing: this.pacing,
      murders: this.murderInquiry.state,
      past: this.pastSystem.state,
      newsDesk: this.newsDesk.exportState(),
    }
  }

  // How many villagers are alive, and how many are not, for save labels and the "ended" check.
  // What balancing needs from a run: where Influence came from and how each summoning went.
  public getTelemetry(): Telemetry & { investigation: InvestigationMetrics } {
    const t = this.religionSystem.state.telemetry
    return { ...t, investigation: measureInvestigations(this.agents.map((a) => a.state), t.investigator ?? {}) }
  }

  public getPopulation(): { living: number; dead: number } {
    const people = this.agents.filter((a) => !a.state.demon)
    const living = people.filter((a) => a.state.alive).length
    return { living, dead: people.length - living }
  }

  // The village's terminal outcome, once reached (null while it lives on). Milestones (the Entity manifesting, a
  // cult falling) are not here: they leave the village going. See Endings.ts for the classes:
  //   extinction            village_empty / entity_killed_all / entity_remains: no resident is left alive
  //   religious_domination  village_remains / cult_leader_sole_survivor: every resident belongs to a cosmic cult
  //   societal_collapse     a remnant with no order left (never while the Entity is in the world)
  //   cult_dissolution, investigator_victory   the cosmic cults are gone (Cosmic Entity mode only)
  // Close to the end of the world: the Entity walks, most of the village is gone, or the faith has nearly all of
  // those who are left.
  public isNearingEnd(): boolean {
    if (this.agents.some((a) => a.state.alive && a.state.demon)) return true
    const living = this.agents.filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
    const peak = this.endingTracker.peakResidents
    if (peak > 0 && living.length / peak <= 0.4) return true
    return living.length > 0 && living.filter((a) => isCosmicCult(a.state.cult)).length / living.length >= 0.7
  }

  public getEnding(): { kind: string; title: string; outcome: string } | null {
    const s = this.storySystem.state
    if (this.isDeserted()) {
      // the Entity cannot die, so if it is still here it is the last thing in the village
      const entity = this.agents.find((a) => a.state.alive && a.state.demon)
      if (entity) {
        const lastDeath = [...this.simManager.getEvents()].reverse().find((e) => {
          if (e.type !== 'death') return false
          const victim = this.agents.find((a) => a.state.id === e.agentId)
          return Boolean(victim) && !victim!.state.demon && !victim!.state.outsider
        })
        const byEntity = Boolean(lastDeath && this.agents.find((a) => a.state.id === lastDeath.targetId)?.state.demon)
        return byEntity
          ? { kind: 'entity_killed_all', title: `${entity.state.name} Has Taken Them All`, outcome: 'extinction' }
          : { kind: 'entity_remains', title: `Only ${entity.state.name} Remains`, outcome: 'extinction' }
      }
      return { kind: 'village_empty', title: 'The Village Is Empty', outcome: 'extinction' }
    }
    if (s.cultLeaderSoleSurvivorNarrated) return { kind: 'cult_leader_sole_survivor', title: 'Alone With The Faith', outcome: 'religious_domination' }
    if (s.onlyCultistsSurviveNarrated) return { kind: 'village_remains', title: 'The Village That Remains', outcome: 'religious_domination' }
    const reading = this.readWorld()
    const held = trackHolds(reading)
    this.endingTracker.collapseSince = held.collapseSince
    this.endingTracker.dissolvedSince = held.dissolvedSince
    const outcome = classify({ ...reading, ...held })
    return outcome ? { kind: outcome.kind, title: outcome.title, outcome: outcome.class } : null
  }

  // A plain reading of the village for Endings.ts, and the high-water marks that reading needs.
  private readWorld(): WorldReading {
    const residents = this.agents.filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
    const cosmic = residents.filter((a) => isCosmicCult(a.state.cult)).length
    const t = this.endingTracker
    t.peakResidents = Math.max(t.peakResidents, residents.length)
    t.peakCosmic = Math.max(t.peakCosmic, cosmic)
    const events = this.simManager.getEvents()
    const burned = events.some((e) => e.type === 'investigator_suspicion' && e.outcome === 'burned_site')
    const confirmed = this.agents.some((a) => a.state.outsider?.kind === 'investigator' && (a.state.investigatorPatrol?.confirmedCultists?.length ?? 0) > 0)
    return {
      mode: getMode(),
      now: this.scheduleSystem.getAbsoluteMinute(),
      residents: residents.length,
      peakResidents: t.peakResidents,
      cosmicCultists: cosmic,
      peakCosmicCultists: t.peakCosmic,
      closedBuildings: Array.from(this.world.buildings.values()).filter((b) => isClosedBuilding(b)).length,
      entityPresent: this.agents.some((a) => a.state.alive && a.state.demon),
      summonPending: this.religionSystem.state.demonSummonCredits > 0,
      investigatorCredit: burned || confirmed,
      collapseSince: t.collapseSince,
      dissolvedSince: t.dissolvedSince,
    }
  }

  // No one is left in the village: every resident is dead or driven out. Visitors from outside (who are sent
  // for when people die) and the summoned Entity (which cannot die) do not keep an empty village going.
  public isDeserted(): boolean {
    return this.agents.length > 0 && !this.agents.some((a) => a.state.alive && !a.state.demon && !a.state.outsider)
  }

  // The village has ended: set it down as an event (it shows on the Timeline) and, when the Entity is all that
  // is left, as a Chronicle story.
  public recordEnding(ending: { kind: string; title: string; outcome?: string }): void {
    const entity = this.agents.find((a) => a.state.alive && a.state.demon)
    const left = this.agents.filter((a) => a.state.alive && !a.state.demon && !a.state.outsider).length
    const descriptions: Record<string, string> = {
      entity_killed_all: `${entity?.state.name ?? 'The Entity'} killed the last of the villagers. No one is left in the village but the Entity itself.`,
      entity_remains: `The last villager is dead. Only ${entity?.state.name ?? 'the Entity'}, which cannot die, remains.`,
      village_remains: 'Every villager still alive belongs to a cult. No one is left to doubt them.',
      cult_leader_sole_survivor: 'A cult leader is the last soul alive in the village.',
      societal_collapse: `The village has stopped being a village: ${left} ${left === 1 ? 'soul is' : 'souls are'} left, with no order, no shelter and no one in charge.`,
      cult_dissolution: 'The cosmic cults are gone. No one is left to worship, and nothing is left to answer.',
      investigator_victory: 'The cosmic cults are gone, and it was the investigators who ended them.',
    }
    const description = descriptions[ending.kind] ?? `${ending.title}: no one is left in the village.`
    const event = this.eventBus.emit({
      type: 'village_ended',
      agentId: entity?.state.id ?? 'village',
      actionType: ActionType.ATTACK,
      outcome: ending.kind,
      description,
      causationIds: [],
      worldStateDelta: { endingKind: ending.kind, outcome: ending.outcome, title: ending.title, demonId: entity?.state.id },
      observers: [],
    })
    // The paper has already told how the faith took the village (only_cultists_survive); the others are told here.
    const storyKind = ({ entity_killed_all: 'entity_killed_all', entity_remains: 'entity_remains', societal_collapse: 'village_collapse', cult_dissolution: 'cult_dissolved', investigator_victory: 'investigator_victory' } as Record<string, StoryMomentKind>)[ending.kind]
    if (storyKind) {
      this.storySystem.queueStoryMoment(storyKind, ending.title, description, entity?.state.id ?? this.agents.find((a) => a.state.alive && !a.state.outsider)?.state.id ?? '', event.id)
    }
    // now, and only now, what was behind it all
    this.storySystem.revealAll(this.pastSystem.reveal())
  }

  public hasPendingDeaths(): boolean { return Boolean(this.newsDesk?.hasPendingDeaths()) }

  public hasPendingStory(): boolean {
    return this.storySystem.hasPendingEntries()
  }

  public restoreSnapshot(snapshot: any): void {
    this.agents = (snapshot.agents ?? []).map((saved: any) =>
      Agent.restore(saved.state, saved.conversations ?? [], this.world, this.simManager)
    )
    for (const agent of this.agents) this.simManager.addAgent(agent.state)
    // an Entity from an older save was treated as a villager: nobody is tied to it by friendship or grudge
    const entityIds = new Set(this.agents.filter((a) => a.state.demon).map((a) => a.state.id))
    if (entityIds.size > 0) for (const a of this.agents) a.state.relationships = a.state.relationships.filter((r) => !entityIds.has(r.agentId))
    // The systems were handed these maps when they were built (see the deps in the constructor), so a restore has to
    // refill them: replacing one would leave the systems reading and writing the old, empty map.
    const refill = <K, V>(map: Map<K, V>, entries: [K, V][] | undefined): void => {
      map.clear()
      for (const [key, value] of entries ?? []) map.set(key, value)
    }
    refill(this.socialSystem.state.lastActions, snapshot.lastActions)
    refill(this.scheduleSystem.state.dailySchedules, snapshot.dailySchedules)
    refill(this.scheduleSystem.state.scheduleCursors, snapshot.scheduleCursors)
    refill(this.scheduleSystem.state.activeBlocks, snapshot.activeBlocks)
    // older saves gave the Entity a villager's "usual duties"; keep only a command it is carrying out
    for (const a of this.agents) {
      const block = this.scheduleSystem.state.activeBlocks.get(a.state.id)
      if (a.state.demon && block?.fallback) this.scheduleSystem.state.activeBlocks.delete(a.state.id)
    }
    refill(this.decisionEngine.state.decisionQueue, snapshot.decisionQueue)
    this.socialSystem.state.pregeneratedConversations = new Map()
    this.currentDay = snapshot.currentDay ?? this.simManager.getDayNight().day
    this.decisionEngine.state.processedEventIds = new Set(snapshot.processedEventIds ?? [])
    refill(this.decisionEngine.state.llmRequestStatuses, snapshot.llmRequestStatuses)
    this.socialSystem.state.activeEncounterPairs = new Set(snapshot.activeEncounterPairs ?? [])
    this.socialSystem.state.lastEncounterMinute = new Map(snapshot.lastEncounterMinute ?? [])
    refill(this.rumours, snapshot.rumours)
    // Older saves stamped a rumour's creation in simulation milliseconds (6000 to the game minute), which
    // kept it from ever expiring.
    if (snapshot.rumourTimes !== 'minutes') {
      const now = this.getAbsoluteMinute()
      for (const rumour of this.rumours.values()) {
        rumour.createdAt = Math.max(0, Math.round(now - (this.simManager.getSimTime() - rumour.createdAt) / 6000))
      }
    }
    this.rumourSystem.state.rumourCounter = snapshot.rumourCounter ?? 0
    this.rumourSystem.state.naturalRumourKeys = new Set(snapshot.naturalRumourKeys ?? [])
    this.rumourSystem.state.rumourMutationKeys = new Set(snapshot.rumourMutationKeys ?? [])
    this.rumourSystem.state.lastRumourInventionMinute = new Map(snapshot.lastRumourInventionMinute ?? [])
    this.decisionEngine.state.llmQueryStats = snapshot.llmQueryStats ?? { made: 0, successful: 0 }
    this.justiceSystem.state.activeCourtRumourId = snapshot.activeCourtRumourId ?? null
    this.justiceSystem.state.courtCounter = snapshot.courtCounter ?? 0
    this.politicalSystem.state.policySessions = new Map(snapshot.policySessions ?? [])
    this.politicalSystem.state.activePolicySessionId = snapshot.activePolicySessionId ?? null
    this.politicalSystem.state.policyCounter = snapshot.policyCounter ?? 0
    this.politicalSystem.state.lastPolicyVoteDay = snapshot.lastPolicyVoteDay ?? 0
    this.cultRivalry.load(snapshot.cultRivalry)
    this.politicalSystem.state.recentPolicyProposalIds = snapshot.recentPolicyProposalIds ?? []
    Agent.assignPoliticalCamps(this.agents, this.getAbsoluteMinute())
    this.religionSystem.state.religiousFervourCompletedKeys = new Set(snapshot.religiousFervourCompletedKeys ?? [])
    this.religionSystem.state.religiousFervourIdeas = new Map(snapshot.religiousFervourIdeas ?? [])
    this.religionSystem.state.religiousFervourTargets = new Map(snapshot.religiousFervourTargets ?? [])
    this.rumourSystem.state.divineEvangelismKeys = new Set(snapshot.divineEvangelismKeys ?? [])
    this.religionSystem.state.prophetAgentId = snapshot.prophetAgentId ??
      this.agents.find((agent) => agent.state.currentJob === 'Prophet' || agent.state.secretProphet)?.state.id ?? null
    this.religionSystem.state.prophetVacantAfterDeath = snapshot.prophetVacantAfterDeath ?? false
    this.scheduleSystem.state.idleSinceMinute = new Map(snapshot.idleSinceMinute ?? [])
    this.religionSystem.state.interpretedProphecyRumourIds = new Set(snapshot.interpretedProphecyRumourIds ?? [])
    this.religionSystem.state.lastDailyPropheticClaimDay = snapshot.lastDailyPropheticClaimDay ?? 0
    this.religionSystem.state.godInterventionCredits = snapshot.godInterventionCredits ?? 0
    this.religionSystem.state.influence = snapshot.influence ?? 0
    this.religionSystem.state.unlockedNodes = Array.isArray(snapshot.unlockedNodes) ? [...snapshot.unlockedNodes] : []
    this.religionSystem.state.lastTideDay = snapshot.lastTideDay ?? 0
    this.religionSystem.state.lastGodInvocation = snapshot.lastGodInvocation
    this.religionSystem.state.lastInvokedDeityName = snapshot.lastInvokedDeityName
    this.cultSystem.state.lastCultMobCheckMinute = new Map(snapshot.lastCultMobCheckMinute ?? [])
    this.cultSystem.state.cultMobCooldownUntil = new Map(snapshot.cultMobCooldownUntil ?? [])
    this.cultSystem.state.cultMobTargets = new Map(snapshot.cultMobTargets ?? [])
    this.cultSystem.state.cultShrineCommandIssued = new Set(snapshot.cultShrineCommandIssued ?? [])
    this.outsiderSystem.state.investigatorOutsiderSpawned = snapshot.investigatorOutsiderSpawned ??
      this.agents.some((agent) => agent.state.outsider?.kind === 'investigator')
    this.outsiderSystem.state.examinerOutsiderSpawned = snapshot.examinerOutsiderSpawned ??
      this.agents.some((agent) => agent.state.outsider?.kind === 'examiner')
    this.outsiderSystem.state.arrivals = snapshot.outsiderExtra?.arrivals ?? this.agents.filter((a) => a.state.outsider?.kind === 'investigator').length
    this.outsiderSystem.state.handledDead = snapshot.outsiderExtra?.handledDead ?? []
    this.outsiderSystem.state.deathsSeen = snapshot.outsiderExtra?.deathsSeen
    this.outsiderSystem.state.dueSuccessor = snapshot.outsiderExtra?.dueSuccessor ? { ...snapshot.outsiderExtra.dueSuccessor, generating: false } : undefined
    this.religionSystem.state.demonSummonCredits = snapshot.demonSummonCredits ?? 0
    this.religionSystem.state.demonSummonSites = snapshot.demonSummonSites ?? []
    this.religionSystem.state.summonRitual = snapshot.summonRitual
    this.endingTracker = snapshot.endingTracker ?? { peakResidents: 0, peakCosmic: 0, collapseSince: null, dissolvedSince: null }
    this.religionSystem.state.telemetry = snapshot.telemetry ?? emptyTelemetry()
    this.environmentSystem.state.corruption = new Map(snapshot.environmentCorruption ?? [])
    this.environmentSystem.state.announcedTileKeys = new Set(snapshot.environmentAnnouncedTileKeys ?? [])
    this.environmentSystem.state.landCorruptedEverNarrated = snapshot.environmentLandCorruptedEverNarrated ?? false
    this.environmentSystem.state.sustainedHighMinutes = new Map(snapshot.environmentSustainedHighMinutes ?? [])
    this.environmentSystem.state.blightedTileKeys = new Set(snapshot.environmentBlightedTileKeys ?? [])
    this.environmentSystem.state.eldritchBlightEverNarrated = snapshot.environmentEldritchBlightEverNarrated ?? false
    this.relicSystem.state.relicCounter = snapshot.relicCounter ?? 0
    while (this.religionSystem.state.demonSummonSites.length < this.religionSystem.state.demonSummonCredits) {
      this.religionSystem.state.demonSummonSites.push(this.findTownEntrance())
    }
    const hasPendingSummon = [...this.scheduleSystem.state.activeBlocks.values()].some((block) =>
      block.action.action === 'summon' || block.propheticTask?.kind === 'summon'
    ) || [...this.decisionEngine.state.decisionQueue.values()].some((triggers) =>
      triggers.some((trigger) => trigger.propheticTask?.kind === 'summon')
    )
    if (this.religionSystem.state.demonSummonCredits === 0 && !this.agents.some((agent) => agent.state.demon) && !hasPendingSummon) {
      const prophetId = this.religionSystem.state.prophetAgentId
      const missedSummonRevelation = [...this.rumours.values()].reverse().find((rumour) =>
        rumour.origin === 'whisper' &&
        rumour.provenance.kind === 'divine' &&
        /\b(?:summon|summoning ritual)\b/i.test(rumour.text) &&
        rumour.beliefs.some((belief) =>
          belief.agentId === prophetId && belief.seeded === true && belief.stance === 'believer'
        )
      )
      if (missedSummonRevelation) this.religionSystem.state.interpretedProphecyRumourIds.delete(missedSummonRevelation.id)
    }
    this.decisionEngine.state.pendingDecisions.clear()
    this.scheduleSystem.state.pendingActivityLabels.clear()
    this.decisionEngine.state.llmRequestInFlight = false
    this.decisionEngine.state.sharedLLMRequests = 0
    this.cultSystem.coordinateScheduledSummons()
    // saves written before the story was part of them simply start the chronicle afresh
    this.cultSystem.state.lastCultSchemeProposalDay = snapshot.lastCultSchemeProposalDay ?? {}
    this.storySystem.importState(snapshot.story)
    this.narrativeSystem.importState(snapshot.narrative)
    this.pacing = snapshot.pacing ?? createPacingState()
    this.murderInquiry.state = snapshot.murders ?? createMurderState()
    Object.assign(this.pastSystem.state, createPastState(), snapshot.past)
    this.newsDesk.importState(snapshot.newsDesk)
    // entries unfinished at save time are written again once the model provider is up
    setTimeout(() => this.storySystem.resumeUnfinished(), 1500)
  }

  // One line for the HUD about the world event in force, if any.
  public getNarrativeStatus(): string {
    return this.narrativeSystem.getStatus()
  }

  public getWorldEventVisual(): { kind: string; level: number; site?: { x: number; y: number } } | null {
    return this.narrativeSystem.getVisualState()
  }

  public retryIllustration(momentId: string): boolean {
    return this.storySystem.retryIllustration(momentId)
  }

  public setIllustrator(fn: ((shot: IllustrationShot) => Promise<string | null>) | null): void {
    this.illustrator = fn
  }

  // Everything the picture editor may point the camera at: the buildings, and the villagers (with where they are).
  private buildShotCandidates(): ShotCandidates {
    const buildings = Array.from(this.world.buildings.values()).map((b) => ({
      id: b.id,
      name: b.name,
      type: b.type,
      x: b.position.x + b.size.x / 2 - 0.5,
      z: b.position.y + b.size.y / 2 - 0.5,
      size: Math.max(b.size.x, b.size.y) / 2,
    }))
    const villagers = this.agents.filter((a) => a.state.alive).map((a) => {
      const inside = this.world.getBuildingAt(Math.round(a.state.position.x), Math.round(a.state.position.y))
      return {
        id: a.state.id,
        name: a.state.name,
        job: a.state.currentJob ?? 'villager',
        x: a.state.position.x,
        z: a.state.position.y,
        buildingId: inside && inside.type !== BuildingType.TOWN_SQUARE && inside.type !== BuildingType.PARK && inside.type !== BuildingType.MARKET ? inside.id : undefined,
      }
    })
    return { buildings, villagers }
  }

  public getNarrativeSystem(): NarrativeSystem {
    return this.narrativeSystem
  }

  // ---- the stall watchdog ---------------------------------------------------------------------
  // If every villager is waiting on the model and nothing has completed for a long while (a hung request, a
  // model that has stopped answering, or the exclusive slot held by something that never returned), the whole
  // village stands still. This breaks it: it cancels the stuck requests, resets the scheduler's bookkeeping,
  // has most of the waiting villagers do something deterministic (eat, sleep, rest or work, by their needs), and
  // then restarts the model's queue in stages.
  private exclusiveSince = 0
  private lastWatchdogAt = 0
  private lastProgressSeen = -1
  private lastProgressAt = performance.now()
  public llmStallsBroken = 0
  private static readonly STALL_MS = Math.max(20_000, Number(new URLSearchParams(window.location.search).get('stallMs')) || 90_000)
  private static readonly EXCLUSIVE_MS = 150_000

  private llmWatchdog(): void {
    llmLog.knownTarget ??= (name) => this.resolveTarget(name) !== null
    const now = performance.now()
    if (now - this.lastWatchdogAt < 1000) return
    this.lastWatchdogAt = now
    const de = this.decisionEngine.state
    if (de.progress !== this.lastProgressSeen) {
      this.lastProgressSeen = de.progress
      this.lastProgressAt = now
    }
    const living = this.agents.filter((a) => a.state.alive && !a.state.demon)
    if (living.length === 0) return
    const stuck = this.waitingAgents()
    const waiting = stuck.length
    // the investigator and the catatonic never ask the model, so a lock is everyone else waiting
    const asks = (a: Agent): boolean => a.state.currentJob !== 'Investigator' && a.state.outsider?.kind !== 'investigator' && a.state.madness?.kind !== 'catatonia'
    llmLog.tick(stuck.filter(asks).length, living.filter(asks).length)
    llmLog.syncQueued(living.filter((a) => (de.decisionQueue.get(a.state.id)?.length ?? 0) > 0 && !de.pendingDecisions.has(a.state.id) && !this.scheduleSystem.state.activeBlocks.has(a.state.id)).map((a) => a.state.name))
    const stalled = waiting >= Math.max(3, Math.ceil(living.length * 0.7)) && now - this.lastProgressAt > AgentManager.STALL_MS
    const exclusiveStuck = this.exclusiveSince > 0 && now - this.exclusiveSince > AgentManager.EXCLUSIVE_MS
    if (stalled || exclusiveStuck) {
      this.breakLLMStall(stalled ? `all ${waiting} waiting villagers, no answer for ${Math.round((now - this.lastProgressAt) / 1000)}s` : 'the exclusive request slot was held too long')
    }
  }

  private waitingAgents(): Agent[] {
    const de = this.decisionEngine.state
    return this.agents.filter((a) => {
      if (!a.state.alive || a.state.demon) return false
      const status = de.llmRequestStatuses.get(a.state.id)
      return de.pendingDecisions.has(a.state.id) || status === 'pending' || status === 'retrying' || status === 'sent' ||
        ((de.decisionQueue.get(a.state.id)?.length ?? 0) > 0 && !this.scheduleSystem.state.activeBlocks.has(a.state.id))
    })
  }

  // What a villager does when the model cannot say: the first of their needs that presses.
  private deterministicAction(agent: Agent): AgentAction {
    const n = agent.state.needs
    const hour = this.simManager.getDayNight().hour
    const night = hour >= 21 || hour < 5
    const make = (action: string, reasoning: string, minutes: number, target: string | null = null): AgentAction =>
      ({ action, target, reasoning, dialogue: '', emotionalState: 'neutral', durationMinutes: minutes }) as AgentAction
    if (n.hunger > 65) return make('eat', 'Hungry, and no word came from anywhere: getting something to eat.', 30)
    if (night || n.energy < 30) return make('sleep', 'Tired, and no word came from anywhere: going home to sleep.', night ? 240 : 90)
    if (n.energy < 50) return make('rest', 'Resting a while, as one does when there is nothing else to do.', 45)
    return make('work', 'No word came from anywhere, so back to the usual work.', 60, this.findJobBuilding(agent)?.name ?? null)
  }

  /** Break a stalled queue. Returns how many villagers were given something to do. */
  public breakLLMStall(reason: string): { released: number; acted: number } {
    const de = this.decisionEngine.state
    const waiting = this.waitingAgents()
    // cancel what is stuck (callers ignore anything that finishes later) and reset the bookkeeping
    de.queryEpoch++
    de.counterEpoch++
    de.llmRequestInFlight = false
    this.exclusiveSince = 0
    de.sharedLLMRequests = 0
    de.pendingDecisions.clear()
    this.scheduleSystem.state.pendingActivityLabels.clear()
    for (const key of de.llmRequestStatuses.keys()) de.llmRequestStatuses.set(key, 'idle')
    this.storySystem.state.pendingStoryMomentNarrations = 0
    // most of the waiting villagers do something sensible, the rest ask again once the queue has recovered
    const act = waiting.slice(0, Math.max(1, Math.ceil(waiting.length * 0.6)))
    llmLog.broke()
    llmLog.forgetQueued()
    for (const agent of act) {
      llmLog.fallback(agent.state.name, 'habit, after a queue stall')
      de.decisionQueue.delete(agent.state.id)
      this.scheduleSystem.state.activeBlocks.delete(agent.state.id)
      this.scheduleSystem.startBlock(agent, this.deterministicAction(agent))
    }
    de.recoveryUntil = performance.now() + 45_000
    this.lastProgressAt = performance.now()
    this.llmStallsBroken++
    const message = `The model has stopped answering (${reason}). ${act.length} villager${act.length === 1 ? '' : 's'} carried on by habit and the rest will ask again shortly.`
    console.warn(`[Watchdog] ${message}`)
    this.eventBus.emit({
      type: 'llm_watchdog',
      agentId: 'world',
      actionType: ActionType.IDLE,
      outcome: 'stall_broken',
      description: message,
      causationIds: [],
      worldStateDelta: { waiting: waiting.length, acted: act.length },
      observers: [],
    })
    window.dispatchEvent(new CustomEvent('debug-refresh-agents-result', { detail: { success: true, message } }))
    return { released: waiting.length, acted: act.length }
  }

  public update(deltaMs: number, simTime: number): void {
    this.llmWatchdog()
    for (const agent of this.agents) {
      agent.update(deltaMs, simTime)
      // A villager who has been sent somewhere (a work or travel block with a route) stops chatting and
      // goes: an open conversation otherwise holds them in place, and it can last a very long time
      // when the model is slow.
      if (agent.isConversationActive() && agent.state.path.length > agent.state.pathIndex) {
        const block = this.scheduleSystem.state.activeBlocks.get(agent.state.id)
        if (block && block.action.action !== 'talk') {
          const partnerId = agent.getConversationPartnerId()
          const partner = partnerId ? this.agents.find((c) => c.state.id === partnerId) : undefined
          if (partner) this.conversationManager.closeConversation(agent, partner)
          else agent.closeActiveConversation()
        }
      }
      this.madnessSystem.tick(agent)
      if (agent.isInsane()) {
        agent.state.emotionalState = EmotionalState.PANICKED

        const absoluteMinute = this.getAbsoluteMinute()
        if (agent.state.lastSuicideCheckMinute !== absoluteMinute) {
          agent.state.lastSuicideCheckMinute = absoluteMinute
          const suicideChance = this.madnessSystem.suicideChance(agent)
          if (Math.random() < suicideChance) {
            const partnerId = agent.getConversationPartnerId()
            const partner = partnerId
              ? this.agents.find((candidate) => candidate.state.id === partnerId)
              : undefined
            if (partner) this.conversationManager.closeConversation(agent, partner)
            else agent.closeActiveConversation()

            this.scheduleSystem.state.activeBlocks.delete(agent.state.id)
            this.agentInteraction.handleSuicide(agent, this.agents)
          }
        }
      }
      const active = this.scheduleSystem.state.activeBlocks.get(agent.state.id)
      const sleepingAtDestination =
        active?.action.action === 'sleep' &&
        active.sleepStartedAt !== undefined &&
        (agent.state.path.length === 0 || agent.state.pathIndex >= agent.state.path.length)
      if (sleepingAtDestination) agent.sleep(deltaMs)
      else if (active?.stormDash && this.simManager.getWeather().condition === 'storm' && this.scheduleSystem.isAgentOutdoors(agent)) {
        // running home through the storm: a small chance each outdoor hour of a fall or a chill, never fatal
        if (Math.random() < (deltaMs / MS_PER_GAME_HOUR) * 0.35) {
          agent.state.health = Math.max(1, agent.state.health - (3 + Math.random() * 5))
        }
      } else if (active?.stormSleep && this.simManager.getWeather().condition === 'storm') agent.sleep(deltaMs, 0.45)
    }
    for (const agent of this.agents) {
      const partnerId = agent.getConversationPartnerId()
      if (
        this.decisionEngine.state.pendingDecisions.has(agent.state.id) ||
        (this.decisionEngine.state.decisionQueue.get(agent.state.id)?.length ?? 0) > 0 ||
        (partnerId !== null && (
          this.decisionEngine.state.pendingDecisions.has(partnerId) ||
          (this.decisionEngine.state.decisionQueue.get(partnerId)?.length ?? 0) > 0
        ))
      ) continue
      this.conversationManager.autoCloseInactiveConversations(agent, this.agents, simTime)
    }

    const day = this.simManager.getDayNight().day
    if (day !== this.currentDay) {
      this.scheduleSystem.beginDay(day)
    }

    this.religionSystem.crushBuildingsUnder()
    this.religionSystem.tick()
    this.madnessSystem.update()
    this.pastSystem.update()
    this.beliefSystem.update()
    advancePacing(this.pacing, {
      day: this.simManager.getDayNight().day,
      signsSeen: this.pastSystem.state.lastSignMinute > 0,
      cluesFound: this.pastSystem.cluesFound(),
      beliefs: this.agents.some((a) => a.state.alive && a.state.creed?.belief),
      deaths: this.agents.filter((a) => !a.state.alive && !a.state.demon && !a.state.outsider && !a.state.exiled).length,
      cosmicCults: this.agents.some((a) => a.state.alive && isCosmicCult(a.state.cult)),
      entityPresent: this.agents.some((a) => a.state.alive && a.state.demon),
    })
    this.narrativeSystem.update()
    this.newsDesk.checkRumours(this.getAbsoluteMinute())
    this.romanceSystem.advance(this.getAbsoluteMinute())
    this.socialSystem.strainRelationships()
    this.newsDesk.dailyNotices(this.simManager.getDayNight().day, this.simManager.getDayNight().hour)
    this.newsDesk.eveningDigest(this.simManager.getDayNight().day, this.simManager.getDayNight().hour)
    this.religionSystem.repairInvalidPropheticSacrifices()
    this.cultSystem.enforceConversionImmunity()
    this.cultSystem.maintainCultRequestsAndAgendas()
    this.cultSystem.updateForsakenCultists()
    this.cultSystem.updateCultDefections()
    this.cultRivalry.advance()
    this.cultSystem.maybeCommandCultShrineConstruction()
    this.rumourSystem.refreshRumourBeliefStances()
    this.religionSystem.repairMalformedPropheticRumours()
    this.religionSystem.reconcileProphetAppointment()
    this.religionSystem.reconcileUninterpretedProphetRevelations()
    this.cultSystem.reconcileCultFormationFromPropheticClaims()
    this.cultSystem.reconcileCultLeadership()
    this.outsiderSystem.maybeCreateInvestigatorOutsider()
    this.cultSystem.removeExtinctCults()
    this.religionSystem.enforceProphetVocation()
    this.religionSystem.prioritizePropheticTasks()
    this.scheduleSystem.enforceExhaustionSleep()
    this.scheduleSystem.enforceNightSleep()
    this.scheduleSystem.enforceLowHealthRecovery()
    this.justiceSystem.cancelInvalidResolutionCourt()
    this.justiceSystem.maybeStartResolutionCourt()
    if (this.justiceSystem.advanceResolutionCourt()) return
    this.murderInquiry.update()
    this.grudgeMurder.update()
    this.privateTalk.update()
    this.sermonSystem.update()
    this.politicalSystem.maybeStartPolicyVote()
    if (this.politicalSystem.advancePolicyVote()) return
    this.rumourSystem.resolveRejectedRumours()
    this.rumourSystem.archiveExpiredRumours()
    this.religionSystem.updateReligiousRadicalisation()
    this.religionSystem.advanceReligiousFervour()
    this.cultSystem.maybeFormCultMobs()
    this.cultSystem.advanceCultMobs()
    this.cultSystem.maybeProposeCultScheme()
    this.cultSystem.advanceCultSchemes()
    this.obsessionSystem.update()
    this.agentInteraction.trackMovements(this.agents)

    this.rumourSystem.advanceRumourInvestigations()
    this.socialSystem.detectAgentEncounters()
    this.socialSystem.advancePregeneratedConversations(this.simManager.getSimTime())
    this.scheduleSystem.completeFinishedBlocks()
    this.scheduleSystem.startDueScheduleBlocks()
    this.scheduleSystem.ensureFallbackActivities()
    for (const agent of this.agents) {
      if (agent.state.alive && (agent.state.currentJob === 'Investigator' || agent.state.outsider?.kind === 'investigator')) {
        this.outsiderSystem.updateInvestigatorPatrolAndCombat(agent)
      }
    }
    // The Entity obeys a command when given one (see commandDemon); otherwise it chooses its own ruin.
    for (const a of this.agents) if (a.state.demon) this.religionSystem.updateDemonAutonomousBehavior(a)
    this.environmentSystem.advanceCorruption()
    this.relicSystem.advanceRelics()
    this.scheduleSystem.preventProlongedIdle()
    this.scheduleSystem.enforceWeatherSafety()
    this.scheduleSystem.breakDoorLoops()
    this.religionSystem.ensureDailyPropheticClaim()
    this.decisionEngine.processDecisionQueue()
    this.scheduleSystem.ensureDailyPlans()
    this.storySystem.checkSurvivorComposition(this.agents, this.getAbsoluteMinute())
    this.storySystem.checkFallenCults(this.agents)
    this.storySystem.checkCultExtinction(this.agents)
  }



  // Every rumour eventually leaves the active tracker, not just resolved
  // ones: a resolved claim gets one day of visibility, an investigated but
  // never-resolved claim gets one day from its finding, and a claim nobody
  // ever ran to ground gets three days from creation before it goes stale.
  // Rather than deleting it outright, it is archived in place so the tracker
  // can still show it as a minimized, greyed-out historical entry.


  private formatAbsoluteMinute(minute: number): string {
    const day = Math.floor(minute / 1440) + 1
    const minuteOfDay = ((minute % 1440) + 1440) % 1440
    const hour = Math.floor(minuteOfDay / 60)
    const mins = Math.floor(minuteOfDay % 60)
    return `Day ${day}, ${hour.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`
  }

  // Removes an outlawed outsider from active life, mirroring the shape of a
  // court exile so exiled-status rendering and save/load behave identically.
  private banishAgent(agent: Agent, reason: string, policySessionId: string): void {
    for (const other of this.agents) {
      if (other.getConversationPartnerId() === agent.state.id) other.closeActiveConversation()
    }
    agent.closeActiveConversation()
    this.scheduleSystem.state.activeBlocks.delete(agent.state.id)
    this.decisionEngine.state.decisionQueue.delete(agent.state.id)
    this.decisionEngine.state.pendingDecisions.delete(agent.state.id)
    this.decisionEngine.state.llmRequestStatuses.delete(agent.state.id)
    this.scheduleSystem.state.dailySchedules.delete(agent.state.id)
    this.scheduleSystem.state.scheduleCursors.delete(agent.state.id)
    this.scheduleSystem.state.recoveringHealthAgentIds.delete(agent.state.id)
    agent.state.path = []
    agent.state.pathIndex = 0
    agent.state.alive = false
    agent.state.exiled = {
      atMinute: this.getAbsoluteMinute(),
      courtSessionId: policySessionId,
      reason,
    }
  }

  public getPolicySessions(): PolicySession[] {
    return this.politicalSystem.getPolicySessions()
  }

  public getStoryMoments(): StoryMoment[] {
    return this.storySystem.getStoryMoments()
  }

  public whisperRumour(
    text: string,
    targetAgentId: string | 'all',
    initialCredibility?: number,
    sourceHint?: string
  ): string | null {
    return this.rumourSystem.whisperRumour(text, targetAgentId, initialCredibility, sourceHint)
  }

  // Playing as the Entity, a whisper to the whole town must be bought (Chorus); one villager is always open.
  public canWhisperTown(): { ok: boolean; message: string } {
    return this.religionSystem.powerOpen('whisper_all') ? { ok: true, message: '' } : { ok: false, message: this.religionSystem.lockedMessage('whisper_all') }
  }

  public setWhisperGroundTruth(rumourId: string, groundTruth: boolean): boolean {
    return this.rumourSystem.setWhisperGroundTruth(rumourId, groundTruth)
  }

  public getRumours(): Rumour[] {
    return this.rumourSystem.getRumours()
  }

  public getRumourImpactCounts(): Record<string, number> {
    return this.rumourSystem.getRumourImpactCounts()
  }

  // What happens when a new Cosmic Entity village begins, so the player is not left watching a quiet town:
  // the first prayers reach them, an omen is seen over the village, and a rumour starts to travel.
  public beginEntityOpening(): void {
    const rs = this.religionSystem.state
    rs.godInterventionCredits = Math.max(rs.godInterventionCredits, 2)
    rs.lastGodInvocation = 'The first prayers reached you.'
    // the Church of Christ earns nothing, so the first signs of you are what the village starts you with
    rs.influence = Math.max(rs.influence, 3)
    rs.lastInfluence = 'The first signs of you in the village.'
    this.narrativeSystem.beginOpeningOmen()
    const rumours = [
      'The dogs howled until dawn, and someone swears a light was moving under the water off the pier.',
      'Something stood at the edge of the churchyard last night and was gone by morning. The grass where it stood has not stood up again.',
      'The tide went out further than anyone has seen it go, and left things on the sand that nobody will describe.',
    ]
    const text = rumours[Math.floor(Math.random() * rumours.length)]
    const pool = this.agents.filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]] }
    for (const a of pool.slice(0, 2)) this.whisperRumour(text, a.state.id, 0.55, 'someone who was out on the water that night')
  }

  public unlockUpgrade(id: string): { success: boolean; message: string } {
    return this.religionSystem.unlockNode(id)
  }

  public getGodInterventionState(): ReturnType<ReligionSystem['getGodInterventionState']> {
    return this.religionSystem.getGodInterventionState()
  }

  public getCasebook() {
    return this.outsiderSystem.getCasebook()
  }

  public getInvestigatorStatus() {
    return this.outsiderSystem.getInvestigatorStatus()
  }

  public createDemon(command: string): { success: boolean; message: string; demonId?: string } {
    return this.religionSystem.createDemon(command)
  }

  public commandDemon(demonId: string | undefined, command: string): { success: boolean; message: string } {
    return this.religionSystem.commandDemon(demonId, command)
  }

  public performGodAbility(
    ability: 'bless' | 'heal' | 'smite' | 'resurrect' | 'manifest' | 'weather',
    targetAgentId?: string,
    weatherCondition?: WeatherCondition,
    deityNameOverride?: string
  ): { success: boolean; message: string } {
    return this.religionSystem.performGodAbility(ability, targetAgentId, weatherCondition, deityNameOverride)
  }

  public plantDream(
    targetAgentId: string,
    biasText: string,
    deityNameOverride?: string
  ): { success: boolean; message: string } {
    return this.religionSystem.plantDream(targetAgentId, biasText, deityNameOverride)
  }

  public placeDeityForbiddenRelic(
    tileX: number,
    tileY: number,
    text: string,
    deityName?: string
  ): { success: boolean; message: string } {
    if (!this.religionSystem.powerOpen('create_relic')) return { success: false, message: this.religionSystem.lockedMessage('create_relic') }
    if (this.religionSystem.state.godInterventionCredits <= 0) {
      return { success: false, message: 'No worship or cult rite has invoked a deity.' }
    }
    const finalDeityName = deityName?.trim() || this.religionSystem.state.lastInvokedDeityName || 'God'
    this.relicSystem.createDeityForbiddenRelic(tileX, tileY, text, finalDeityName)
    this.religionSystem.state.godInterventionCredits--
    return { success: true, message: `Placed the forbidden relic of ${finalDeityName} on the map!` }
  }

  // Relics a villager made that no god has yet touched.
  public getUnblessedRelics(): { id: string; title: string; text: string; authorName: string }[] {
    return Array.from(this.world.relics.values()).filter((r) => !isPotent(r)).map((r) => ({ id: r.id, title: r.title, text: r.text, authorName: r.authorName }))
  }

  public blessRelic(relicId: string, words: string, deityNameOverride?: string): { success: boolean; message: string } {
    const state = this.religionSystem.state
    if (!this.religionSystem.powerOpen('bless_relic')) return { success: false, message: this.religionSystem.lockedMessage('bless_relic') }
    if (state.godInterventionCredits <= 0) return { success: false, message: 'No worship or cult rite has invoked a deity.' }
    const relic = this.world.relics.get(relicId)
    if (!relic || isPotent(relic)) return { success: false, message: 'Choose a relic that has not yet been blessed.' }
    const author = this.agents.find((a) => a.state.id === relic.authorAgentId)
    const deityName = deityNameOverride?.trim() || relic.deityName || author?.state.voiceObsession?.deityName || state.lastInvokedDeityName || (author ? this.religionSystem.chooseDeityName(author) : 'God')
    state.godInterventionCredits--
    this.relicSystem.bless(relic, deityName, words)
    // to the one who made it, this is the voice answering
    if (author?.state.alive) this.obsessionSystem.voiceHeard(author, deityName, words.trim() || 'I have touched what you made.')
    return { success: true, message: `${deityName} blesses "${relic.title}". ${state.godInterventionCredits} invocation${state.godInterventionCredits === 1 ? '' : 's'} remain.` }
  }

  public getGodInterventionCredits(): number {
    return this.religionSystem.state.godInterventionCredits
  }

  public beginDeityConversation(
    targetAgentId: string,
    deityNameOverride?: string
  ): { success: boolean; message: string; deityName?: string; agentName?: string } {
    return this.religionSystem.beginDeityConversation(targetAgentId, deityNameOverride)
  }

  public async sendDeityMessage(
    targetAgentId: string,
    message: string
  ): Promise<{ success: boolean; message: string; agentReply?: string }> {
    return this.religionSystem.sendDeityMessage(targetAgentId, message)
  }

  public endDeityConversation(
    targetAgentId: string
  ): { success: boolean; message: string; becameInsane?: boolean; believerStrengthened?: boolean } {
    return this.religionSystem.endDeityConversation(targetAgentId)
  }

  public getActivePolicySession(): PolicySession | null {
    return this.politicalSystem.getActivePolicySession()
  }

  private startBlock(
    agent: Agent,
    action: AgentAction,
    causationIds: string[] = [],
    rumourId?: string,
    fallback = false,
    propheticTask?: PropheticTask
  ): void {
    this.scheduleSystem.startBlock(agent, action, causationIds, rumourId, fallback, propheticTask)
  }





  private isAgentRefreshCancellation(error: unknown): boolean {
    return this.decisionEngine.isAgentRefreshCancellation(error)
  }

  private async runLLMRequestWithRetry<T>(
    agentId: string,
    label: string,
    request: () => Promise<T>,
    maxAttempts = 4
  ): Promise<T> {
    const requestEpoch = this.decisionEngine.state.queryEpoch
    let attempt = 0
    while (true) {
      if (requestEpoch !== this.decisionEngine.state.queryEpoch) throw new Error(`${label} was cancelled by an agent-state refresh`)
      if (this.shouldCancelRequestForCourt(agentId, label)) {
        this.decisionEngine.state.llmRequestStatuses.set(agentId, 'idle')
        throw new Error(`${label} was superseded by a resolution court`)
      }
      attempt++
      try {
        this.decisionEngine.state.llmRequestStatuses.set(agentId, 'sent')
        this.decisionEngine.state.llmQueryStats.made++
        const result = await request()
        if (requestEpoch !== this.decisionEngine.state.queryEpoch) throw new Error(`${label} was cancelled by an agent-state refresh`)
        this.decisionEngine.state.llmQueryStats.successful++
        this.decisionEngine.state.progress++
        this.decisionEngine.state.llmRequestStatuses.set(agentId, 'idle')
        return result
      } catch (error) {
        if (requestEpoch !== this.decisionEngine.state.queryEpoch) {
          this.decisionEngine.state.llmRequestStatuses.set(agentId, 'idle')
          throw error
        }
        if (this.shouldCancelRequestForCourt(agentId, label)) {
          this.decisionEngine.state.llmRequestStatuses.set(agentId, 'idle')
          throw error
        }
        // A story moment narration takes priority over routine retries: if one is
        // waiting on the shared slot, give it up now rather than burning through
        // the remaining attempts (each with its own LLM round-trip plus backoff),
        // which can easily outlast waitForLLMSlot's wait window and starve the
        // narration out entirely.
        if (label !== 'story moment narration' && this.storySystem.hasPendingNarrations()) {
          this.decisionEngine.state.llmRequestStatuses.set(agentId, 'idle')
          throw error
        }
        const caller = this.agents.find((a) => a.state.id === agentId)?.state.name ?? VILLAGE
        if (attempt >= maxAttempts) {
          llmLog.gaveUp(caller)
          this.decisionEngine.state.progress++
          this.decisionEngine.state.llmRequestStatuses.set(agentId, 'failed')
          throw error
        }
        llmLog.retry(caller)
        this.decisionEngine.state.llmRequestStatuses.set(agentId, 'retrying')
        console.error(`[AgentManager] ${label} failed on attempt ${attempt}; retrying in 1 second:`, error)
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1000))
      }
    }
  }


  private shouldCancelRequestForCourt(agentId: string, label: string): boolean {
    return this.decisionEngine.shouldCancelRequestForCourt(agentId, label)
  }







  private enqueueDecision(agentId: string, trigger: DecisionTrigger): void {
    this.decisionEngine.enqueueDecision(agentId, trigger)
  }

  private getRemainingSchedule(agentId: string): DailySchedule | undefined {
    return this.scheduleSystem.getRemainingSchedule(agentId)
  }

  private getMinuteOfDay(): number {
    return this.scheduleSystem.getMinuteOfDay()
  }

  public bestowLeaderGift(agentId: string, gift: string): { ok: boolean; message: string } {
    const leader = this.agents.find((a) => a.state.id === agentId && a.state.alive)
    if (!leader || !leader.state.cult || !['leader', 'founder'].includes(leader.state.cult.role)) return { ok: false, message: 'That villager does not lead a cult.' }
    if (getMode() === 'entity') return { ok: false, message: 'In this mode gifts come from the Hands branch of the tree.' }
    if (!this.cultSystem.bestowGift(leader, gift as Gift)) return { ok: false, message: `${leader.state.name} already has that gift.` }
    return { ok: true, message: `${leader.state.name} has been given it.` }
  }

  public directSermon(agentId: string, kind: SermonKind): { ok: boolean; message: string } {
    return this.sermonSystem.direct(agentId, kind)
  }

  public getAbsoluteMinute(): number {
    return this.scheduleSystem.getAbsoluteMinute()
  }

  private getTownCorruptionLevel(): number {
    const tileCorruptionValues = Array.from(this.environmentSystem.state.corruption.values())
    const avgTileCorruption = tileCorruptionValues.length > 0
      ? tileCorruptionValues.reduce((sum, value) => sum + value, 0) / tileCorruptionValues.length
      : 0
    const livingAgents = this.agents.filter((agent) => agent.state.alive)
    const cultFraction = livingAgents.length > 0
      ? livingAgents.filter((agent) => agent.state.cult).length / livingAgents.length
      : 0
    return Math.min(1, avgTileCorruption * 0.6 + cultFraction * 0.4)
  }
















  // A Priest who already founded the village's seeded "Church of Christ"
  // resists an ordinary appointment: they are a devout founder, not an
  // undecided villager. Instead, a whispered divine message gives them a
  // chance to be secretly corrupted -- their public job and congregation
  // stay outwardly unchanged while they privately become the true Prophet
  // and, moments later, the hidden leader of a renamed cult (see
  // corruptChurchOfChrist). Stronger faith and a more cautious personality
  // resist the pull; a fraying mind and idle curiosity invite it.


  // The renaming half of a Priest's secret corruption: the congregation
  // they already founded is quietly refounded under a new, Lovecraftian
  // name that only its true believers will ever hear -- every existing
  // member's own cult record is updated too, since cult membership is
  // stored per-agent rather than by reference. Their faith follows the
  // same shift: Christ fades and the deity behind the rumour that turned
  // the Priest takes its place, exactly as it already did for the Priest
  // in maybeAppointProphet, even though the members remain outwardly
  // unaware anything has changed.






  // A believer who has been directly spoken to by a cult's deity heads
  // straight for that cult's leader, ignoring their ordinary schedule, to
  // ask to join. If the leader has since died or the cult has dissolved,
  // the pursuit quietly ends instead.

  // Called whenever a deity conversation or manifestation leaves an agent a
  // believer in a specific deity. If that deity is the one a cult's leader
  // themselves believes in, the agent is moved by their new faith to seek


  // Whispered knowledge can be an ordinary planted rumour, or it can be a
  // Lovecraftian truth about the recipient's own reality (that they are
  // simulated, that they or their world can be deleted or reset, that their
  // memories do not persist between runs). The LLM judges which case this
  // is; a regex heuristic stands in only when the LLM is unavailable or the
  // call fails. Classified once per whisper rather than per recipient, since
  // the verdict depends only on the shared text.


  // Shared branch logic for any moment a villager comprehends (or fails to
  // comprehend) a reality-breaking truth -- both a classified whisper
  // (applyForbiddenKnowledge above) and a witnessed anomaly with no text of
  // its own (applyExistentialWitnessReaction below) resolve through here.

  // For witnessed anomalies (a demon manifesting, a targeted divine
  // manifestation, a resurrection) rather than classified whispered text --
  // these are forbidden by construction, so this skips straight to the
  // comprehension/reaction interpretation using the deterministic fallback
  // (kept synchronous so these combat/ritual-adjacent call sites don't take
  // on LLM latency; see the plan for revisiting this with an async variant).


  // Recognizes any named higher power, not only "God": elder gods, old ones,
  // and other cosmic-horror or pantheon entities all qualify as divine
  // provenance and can appoint a Prophet, the same way God does.


  private executeLLMDecision(agent: Agent, decision: AgentAction, causationIds: string[] = []): string {
    return this.decisionEngine.executeLLMDecision(agent, decision, causationIds)
  }


  private resolveTarget(targetName: string | null | undefined): { x: number; y: number } | null {
    if (!targetName) return null
    const lower = targetName.toLowerCase()

    // Exact match on building name
    for (const building of this.world.buildings.values()) {
      if (building.name.toLowerCase() === lower) {
        return {
          x: building.position.x + Math.floor(building.size.x / 2),
          y: building.position.y + Math.floor(building.size.y / 2),
        }
      }
    }

    // Partial match on building name (e.g. "the shop", "a house", "diner")
    for (const building of this.world.buildings.values()) {
      const bname = building.name.toLowerCase()
      const btype = building.type.toLowerCase()
      if (bname.includes(lower) || lower.includes(bname)) {
        return {
          x: building.position.x + Math.floor(building.size.x / 2),
          y: building.position.y + Math.floor(building.size.y / 2),
        }
      }
      if (btype.includes(lower) || lower.includes(btype)) {
        return {
          x: building.position.x + Math.floor(building.size.x / 2),
          y: building.position.y + Math.floor(building.size.y / 2),
        }
      }
    }

    // Exact match on agent name
    for (const agent of this.agents) {
      if (agent.state.name.toLowerCase() === lower) {
        return { x: Math.round(agent.state.position.x), y: Math.round(agent.state.position.y) }
      }
    }

    // Partial match on agent name
    for (const agent of this.agents) {
      if (agent.state.name.toLowerCase().includes(lower)) {
        return { x: Math.round(agent.state.position.x), y: Math.round(agent.state.position.y) }
      }
    }

    return null
  }

  private findAgentByName(targetName: string, candidates: Agent[]): Agent | undefined {
    const normalizedTarget = targetName.toLowerCase().trim()
    // villagers know the newcomers only as strangers
    const stranger = candidates.find((candidate) => isInvestigatorAgent(candidate) && strangerLabel(candidate, this.agents) === normalizedTarget)
    if (stranger) return stranger
    return candidates.find((candidate) => candidate.state.name.toLowerCase() === normalizedTarget)
      ?? candidates.find((candidate) => {
        const name = candidate.state.name.toLowerCase()
        return name.includes(normalizedTarget) || normalizedTarget.includes(name)
      })
  }

  private findTownEntrance(): { x: number; y: number } {
    const candidates: Array<{ x: number; y: number }> = []
    for (let x = 1; x < this.world.width - 1; x++) {
      candidates.push({ x, y: 1 }, { x, y: this.world.height - 2 })
    }
    for (let y = 2; y < this.world.height - 2; y++) {
      candidates.push({ x: 1, y }, { x: this.world.width - 2, y })
    }
    const walkable = candidates.filter((position) => this.world.isWalkable(position.x, position.y))
    return walkable[Math.floor(Math.random() * walkable.length)] ?? this.findRandomWalkablePosition()
  }

  private findRandomWalkablePosition(): { x: number; y: number } {
    for (let i = 0; i < 50; i++) {
      const x = Math.floor(Math.random() * this.world.width)
      const y = Math.floor(Math.random() * this.world.height)
      if (this.world.isWalkable(x, y)) {
        return { x, y }
      }
    }
    return { x: 5, y: 5 }
  }

  private logAction(
    agent: Agent,
    actionType: ActionType,
    targetId: string | null,
    description: string,
    causationIds: string[]
  ): string {
    const eventId = this.simManager.logEvent({
      type: actionType,
      agentId: agent.state.id,
      actionType,
      targetId: targetId ?? undefined,
      outcome: 'completed',
      description,
      causationIds,
      worldStateDelta: {},
      observers: [],
    })

    agent.addRecentMemory({
      id: eventId,
      timestamp: this.simManager.getSimTime(),
      type: actionType,
      agentId: agent.state.id,
      actionType,
      outcome: 'completed',
      description,
      causationIds,
      worldStateDelta: {},
      observers: [],
    })
    return eventId
  }

  private findBuildingOfType(
    agent: Agent,
    type: string
  ): import('@/types').Building | null {
    if (type === 'home' && agent.state.homeId) {
      const assignedHome = this.world.buildings.get(agent.state.homeId)
      if (assignedHome && assignedHome.type === 'home') {
        return assignedHome
      }
    }
    for (const building of this.world.buildings.values()) {
      if (building.type === type) {
        return building
      }
    }
    return null
  }

  private findJobBuilding(
    agent: Agent
  ): import('@/types').Building | null {
    const job = agent.state.currentJob
    if (!job) return null

    const buildingTypes: Record<string, string> = {
      Fisherman: 'pier',
      Carpenter: 'carpenter_workshop',
      Merchant: 'market',
      'Constable': 'guardhouse',
      Doctor: 'apothecary',
      Selectman: 'manor',
      Innkeeper: 'tavern',
      Farmer: 'farm',
      Priest: 'church',
      Prophet: 'church',
      Investigator: 'guardhouse',
      Examiner: 'church',
    }

    const type = buildingTypes[job]
    if (!type) return null

    return this.findBuildingOfType(agent, type)
  }

  public getAgents(): Agent[] {
    return this.agents
  }

  public getActiveAgents(): Agent[] {
    return this.agents.filter((a) => a.state.alive)
  }

  public getAgentState(id: string): import('@/types').AgentState | undefined {
    return this.agents.find((a) => a.state.id === id)?.state
  }

  // The most recent line each currently-speaking agent said, for rendering
  // a speech bubble over them (see TownScene). Each conversation's
  // exchanges are mirrored onto both participants (see
  // Agent.addConversationExchange), so reading whichever one actually has
  // speakerId === its own id -- rather than always the very last exchange
  // -- gives exactly one bubble per active conversation, on whoever spoke
  // last. No expiry timestamp is needed: the bubble simply switches to
  // whoever speaks next, and disappears once the conversation itself ends
  // (getActiveConversation returns null).
  public getRecentDialogue(): Record<string, string> {
    const dialogue: Record<string, string> = {}
    for (const agent of this.agents) {
      const conversation = agent.getActiveConversation()
      if (!conversation) continue
      const lastExchange = conversation.exchanges[conversation.exchanges.length - 1]
      if (!lastExchange || lastExchange.speakerId !== agent.state.id) continue
      dialogue[agent.state.id] = lastExchange.dialogue
    }
    return dialogue
  }

  public getLLMQueryStats(): LLMQueryStats {
    return { ...this.decisionEngine.state.llmQueryStats }
  }

  // Villagers waiting for the model (a decision is queued or being retried),
  // plus the provider's own timing. Null when the provider reports none.
  public getLLMLoad(): { waiting: number; capacity: number; autopilot: number; performance: LLMPerformanceStats } | null {
    const performance = this.aiProvider?.getPerformanceStats?.()
    if (!performance) return null
    let waiting = 0
    for (const status of this.decisionEngine.state.llmRequestStatuses.values()) {
      if (status === 'pending' || status === 'retrying') waiting++
    }
    return { waiting, capacity: this.decisionEngine.state.maxSharedLLMRequests, autopilot: this.decisionEngine.state.autopilotDecisions, performance }
  }

  public getLLMRequestStatuses(): Record<string, LLMRequestStatus> {
    const statuses = Object.fromEntries(this.decisionEngine.state.llmRequestStatuses) as Record<string, LLMRequestStatus>
    const activeCourt = this.justiceSystem.state.activeCourtRumourId
      ? this.rumours.get(this.justiceSystem.state.activeCourtRumourId)?.resolutionCourt
      : undefined
    for (const agent of this.agents) {
      if (!agent.state.alive) {
        statuses[agent.state.id] = 'idle'
        continue
      }
      if (activeCourt?.status === 'gathering' && (
        activeCourt.accusedAgentId === agent.state.id ||
        activeCourt.participantIds.includes(agent.state.id)
      ) && !this.decisionEngine.state.pendingDecisions.has(agent.state.id)) {
        statuses[agent.state.id] = 'idle'
        continue
      }
      const hasQueuedRequest =
        (this.decisionEngine.state.decisionQueue.get(agent.state.id)?.length ?? 0) > 0 ||
        !this.scheduleSystem.state.dailySchedules.has(agent.state.id)
      if (!this.decisionEngine.state.pendingDecisions.has(agent.state.id) && hasQueuedRequest) {
        statuses[agent.state.id] = 'pending'
      }
    }
    return statuses
  }

  public getAgentActivityStatuses(): Record<string, string> {
    const activities: Record<string, string> = {}
    const actionLabels: Record<string, string> = {
      move: 'travelling',
      talk: 'talking',
      work: 'working',
      investigate: 'investigating a rumour',
      interrogate: 'interrogating a suspected secret member',
      call_examiner: 'calling an Examiner from outside the town',
      rest: 'resting',
      sleep: 'sleeping',
      attack: 'attacking',
      steal: 'attempting theft',
      destroy: 'destroying',
      help: 'helping',
      flee: 'fleeing',
      gather: 'gathering',
      eat: 'eating',
      build: 'building',
      idle: 'reflecting',
      cry: 'crying',
      pray: 'praying',
      conjure: 'conjuring',
      summon: 'performing a summoning rite',
      resurrect: 'performing a resurrection rite',
      heal: 'performing a healing rite',
      bless: 'giving a blessing',
      curse: 'performing a curse',
      ritual: 'performing a cult ritual',
      preach: 'preaching',
      invite_cult: 'inviting a villager to join their cult',
      bribe: 'offering a villager a bribe',
      build_shrine: 'raising a shrine for their cult',
    }

    for (const agent of this.agents) {
      const agentId = agent.state.id
      if (!agent.state.alive) {
        activities[agentId] = agent.state.exiled ? 'exiled' : 'dead'
        continue
      }

      const activeCourt = this.justiceSystem.state.activeCourtRumourId
        ? this.rumours.get(this.justiceSystem.state.activeCourtRumourId)?.resolutionCourt
        : undefined
      if (activeCourt && (
        activeCourt.participantIds.includes(agentId) || activeCourt.accusedAgentId === agentId
      )) {
        if (this.decisionEngine.state.pendingDecisions.has(agentId)) {
          activities[agentId] = this.scheduleSystem.state.pendingActivityLabels.get(agentId) ?? 'speaking in court'
        } else if (activeCourt.status === 'gathering') {
          const courtCenter = this.justiceSystem.getCourtCenter()
          const atCourt = courtCenter && Math.hypot(
            agent.state.position.x - courtCenter.x,
            agent.state.position.y - courtCenter.y
          ) <= 6
          activities[agentId] = atCourt
            ? 'waiting for resolution court to begin'
            : 'travelling to resolution court'
        } else if (activeCourt.status === 'commenting') {
          activities[agentId] = activeCourt.accusedAgentId === agentId
            ? 'responding to the court verdict'
            : 'listening to the accused’s final response'
        } else if (activeCourt.accusedAgentId === agentId) {
          activities[agentId] = 'answering charges in court'
        } else if (activeCourt.votes.some((vote) => vote.agentId === agentId)) {
          activities[agentId] = 'listening to the court discussion'
        } else {
          activities[agentId] = 'waiting to speak and vote in court'
        }
        continue
      }

      const partnerId = agent.getConversationPartnerId()
      const partner = partnerId
        ? this.agents.find((candidate) => candidate.state.id === partnerId)
        : undefined
      if (partner) {
        activities[agentId] = this.decisionEngine.state.pendingDecisions.has(agentId)
          ? `thinking of a response to ${partner.state.name}`
          : `in conversation with ${partner.state.name}`
        continue
      }

      if (this.decisionEngine.state.pendingDecisions.has(agentId)) {
        activities[agentId] = this.scheduleSystem.state.pendingActivityLabels.get(agentId) ?? 'thinking'
        continue
      }
      if ((this.decisionEngine.state.decisionQueue.get(agentId)?.length ?? 0) > 0) {
        const queued = this.decisionEngine.state.decisionQueue.get(agentId) ?? []
        activities[agentId] = queued.some((trigger) =>
          trigger.type === 'prophecy' || trigger.type === 'prophetic_task'
        ) ? 'preparing to fulfill a divine command' : 'waiting to think'
        continue
      }

      const active = this.scheduleSystem.state.activeBlocks.get(agentId)
      if (active) {
        const label = actionLabels[active.action.action] ?? active.action.action
        activities[agentId] = active.action.target
          ? `${label} — ${active.action.target}`
          : label
        continue
      }
      if (agent.state.path.length > 0 && agent.state.pathIndex < agent.state.path.length) {
        activities[agentId] = 'travelling'
        continue
      }
      if (agent.state.demon) {
        activities[agentId] = agent.state.demon.lastCommand
          ? `acting on its own will — last command: ${agent.state.demon.lastCommand}`
          : 'acting on its own will'
        continue
      }
      if (!this.scheduleSystem.state.dailySchedules.has(agentId)) {
        activities[agentId] = this.aiProvider?.isAvailable()
          ? 'waiting for daily plan'
          : 'waiting for LLM'
        continue
      }
      activities[agentId] = 'waiting for the next activity'
    }
    return activities
  }

  public getAgentDebugDetails(): Record<string, import('@/types').AgentDebugDetails> {
    return Object.fromEntries(this.agents.map((agent) => {
      const active = this.scheduleSystem.state.activeBlocks.get(agent.state.id)
      const lastTx = this.aiProvider?.getLastTransaction(agent.state.name)
      return [agent.state.id, {
        schedule: this.scheduleSystem.state.dailySchedules.get(agent.state.id),
        scheduleCursor: this.scheduleSystem.state.scheduleCursors.get(agent.state.id) ?? 0,
        activeAction: active?.action,
        activeEndsAt: active?.endsAt,
        queuedTriggers: [...(this.decisionEngine.state.decisionQueue.get(agent.state.id) ?? [])],
        lastLLMQuery: lastTx?.query,
        lastLLMResponse: lastTx?.response,
      }]
    }))
  }



  // The Demon acts on its own between user commands: it prowls, occasionally
  // turns on whoever is nearby, and sometimes just broods. A user command
  // (see commandDemon) always clears any active block and starts its own, so
  // this only ever runs when the Demon isn't currently mid-command — the
  // Demon does what it wants, but still listens the moment it's told to.

  public getEventBus(): EventBus {
    return this.eventBus
  }
}
