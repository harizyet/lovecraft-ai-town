export interface Vector2 {
  x: number
  y: number
}

export const SIMULATION_SPEEDS = [1, 2, 4, 8, 12] as const

export type WeatherCondition = 'clear' | 'cloudy' | 'rain' | 'storm'

export interface WeatherState {
  condition: WeatherCondition
  temperatureC: number
  hazardousOutdoors: boolean
  changedAtMinute: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export enum TileType {
  GRASS = 'grass',
  ROAD = 'road',
  WATER = 'water',
  BUILDING = 'building',
  TREE = 'tree',
  PATH = 'path',
  // Permanent scars left by sustained EnvironmentSystem corruption: a grass
  // tile that stayed heavily corrupted long enough becomes anomalous ground
  // that never reverts to ordinary grass, even after the corrupting source
  // is gone and the tile's transient corruption value has fully decayed.
  BLIGHTED = 'blighted',
  // The water equivalent -- a lake or pond tile that has been permanently
  // fouled rather than merely tinted while corruption is active.
  BRACKISH_WATER = 'brackish_water',
}

export enum BuildingType {
  HOME = 'home',
  SHOP = 'shop',
  TOWN_SQUARE = 'town_square',
  PARK = 'park',
  RESTAURANT = 'restaurant',
  CHURCH = 'church',
  WORKSHOP = 'workshop',
  PIER = 'pier',
  CARPENTER_WORKSHOP = 'carpenter_workshop',
  MARKET = 'market',
  GUARDHOUSE = 'guardhouse',
  APOTHECARY = 'apothecary',
  MANOR = 'manor',
  TAVERN = 'tavern',
  FARM = 'farm',
  CULT_SHRINE = 'cult_shrine',
}

export interface Tile {
  type: TileType
  walkable: boolean
  buildingId?: string
  // A monument, fountain or the like stands here: solid, villagers go round it.
  structureId?: string
  // A road tile laid across water: a bridge or causeway. Walkable, drawn over the water.
  bridge?: boolean
  // A road tile that is a cobbled lane rather than the tarmac highway (the main cross roads are tarmac).
  cobble?: boolean
  // 0..1 intensity of environmental corruption bleeding from nearby cult
  // shrines, demons, or summoning rituals (see EnvironmentSystem). Absent
  // (rather than 0) on every tile the system has never touched, so save
  // files for existing worlds stay small and untouched tiles need no
  // migration.
  corruption?: number
}

export interface Building {
  id: string
  type: BuildingType
  position: Vector2
  size: Vector2
  name: string
  description: string
  interiorTiles?: Tile[][]
  cultId?: string
  // For a pier: the side the water lies on ('n' is up the map), so the jetty runs out over it.
  waterSide?: 'n' | 's' | 'e' | 'w'
}

export type StructureKind = 'clock_tower' | 'statue' | 'obelisk' | 'fountain' | 'well' | 'bandstand' | 'trough' | 'pond'

// Something built to be looked at rather than used (see world/Structures.ts).
export interface Structure {
  id: string
  kind: StructureKind
  name: string
  position: Vector2
  size: Vector2
}

export interface WorldObject {
  id: string
  type: 'body' | 'debris' | 'resource' | 'structure'
  position: Vector2
  data: Record<string, unknown>
  createdAt: number
  expiresAt?: number
}

// A physical object a Priest/Examiner/investigator may leave behind after
// completing an investigation (see RelicSystem): their written findings,
// possibly laced with forbidden knowledge if the investigation brushed up
// against something that shouldn't be understood. Visible on the map and
// persists until the world is regenerated -- unlike a rumour or a whisper,
// it is a standing, re-discoverable hazard/lure rather than a one-time
// narrative beat.
export interface ForbiddenRelic {
  // What a god breathed into a villager's relic. Without it (and unless a god made the relic) it is only
  // scrawling: it can be read, but nothing in it takes hold.
  blessing?: { deityName: string; words: string; minute: number }
  // the game day each villager last handled it, once blessed: it works on them again another day
  handledOn?: Record<string, number>
  id: string
  position: Vector2
  title: string
  // The investigator's penned findings -- what a reader actually learns.
  text: string
  authorAgentId: string
  authorName: string
  // Set only when the author belonged to a cult at the time of writing: ties
  // the relic to that cult's deity, so a non-member who is swayed by it is
  // pulled toward that specific faith rather than a generic one.
  cultId?: string
  cultName?: string
  deityName?: string
  containsForbiddenKnowledge: boolean
  // 0 when containsForbiddenKnowledge is false; otherwise the severity fed
  // into applyExistentialWitnessReaction for both the author (at creation)
  // and any later reader (at discovery).
  severity: number
  createdAtMinute: number
  discoveredByAgentIds: string[]
}

// The finite set of villager vocations. Canonical here (rather than in
// Agent.ts, which imports from this file) so CultScheme can reference it
// without a circular import; Agent.ts's JOBS array is the runtime list and
// is typed against this union.
export type Job =
  | 'Fisherman'
  | 'Carpenter'
  | 'Merchant'
  | 'Constable'
  | 'Doctor'
  | 'Selectman'
  | 'Innkeeper'
  | 'Farmer'
  | 'Priest'

export const ALL_JOBS: readonly Job[] = [
  'Fisherman',
  'Carpenter',
  'Merchant',
  'Constable',
  'Doctor',
  'Selectman',
  'Innkeeper',
  'Farmer',
  'Priest',
]

export function isJob(value: string | undefined): value is Job {
  return value != null && (ALL_JOBS as readonly string[]).includes(value)
}

// A cult leader's covert scheme: the LLM proposes what kind of tactic to use
// (primitive) and how bold a posture to take (risk); the engine alone derives
// how powerful it actually is (see CultSystem.computeSchemeIntensity) from
// the leader's own standing -- ambition, faith, cult size, reputation, and
// what their vocation affords (JOB_AFFORDANCES). The LLM never sets potency
// directly.
export type CultSchemePrimitive = 'relic_exposure' | 'conversion_influence'
// 'traveling': leader is pathing toward their job building. 'preparing':
// arrived (or no building needed) and holding until preparingUntilMinute,
// during which a nearby authority figure may witness the act (Phase 3).
export type CultSchemeStatus = 'proposed' | 'traveling' | 'preparing' | 'resolved' | 'rejected'
export type CultSchemeRisk = 'subtle' | 'moderate' | 'bold'

export const CULT_SCHEME_PRIMITIVES: CultSchemePrimitive[] = ['relic_exposure', 'conversion_influence']
export const CULT_SCHEME_RISKS: CultSchemeRisk[] = ['subtle', 'moderate', 'bold']

export interface CultScheme {
  id: string
  cultId: string
  leaderAgentId: string
  // Resolved once as prophetFormerJob ?? currentJob when the scheme is
  // proposed, and never re-derived afterward, so the scheme stays flavored
  // to the job the leader had at proposal time even if their cover changes.
  job: Job
  primitive: CultSchemePrimitive
  risk: CultSchemeRisk
  // Flavor only -- never interpreted mechanically. Feeds the StorySystem
  // facts string and (for relic_exposure) the relic's own title/text.
  narrative: {
    coverStory: string
    method: string
    steps: string[]
  }
  targetBuildingType?: string
  targetRadius?: number
  status: CultSchemeStatus
  proposedAtMinute: number
  resolvedAtMinute?: number
  resultEventId?: string
  // Set by CultSystem.executeCultScheme at resolution -- kept purely for
  // history/debugging, never read back into a decision.
  computedIntensity?: number
  // Provenance -- lets dev/tuning tell whether the local model is actually
  // producing valid job-specific schemes or silently falling back.
  proposalSource: 'llm' | 'llm_retry' | 'fallback'
  // The absolute-minute deadline at which executeCultScheme actually fires,
  // once status reaches 'preparing'. Set by beginCultSchemePreparation.
  preparingUntilMinute?: number
  // Set true the first time a nearby authority figure notices the leader
  // during 'preparing' and a rumour is seeded -- gates one rumour per
  // scheme, not one per tick.
  witnessed?: boolean
}

export enum ActionType {
  MOVE = 'move',
  TALK = 'talk',
  WORK = 'work',
  REST = 'rest',
  ATTACK = 'attack',
  STEAL = 'steal',
  DESTROY = 'destroy',
  HELP = 'help',
  FLEE = 'flee',
  BUILD = 'build',
  GATHER = 'gather',
  EAT = 'eat',
  SLEEP = 'sleep',
  IDLE = 'idle',
  INVESTIGATE = 'investigate',
  INTERROGATE = 'interrogate',
  CALL_EXAMINER = 'call_examiner',
  CRY = 'cry',
  PRAY = 'pray',
  CONJURE = 'conjure',
  SUMMON = 'summon',
  RESURRECT = 'resurrect',
  HEAL = 'heal',
  BLESS = 'bless',
  CURSE = 'curse',
  RITUAL = 'ritual',
  PREACH = 'preach',
  INVITE_CULT = 'invite_cult',
  BUILD_SHRINE = 'build_shrine',
  BRIBE = 'bribe',
  CORRUPT = 'corrupt',
}

export enum EmotionalState {
  HAPPY = 'happy',
  NEUTRAL = 'neutral',
  SAD = 'sad',
  ANGRY = 'angry',
  AFRAID = 'afraid',
  EXCITED = 'excited',
  TIRED = 'tired',
  HUNGRY = 'hungry',
  PANICKED = 'panicked',
  GRIEVING = 'grieving',
  AMBIVALENT = 'ambivalent',
  DETERMINED = 'determined',
}

export enum RelationshipType {
  NEUTRAL = 'neutral',
  FRIEND = 'friend',
  ENEMY = 'enemy',
  ALLY = 'ally',
  ROMANTIC = 'romantic',
  FEAR = 'fear',
}

export interface AgentAction {
  action: string
  target?: string | null
  reasoning: string
  dialogue?: string
  emotionalState: string
  durationMinutes?: number
  justiceResponse?: 'gossip' | 'court' | 'vigilante'
}

export type DecisionTriggerType =
  | 'day_start'
  | 'task_complete'
  | 'interaction'
  | 'rumour'
  | 'world_event'
  | 'prophecy'
  | 'prophetic_task'
  | 'idle_recovery'
  | 'seek_cult_leader'

export interface DecisionTrigger {
  type: DecisionTriggerType
  description: string
  eventId?: string
  rumourId?: string
  targetAgentId?: string
  // task_complete only: the action of the block that just ended.
  completedAction?: string
  propheticTask?: import('@/ai/AIProvider').PropheticTask
  causationIds: string[]
}

export interface ScheduleBlock extends AgentAction {
  id: string
  startMinute: number
  durationMinutes: number
}

export interface DailySchedule {
  day: number
  blocks: ScheduleBlock[]
}

export interface AgentDebugDetails {
  schedule?: DailySchedule
  scheduleCursor: number
  activeAction?: AgentAction
  activeEndsAt?: number
  queuedTriggers: DecisionTrigger[]
  lastLLMQuery?: string
  lastLLMResponse?: string
}

export type LLMRequestStatus = 'idle' | 'pending' | 'sent' | 'retrying' | 'failed'

export interface RumourResponse {
  agentId: string
  action: string
  reasoning: string
  emotionalState: string
  timestamp: number
}

export interface RumourBelief {
  agentId: string
  stance: 'uncertain' | 'believer' | 'denier'
  confidence?: number
  extreme: boolean
  formedAt: number
  heardFromAgentId?: string
  seeded?: boolean
  authored?: boolean
  perceivedSource?: string
  // how their camp, cult or church leaned on this belief when they first heard it (see utils/RumourBias.ts)
  biasNote?: string
  selfTargeted?: boolean
  selfBeliefConsensusChecked?: boolean
  selfBeliefFromConsensus?: boolean
  justiceResponse?: 'gossip' | 'court' | 'vigilante'
  justiceActionQueued?: boolean
  justiceResponseExplicit?: boolean
}

export type RumourProvenanceKind =
  | 'event'
  | 'anonymous'
  | 'intuition'
  | 'dream'
  | 'divine'
  | 'mutation'

export interface RumourProvenance {
  kind: RumourProvenanceKind
  description: string
  deityName?: string
}

export type OmenTheme = 'sky' | 'harvest' | 'sickness' | 'death' | 'dream' | 'unseen' | 'old' | 'earth' | 'silence' | 'wonder'

// Something a villager has come to believe by themselves (see BeliefSystem).
export interface Creed {
  theme: OmenTheme
  power: string
  belief: string
  practice: string
  place: string
  cultName: string
  strength: number
  since: number
  rites: number
  sinceRite: number // omens of its theme since the last rite
  lastRiteDay: number
  lastConfided?: number
}

export interface DeityBelief {
  name: string
  confidence: number
  revelationCount: number
}

export interface AgentBeliefSystem {
  religiousStance: 'undecided' | 'believer' | 'nonbeliever' | 'atheist'
  faith: number
  deities: DeityBelief[]
}

export type CultRequestKind =
  | 'heal_member'
  | 'bless_member'
  | 'better_weather'
  | 'grow_influence'
  | 'leader_power'
  | 'punish_nonbeliever'

export interface CultRequest {
  id: string
  cultId: string
  requesterId: string
  kind: CultRequestKind
  description: string
  targetAgentId?: string
  createdAtMinute: number
  status: 'pending' | 'fulfilled' | 'expired'
  fulfilledAtMinute?: number
  fulfilledByEventId?: string
}

export interface ObsessionDeed {
  action: string
  target: string | null
  by: string // agent id: the leader or a follower
  words: string
  why: string
  object?: string // what a relic is: a diary, a carving
  status: 'waiting' | 'done' | 'failed'
  outcome?: string
  since?: number
  busyUntil?: number
  accepted?: boolean
  site?: string // a sacrifice is made somewhere private: the building they mean to take them to
  tried?: number // when they first sought a moment alone for it
}

export interface VoiceObsession {
  deityName: string
  firstHeardMinute: number
  lastHeardMinute: number
  words: string
  heardAt?: number[] // game minutes of the last hearings (the latest dozen)
  timesHeard: number
  longing: number // 0..100, grows with each silence
  conviction: string // what they believe will bring the voice back, in the model's own words
  deeds: ObsessionDeed[]
  history: { minute: number; conviction: string; tried: string[]; answered: boolean }[]
  reflectAfterMinute: number
  lastSacrificeDay?: number
  lastRelicDay?: number
  // what the silence has done to them; the model decides
  mood?: 'seeking' | 'despairing' | 'wrathful' | 'summoning'
  moodSince?: number
}

export interface CultAgenda {
  kind: 'power' | 'influence' | 'expansion' | 'purge_nonbelievers'
  description: string
  intensity: number
}

export type CourtVoteChoice = 'absolve' | 'exile' | 'execute'

export interface CourtVote {
  agentId: string
  choice: CourtVoteChoice
  statement: string
  reasoning: string
}

export interface PostVerdictStatement {
  agentId: string
  agentName: string
  statement: string
}

export interface PendingCourtCase {
  sessionId: string // the id the court will take, so the whole case reads as one story
  dueAt: number
  witnessIds: string[] // those who saw it; empty when it is hearsay only
  discredited: Record<string, { reason: string; byAgentId: string; atMinute: number }>
  attempts: number
  failures: number
  lastAttemptAt: number
}

export interface ResolutionCourtSession {
  id: string
  rumourId: string
  rumourIds: string[]
  accusedAgentId: string
  accusedName?: string
  participantIds: string[]
  status: 'gathering' | 'voting' | 'commenting' | 'resolved'
  startedAt: number
  gatheringDeadline: number
  gatheringStartedAtMs?: number
  lastGatheringRerouteAtMs?: number
  votes: CourtVote[]
  defenseStatement?: string
  outcomeStatement?: string
  postVerdictStatements?: PostVerdictStatement[]
  outcome?: 'absolved' | 'exiled' | 'executed'
  resolution?: string
}

export type PoliticalCampId = 'gentry' | 'commons'

// Who the villagers are, for the social life of a 1920s New England town (see utils/Society.ts).
export type Ancestry = 'yankee' | 'irish' | 'french_canadian' | 'italian' | 'black' | 'jewish' | 'native'
export type Orientation = 'straight' | 'same_sex' | 'both'
// What the villager holds to, 0..1: how much they disapprove of adultery and same-sex couples (propriety),
// and how much they distrust people of a different background (prejudice).
export interface SocialAttitudes {
  propriety: number
  prejudice: number
}
// What a romance rumour is about.
export interface RomanceFlags {
  adultery: boolean
  sameSex: boolean
  crossAncestry: boolean
}

export interface PoliticalCamp {
  id: PoliticalCampId
  name: string
  joinedAtMinute: number
}

export type PolicyVoteChoice = 'support' | 'oppose'

export interface PolicyVote {
  agentId: string
  choice: PolicyVoteChoice
  statement: string
  reasoning: string
}

export type PolicyEffect = 'wealth' | 'outlaw_cult' | 'outlaw_investigator' | 'outlaw_examiner' | 'propose_alderman' | 'narrative'

// How each political camp is expected to lean on a world-event vote.
export type CampStance = 'support' | 'oppose' | 'split'

export interface PolicyProposal {
  id: string
  question: string
  description: string
  targetJob: string
  wealthDelta: number
  effect?: PolicyEffect
  effectSummary?: string
  targetCultId?: string
  targetCultName?: string
  targetOutsiderAgentId?: string
  targetOutsiderName?: string
  targetLeaderAgentId?: string
  targetLeaderName?: string
  // World events (famine, drought...): see NarrativeSystem.
  narrativeEventId?: string
  narrativeStances?: { gentry: CampStance; commons: CampStance }
}

export interface PolicySession {
  id: string
  proposalId: string
  question: string
  description: string
  targetJob: string
  wealthDelta: number
  effect?: PolicyEffect
  effectSummary?: string
  targetCultId?: string
  targetCultName?: string
  targetOutsiderAgentId?: string
  targetOutsiderName?: string
  targetLeaderAgentId?: string
  targetLeaderName?: string
  convenerAgentId: string
  convenerName?: string
  participantIds: string[]
  status: 'gathering' | 'voting' | 'resolved'
  startedAt: number
  gatheringDeadline: number
  gatheringStartedAtMs?: number
  lastGatheringRerouteAtMs?: number
  votes: PolicyVote[]
  outcome?: 'passed' | 'rejected'
  resolution?: string
  beneficiaryAgentIds?: string[]
  outlawedAgentIds?: string[]
  narrativeEventId?: string
  narrativeStances?: { gentry: CampStance; commons: CampStance }
}

export type ForbiddenKnowledgeCategory =
  | 'simulation_awareness'
  | 'engineered_reset'
  | 'memory_impermanence'
  | 'cosmic_indifference'
  | 'ai_nature'
  | 'other'

export interface ForbiddenKnowledgeEntry {
  text: string
  category: ForbiddenKnowledgeCategory
  severity: number
  revealedAtMinute: number
  sourceRumourId?: string
}

// Only 'comprehended' agents branch beyond denial: whether a villager even
// grasps a reality-breaking revelation depends on their own personality, not
// just the content's severity (see ForbiddenKnowledgeRules.ts and
// AgentManager.applyExistentialWitnessReaction).
export type ExistentialReaction =
  | 'denial'
  | 'reinterpretation'
  | 'obsession'
  | 'nihilism'
  | 'revelation'
  | 'madness'

export interface ExistentialState {
  comprehended: boolean
  reaction: ExistentialReaction
  establishedAtMinute: number
  reasoning: string
  // Only set for 'reinterpretation': the existing belief frame (usually a
  // named deity) the villager recast the revelation through, e.g. "Dagon
  // governs even this."
  reinterpretationFrame?: string
}

export interface ObsessionState {
  since: number
  evidenceCount: number
  lastEvidenceAtMinute: number
  evidenceLog: string[]
}

export interface Rumour {
  id: string
  text: string
  origin: 'natural' | 'whisper' | 'invented' | 'mutated'
  groundTruth?: boolean
  courtEligible?: boolean
  // a leader's own talk of their cult's plans: told as a story, never an accusation to try anyone on
  notAccusation?: boolean
  // set when an inquiry has named someone: who stands accused, and who will not have it of them
  accusedAgentId?: string
  protectors?: string[]
  parentRumourId?: string
  // set when a villager bent the story to suit their loyalties rather than by chance
  spin?: { byAgentId: string; motive: string; mode: 'escalate' | 'soften' }
  // set on gossip about a couple, so loyalties and morals can judge it
  romance?: { aId: string; bId: string } & RomanceFlags
  provenance: RumourProvenance
  sourceAgentId?: string
  sourceEventId?: string
  createdAt: number
  credibility: number
  credibilitySourceIds: string[]
  relatedRumourIds: string[]
  heardBy: string[]
  pendingFirstShareBy: string[]
  transmissions: number
  responses: RumourResponse[]
  status: 'unverified' | 'investigating' | 'verified' | 'unsubstantiated' | 'resolved'
  resolvedAt?: number
  investigatedAt?: number
  investigatorIds: string[]
  findingHeardBy: string[]
  beliefs: RumourBelief[]
  finding?: string
  resolutionCourt?: ResolutionCourtSession
  // a court is not held at once: it waits so the village (and the accused's friends) can act on the case
  pendingCourt?: PendingCourtCase
  archived?: boolean
  archivedAt?: number
  timelineSummary?: string
}

export type StoryMomentKind = 'belief_formed' | 'belief_deepened' | 'belief_joined' | 'belief_abandoned' | 'sign' | 'clue_found' | 'never_known' | 'cult_formed' | 'prophet_appointed' | 'demon_created' | 'entity_killed_all' | 'entity_remains' | 'priest_corrupted' | 'cult_leader_corrupted' | 'church_corrupted' | 'flock_corrupted' | 'first_cultist_recruited' | 'believer_poached' | 'deity_ability_first_used' | 'land_corrupted' | 'eldritch_blight' | 'forbidden_relic_created' | 'deity_relic_created' | 'alderman_named' | 'investigator_called' | 'investigator_left' | 'investigator_closed' | 'investigator_successor' | 'investigator_party' | 'examiner_called' | 'investigator_killed' | 'examiner_killed' | 'only_cultists_survive' | 'cult_leader_sole_survivor' | 'cults_extinguished' | 'village_collapse' | 'cult_dissolved' | 'investigator_victory' | 'cult_fallen' | 'cult_scheme_relic_planted' | 'cult_scheme_influence_spread' | 'cult_obsession' | 'cults_allied' | 'cults_at_war' | 'relic_blessed' | 'world_event' | 'faction_plot' | 'murder_inquiry'
  | 'murder' | 'mob_killing' | 'cult_mob' | 'news_killing' | 'news_council' | 'news_verdict' | 'news_event' | 'news_arrival' | 'news_obituary' | 'news_tabloid' | 'news_notices' | 'news_digest'

export interface StoryMoment {
  id: string
  kind: StoryMomentKind
  title: string
  // LLM-generated, Lovecraft-inspired chronicle title, unique to this
  // specific moment. Empty until the narration finishes (or falls back to
  // `title` if generation fails). `title` itself stays the short, code-
  // supplied context label -- shown as a subtitle so a moment's origin
  // remains traceable for debugging even when the display title is prose.
  headline: string
  narrative: string
  status: 'pending' | 'ready' | 'failed' | 'sealed' // sealed: a secret, not shown until the village ends
  truth?: string // what a sealed entry really records
  createdAtMinute: number
  sourceEventId: string
  agentId?: string // the villager the entry is about, whose likeness its picture shows
  // The village paper: most entries are chronicle prose (the omniscient Lovecraftian narrator); the rest are
  // newspaper articles written in a house style from what the village publicly knows.
  format?: 'chronicle' | 'news' | 'tabloid' | 'obituary' | 'notices' | 'digest'
  deck?: string
  byline?: string
  pullQuote?: string
  edition?: number // the game day it ran
  // A picture rendered from the game's own scene for this story (3D view only): the LLM directs the
  // shot, the engine takes it. The image itself lives in ChronicleImages, keyed by the moment id.
  illustration?: {
    status: 'pending' | 'ready' | 'failed'
    caption: string
    reason?: string // why no picture was made, for a failed one
  }
}

// A camera shot of the village, as the engine will take it.
export interface IllustrationShot {
  subjectLabel: string
  x: number // tile coordinates of the point of interest
  z: number
  buildingId?: string
  size: number // radius of the subject in tiles (a building's footprint, or a person)
  agentIds: string[] // villagers to keep in frame
  portraitId?: string // the villager who is the subject: shown even if they are indoors
  elder?: string // the name of a power that shows on the plate, looming behind the scene
  framing: 'close-up' | 'medium' | 'wide'
  angle: 'low' | 'eye' | 'high'
  side: 'front' | 'left' | 'right' | 'back'
  time: 'dawn' | 'day' | 'dusk' | 'night' | 'now'
  weather: 'clear' | 'cloudy' | 'rain' | 'storm' | 'now'
  caption: string
}

export interface SimulationEvent {
  id: string
  timestamp: number
  type: string
  agentId: string
  actionType: ActionType
  targetId?: string
  outcome: string
  description: string
  causationIds: string[]
  worldStateDelta: Record<string, unknown>
  observers: string[]
}

export interface ConversationExchange {
  speakerId: string
  speakerName: string
  dialogue: string
  timestamp: number
}

export interface ConversationState {
  id: string
  participants: string[]
  exchanges: ConversationExchange[]
  topic: string
  createdAt: number
  lastActiveAt: number
  maxTurns: number
}

export interface AgentMemory {
  recent: SimulationEvent[]
  summary: string
}

export interface AgentRelationship {
  agentId: string
  type: RelationshipType
  strength: number
  lastInteraction: number
}

export interface AgentNeeds {
  hunger: number
  energy: number
  social: number
}

export interface PersonalityTraits {
  aggression: number
  friendliness: number
  curiosity: number
  caution: number
  ambition: number
  creativity: number
}

export interface InventoryItem {
  id: string
  name: string
  type: string
  quantity: number
  data: Record<string, unknown>
}

export interface AgentState {
  id: string
  name: string
  // 'male' | 'female'. Absent in older saves; see utils/Gender.
  gender?: 'male' | 'female'
  position: Vector2
  targetPosition?: Vector2
  personality: PersonalityTraits
  needs: AgentNeeds
  health: number
  maxHealth: number
  inventory: InventoryItem[]
  alive: boolean
  exiled?: {
    atMinute: number
    courtSessionId: string
    reason: string
  }
  currentBuilding?: string
  currentJob?: string
  homeId?: string
  outsider?: {
    kind: 'investigator' | 'examiner'
    enteredAtMinute: number
    calledByAgentId?: string
    // a successor: who they are to the investigator who died, and why they came
    relation?: string
    predecessorName?: string
    backstory?: string
    role?: string // in the final party: the Antiquarian, the Doctor of Medicine...
    // the death that brought them: murder until evidence or talk says cult (cultThread). byCult is what really
    // happened; linked once they have traced it there
    seeking?: { deadId: string; deadName: string; byCult?: string; cultThread?: boolean; linked?: boolean }
  }
  demon?: {
    createdAtMinute: number
    // how fully it arrived (see Summoning.ts); it leaves of its own accord at withdrawsAtMinute, if it has one
    tier?: string
    withdrawsAtMinute?: number
    // what holds it in the world: the cult that called it, how many of them, and whether its shrine stood
    anchor?: { cultId: string; members: number; shrine: boolean }
    lastCommand?: string
    commandedAtMinute?: number
  }
  investigatorPatrol?: {
    currentBuildingId?: string
    visitedBuildingIds: string[]
    // The Investigator's case against the cults (see OutsiderSystem.cultConflict).
    suspicion?: Record<string, number> // per villager, 0-100
    confirmedCultists?: string[]
    siteWatch?: Record<string, number> // minutes spent snooping near a cult site
    confirmedSites?: string[] // buildings confirmed as cult sites
    burnTargetId?: string // a confirmed site the Investigator has resolved to burn
    hunters?: string[] // cultists who have resolved to silence the Investigator
    suspicionLevel?: number // 0-100: how much of a case they have (the bar the player sees)
    deadline?: number // game minute at which, with nothing found, they give up and leave
    leaving?: boolean
    exit?: { x: number; y: number } // where they are walking out of the village
    leavingSince?: number
    deathsAtArrival?: number
    lastCultCheck?: number
    // Casework: what they know, who they have asked, and what they make of it. They start knowing only what the
    // Gazette has printed, and learn the rest by asking.
    suspectedSites?: string[] // buildings someone has pointed them at
    gazetteRead?: string[] // killings they have taken from the Gazette
    interviewed?: Record<string, number> // villager id -> game minute last questioned
    interview?: { ruse?: import('@/agent/systems/Deception').Ruse; targetId: string; stage: 'approach' | 'asked'; startedAt: number; askedAt?: number; question: string }
    assessing?: boolean
    casePause?: number
    nextTarget?: string // whom the model chose to ask next
    nextQuestion?: string
    notebook?: { minute: number; text: string; kind?: 'arrival' | 'note' | 'threat' | 'fire' | 'end' }[]
    // What has reached them, each item with where it came from. None of it is checked against the truth.
    evidence?: { minute: number; source: 'gazette' | 'testimony' | 'rumour' | 'observation'; from?: string; text: string }[]
    closedOn?: string // the villager whose removal made them think the matter settled
  }
  memory: AgentMemory
  relationships: AgentRelationship[]
  fears: string[]
  grudges: string[]
  alliances: string[]
  reputation: number
  wealth: number
  // set when an investigator has publicly named this villager; `truly` is for research figures only
  // on an Investigator: who has learned what of whom (see Strangers)
  acquaintance?: { toldName: string[]; toldRole: string[]; heard: string[]; recognised: string[]; knowsTrade: string[] }
  accusedByInvestigator?: { minute: number; by: string; truly: boolean }
  politicalCamp?: PoliticalCamp
  ancestry?: Ancestry
  orientation?: Orientation // private: only ever shown in the debug overlay
  attitudes?: SocialAttitudes
  marriedTo?: string
  // a courtship (public) or a secret attachment; an affair is a secret lover while married to someone else
  lover?: { partnerId: string; sinceMinute: number; secret: boolean; exposed?: boolean }
  beliefSystem: AgentBeliefSystem
  religiousStanceRevealed?: boolean
  cult?: {
    id: string
    name: string
    // An 'associate' is a temporary, bribed affiliation: it grants no
    // genuine belief and lapses the instant the associate casts one policy
    // vote (see AgentManager.recordPolicyVote).
    role: 'leader' | 'member' | 'founder' | 'associate'
    joinedAtMinute?: number
    recruitedByAgentId?: string
    joinMethod?: 'founded' | 'invitation' | 'preaching' | 'conversation' | 'bribery' | 'devotion'
  }
  // Set once a deity has spoken directly to this agent and left them a
  // believer: the agent will seek out that deity's cult leader on their own
  // and ask to join. This is a willing join, driven entirely by the agent's
  // own belief -- it bypasses the ordinary chance-based recruitment/
  // preaching conversion mechanics once the leader is reached.
  seekingCultJoin?: {
    cultId: string
    cultName: string
    deityName: string
    sinceMinute: number
  }
  // True when this agent is secretly the village's Prophet and true cult
  // leader while their public currentJob is deliberately left unchanged --
  // whatever their ordinary trade, it stays their cover, Innsmouth-style.
  // Any cult founder/leader (not only a Priest, not only the seeded Church
  // of Christ) goes secret this way; see prophetFormerJob below.
  secretProphet?: boolean
  omens?: Partial<Record<OmenTheme, { weight: number; seen: string[] }>>
  creed?: Creed
  halfMemory?: string // something from before the game that they cannot quite recall (see PastSystem)
  lastSightMinute?: number // when they last saw the Entity, so that one sight is not counted every minute
  // The mundane job this agent held immediately before becoming the
  // village's Prophet. Kept so that if they later found or take over a
  // cult in secret, their currentJob can be restored to this cover
  // identity instead of staying publicly labelled "Prophet".
  prophetFormerJob?: string
  cultConversionProgress?: Record<string, number>
  // A cult leader's currently in-flight covert scheme, if any -- see
  // CultScheme. Only ever set on agents with a cult leader/founder role.
  activeCultScheme?: CultScheme
  // Set once the voice of a god has spoken or whispered to them; it grips them while they lead a cult.
  voiceObsession?: VoiceObsession
  // The mark a god's notice has left on a cult leader's sanity, applied once.
  godTouched?: boolean
  // A relic has convinced them: they hold to the cult as if they had heard the voice themselves.
  bloodPaidAt?: number // when their cult last gave a life: a summoning soon after does not wait to be called
  devoted?: boolean // a cultist whose sanity ran out: given wholly to the cult
  relicResolve?: boolean
  // Rolling history of this leader's past schemes (resolved or rejected),
  // most recent last, capped at 5. Used for narration/anti-repeat context
  // only, never re-read mechanically.
  cultSchemeHistory?: CultScheme[]
  blessing?: {
    sourceAgentId: string
    sourceCultId?: string
    abilityMultiplier: number
    expiresAtMinute: number
  }
  // The result of the d10 roll made when a villager saw the Entity (see MadnessSystem).
  madness?: {
    kind: 'amnesia' | 'catatonia' | 'hysteria' | 'terror' | 'mania' | 'paranoia' | 'homicidal' | 'frenzy' | 'despair' | 'delusion'
    roll: number
    label: string
    sinceMinute: number
  }
  permanentInsanity?: {
    causedAtMinute: number
    source: 'divine_manifestation' | 'demon_manifestation' | 'forbidden_knowledge' | 'forbidden_relic'
    reason: string
  }
  // A bias or nightmare either planted by the player while this agent slept
  // (ReligionSystem.plantDream) or arising on its own from the town's
  // ambient corruption (ScheduleSystem's spontaneous nightmare roll, cult-
  // unaligned agents only). Cleared the next time the agent falls asleep
  // (see ScheduleSystem), so it colors roughly one waking day of behaviour
  // and conversation before fading.
  dream?: {
    plantedBy: 'player' | 'spontaneous'
    deityName?: string
    biasText: string
    isNightmare: boolean
    plantedAtMinute: number
  }
  // The Wrong Mind (a Yith-style world event): another mind is wearing this villager for a few days.
  // Everything needed to give them back afterwards is kept here.
  displaced?: {
    sinceMinute: number
    untilDay: number
    originalJob: string | undefined
    originalPersonality: { curiosity: number; caution: number; friendliness: number }
    originalRelationships: AgentRelationship[]
  }
  // The Tide's Bargain (a Dagon-style pact): the slow change into something of the deep. Permanent.
  transformation?: {
    stage: 1 | 2 | 3
    sinceMinute: number
    stageSinceMinute: number
  }
  // Bumped whenever a villager is moved by something other than walking, so the 3D view snaps to the new place.
  warpCount?: number
  lastDeath?: {
    witnessIds: string[]
    room?: string // the closed building it happened in, if it did
    nearby?: string[] // out of doors beside that building at the time: they saw nothing, but they were there
    courtSessionId?: string
    executeVoterIds?: string[]
  }
  sanity: number
  lastSuicideCheckMinute?: number
  forbiddenKnowledge?: ForbiddenKnowledgeEntry[]
  existentialState?: ExistentialState
  obsession?: ObsessionState
  cultRequests?: CultRequest[]
  cultAgendas?: CultAgenda[]
  leaderGifts?: string[] // gifts bestowed on a cult leader (simulation mode); in entity mode the upgrade tree grants them
  giftPetition?: { gift: string; atMinute: number }
  giftTouched?: Record<string, number> // by villager id: last minute this leader read or pushed them
  cultDesperation?: {
    reason: string
    feltForsakenAtMinute: number
    lastConsideredMinute: number
  }
  formerCults?: Array<{
    id: string
    name: string
    leftAtMinute: number
  }>
  cultEnemies?: Array<{
    cultId: string
    cultName: string
    markedAtMinute: number
  }>
  antiCultGroup?: {
    id: string
    name: string
    opposedCultId: string
    opposedCultName: string
    founderId: string
    role: 'leader' | 'member'
    joinedAtMinute: number
  }
  cultDefectionLastCheckMinute?: number
  knownCultGroups?: Array<{
    cultId: string
    cultName: string
    discoveredAtMinute: number
  }>
  alderman?: {
    cultId: string
    cultName: string
    sinceMinute: number
    policySessionId: string
  }
  secretAffiliationKnowledge?: Array<{
    agentId: string
    affiliation: 'cult' | 'anti_cult'
    groupId: string
    groupName: string
    discoveredAtMinute: number
  }>
  emotionalState: EmotionalState
  lastActionTime: number
  path: Vector2[]
  pathIndex: number
  activeConversationId: string | null
  lastReasoning: string
}

export interface CameraState {
  position: Vector2
  zoom: number
  targetId?: string
  minZoom: number
  maxZoom: number
}

export interface SimulationConfig {
  tickRate: number
  mapWidth: number
  mapHeight: number
  tileSize: number
  agentCount: number
  llmEndpoint: string
  llmModel: string
  conversationChanceMultiplier: number
  rumourPropagationMultiplier: number
  inventedRumourProbability: number
  rumourExtremeBeliefProbability: number
  memoryBufferSize: number
}

export interface DayNightCycle {
  hour: number
  minute: number
  day: number
  isDaytime: boolean
  brightness: number
}
