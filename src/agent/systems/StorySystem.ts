import { Agent } from '@/agent/Agent'
import { isCosmicCult } from './Endings'
import { OUTWARD_SIGN, SEALED_KINDS, peopleLine, redact, unlearnedNames } from './Witness'
import { ActionType, BuildingType, IllustrationShot, StoryMoment, StoryMomentKind } from '@/types'
import { ArticleFormat, ShotDirection } from '@/ai/AIProvider'
import { chronicleImages } from '@/rendering/ChronicleImages'
import { ShotCandidates, SystemDeps } from './SystemDeps'
import { llmLog, VILLAGE } from '@/monitor/llmLog'

export interface StoryState {
  storyMoments: StoryMoment[]
  storyMomentCounter: number
  firstCultRecruitNarratedCultIds: Set<string>
  firstBelieverPoachedNarratedCultIds: Set<string>
  firstDeityAbilityNarratedKinds: Set<string>
  onlyCultistsSurviveNarrated: boolean
  cultLeaderSoleSurvivorNarrated: boolean
  cultsHaveExistedInGame: boolean
  cultsExtinguishedNarrated: boolean
  // the cults last seen with someone living in them, so that the end of each one can be told
  livingCults: Map<string, { name: string; memberIds: string[] }>
  pendingStoryMomentNarrations: number
  storyMomentNarrationChain: Promise<void>
}

export function createStoryState(): StoryState {
  return {
    storyMoments: [],
    storyMomentCounter: 0,
    firstCultRecruitNarratedCultIds: new Set(),
    firstBelieverPoachedNarratedCultIds: new Set(),
    firstDeityAbilityNarratedKinds: new Set(),
    onlyCultistsSurviveNarrated: false,
    cultLeaderSoleSurvivorNarrated: false,
    cultsHaveExistedInGame: false,
    cultsExtinguishedNarrated: false,
    livingCults: new Map(),
    pendingStoryMomentNarrations: 0,
    storyMomentNarrationChain: Promise.resolve(),
  }
}

// Stories about a place, a whole congregation or the village at large: their pictures are not portraits.
// An obituary's subject is gone, and must not be pictured as whoever else its headline names.
const PLACE_STORIES = new Set<StoryMomentKind>(['church_corrupted', 'flock_corrupted', 'land_corrupted', 'eldritch_blight', 'cults_extinguished', 'cult_fallen', 'only_cultists_survive', 'entity_killed_all', 'entity_remains', 'world_event', 'news_council', 'news_event', 'news_obituary', 'news_notices', 'news_digest', 'never_known'])

// Chronicle stories in which something may show on the plate. The paper never does: it prints only what
// the village can see.
const ELDER_STORIES = new Set<StoryMomentKind>(['cult_formed', 'prophet_appointed', 'priest_corrupted', 'cult_leader_corrupted', 'church_corrupted', 'flock_corrupted', 'first_cultist_recruited', 'believer_poached', 'deity_ability_first_used', 'land_corrupted', 'eldritch_blight', 'forbidden_relic_created', 'deity_relic_created', 'cult_leader_sole_survivor', 'only_cultists_survive', 'entity_killed_all', 'entity_remains'])
const ELDER_NAMES = ['The Watcher', 'The Lantern', 'The River Spirit', 'The Quiet Voice', 'The Sky Keeper', 'Cthulhu']
// the village's dealings with the sea, and the night it all dreamed together
const CTHULHU_EVENTS = /\b(sea|tide|dream\w*|deep)\b/i
const CHURCH_GOD = /^(the )?(god|lord|christ|jesus|holy)\b/i

// Story/narration: queues an LLM narration for a key story moment (a cult
// forming, a prophet's birth, a demon's first ritual) and tracks which
// "narrate only the first time" beats have already fired.
export class StorySystem {
  constructor(private deps: SystemDeps, public readonly state: StoryState) {}

  public hasPendingNarrations(): boolean {
    return this.state.pendingStoryMomentNarrations > 0
  }

  public getStoryMoments(): StoryMoment[] {
    return this.state.storyMoments
  }

  // Saves: everything the chronicle and the village paper have written so far, plus the "narrate once"
  // flags, so a reloaded village carries its story with it and does not narrate the same beat again.
  public exportState(): Record<string, unknown> {
    const s = this.state
    return {
      storyMoments: s.storyMoments,
      storyMomentCounter: s.storyMomentCounter,
      firstCultRecruitNarratedCultIds: Array.from(s.firstCultRecruitNarratedCultIds),
      firstBelieverPoachedNarratedCultIds: Array.from(s.firstBelieverPoachedNarratedCultIds),
      firstDeityAbilityNarratedKinds: Array.from(s.firstDeityAbilityNarratedKinds),
      onlyCultistsSurviveNarrated: s.onlyCultistsSurviveNarrated,
      cultLeaderSoleSurvivorNarrated: s.cultLeaderSoleSurvivorNarrated,
      cultsHaveExistedInGame: s.cultsHaveExistedInGame,
      cultsExtinguishedNarrated: s.cultsExtinguishedNarrated,
      livingCults: Array.from(s.livingCults.entries()),
      // what an unfinished entry still needs in order to be written after a reload
      facts: Array.from(this.facts.entries()).filter(([id]) => s.storyMoments.some((m) => m.id === id && m.status === 'pending')),
    }
  }

  public importState(saved: any): void {
    if (!saved) return
    const s = this.state
    s.storyMoments = Array.isArray(saved.storyMoments) ? saved.storyMoments : []
    s.storyMomentCounter = saved.storyMomentCounter ?? s.storyMoments.length
    s.firstCultRecruitNarratedCultIds = new Set(saved.firstCultRecruitNarratedCultIds ?? [])
    s.firstBelieverPoachedNarratedCultIds = new Set(saved.firstBelieverPoachedNarratedCultIds ?? [])
    s.firstDeityAbilityNarratedKinds = new Set(saved.firstDeityAbilityNarratedKinds ?? [])
    s.onlyCultistsSurviveNarrated = saved.onlyCultistsSurviveNarrated ?? false
    s.cultLeaderSoleSurvivorNarrated = saved.cultLeaderSoleSurvivorNarrated ?? false
    s.cultsHaveExistedInGame = saved.cultsHaveExistedInGame ?? false
    s.cultsExtinguishedNarrated = saved.cultsExtinguishedNarrated ?? false
    s.livingCults = new Map(saved.livingCults ?? [])
    this.facts = new Map(saved.facts ?? [])
  }

  // Entries that were still being written when the village was saved lost their request with the page:
  // write them again (in order), and let a picture that was mid-exposure be retried by hand.
  public resumeUnfinished(): void {
    for (const moment of this.state.storyMoments) {
      if (moment.illustration?.status === 'pending' && moment.status === 'ready') {
        moment.illustration = { status: 'failed', caption: moment.illustration.caption, reason: 'interrupted by a reload' }
      }
      if (moment.status !== 'pending') continue
      const saved = this.facts.get(moment.id)
      const facts = saved?.facts ?? moment.title
      const agentId = saved?.agentId ?? 'world'
      if (moment.format && moment.format !== 'chronicle') {
        this.pendingArticles++
        this.articleChain = this.articleChain.then(() => this.writeArticle(moment, facts, agentId)).finally(() => { this.pendingArticles-- })
      } else {
        this.state.storyMomentNarrationChain = this.state.storyMomentNarrationChain.then(
          () => this.generateStoryMomentNarration(moment, facts, agentId)
        )
      }
    }
  }

  // True while any chronicle entry or article is still waiting to be written.
  public hasPendingEntries(): boolean {
    return this.state.storyMoments.some((m) => m.status === 'pending')
  }

  // Queues an LLM narration for a key story moment (a cult forming, a
  // prophet's birth, a demon's first ritual), without blocking the triggering
  // event. If the model cannot write it, the bare facts go in instead.
  private facts = new Map<string, { facts: string; agentId: string }>()

  public queueStoryMoment(kind: StoryMomentKind, title: string, facts: string, agentId: string, sourceEventId: string): void {
    // a secret is put away as it is; the village may notice only its outward sign
    if (SEALED_KINDS.has(kind) || (kind === 'cult_fallen' && this.secrets().cults.some((name) => facts.includes(name)))) {
      this.seal(kind, facts, agentId, sourceEventId)
      return
    }
    const moment: StoryMoment = {
      // Includes a timestamp, not just the per-session counter: the counter
      // alone would restart at 1 on every page reload, while the panel's
      // "already acknowledged" set persists in localStorage across reloads
      // -- a fresh moment could otherwise collide with an id acknowledged in
      // an earlier session and get silently suppressed.
      id: `story_${Date.now()}_${++this.state.storyMomentCounter}`,
      kind,
      title,
      headline: '',
      narrative: '',
      status: 'pending',
      createdAtMinute: this.deps.getAbsoluteMinute(),
      sourceEventId,
      agentId,
    }
    this.state.storyMoments.push(moment)
    this.facts.set(moment.id, { facts, agentId })
    this.logStoryMomentEvent(moment, agentId, 'triggered', `Story moment triggered: ${kind} (${title}).`)
    // Chained rather than fired concurrently: story moments are often queued
    // several at once from a single trigger (e.g. a Priest's corruption also
    // corrupting the church and its whole flock in the same tick). Racing
    // them all against the same shared LLM slot meant later moments could
    // lose the race and time out even when the slot was, overall, free often
    // enough to serve them one at a time. Chaining guarantees each one gets
    // its own full wait window in strict trigger order.
    this.state.storyMomentNarrationChain = this.state.storyMomentNarrationChain.then(
      () => this.generateStoryMomentNarration(moment, facts, agentId)
    )
  }

  private secrets() {
    return unlearnedNames(this.deps.getAgents(), this.deps.rumours.values())
  }

  private seal(kind: StoryMomentKind, facts: string, agentId: string, sourceEventId: string): void {
    this.state.storyMoments.push({
      id: `story_${Date.now()}_${++this.state.storyMomentCounter}`,
      kind, title: 'Sealed', headline: '', narrative: '', truth: facts, status: 'sealed',
      createdAtMinute: this.deps.getAbsoluteMinute(), sourceEventId, agentId,
    })
    const agent = this.deps.getAgents().find((a) => a.state.id === agentId)
    const sign = OUTWARD_SIGN[kind]
    if (sign && agent) this.queueStoryMoment('sign', 'Something Noticed', sign(agent.state.name), agentId, sourceEventId)
  }

  // At the end the seals are broken: the old secret, then each hidden turn in the order it happened.
  public revealAll(past: string): void {
    const hidden = this.state.storyMoments.filter((m) => m.status === 'sealed' && m.truth)
    if (this.state.storyMoments.some((m) => m.kind === 'never_known') || (!past && hidden.length === 0)) return
    const turns = hidden.map((m) => `Day ${Math.floor(m.createdAtMinute / 1440) + 1}. ${m.truth}`)
    this.state.storyMoments.push({
      id: `story_${Date.now()}_${++this.state.storyMomentCounter}`,
      kind: 'never_known', title: 'What Was Never Known', headline: 'What Was Never Known',
      narrative: [past, ...turns].filter(Boolean).join('\n\n'), status: 'ready',
      createdAtMinute: this.deps.getAbsoluteMinute(), sourceEventId: '',
    })
  }

  // Emits a debug-visible event for every stage of a story moment's life
  // (triggered / ready / failed) so narration issues show up in the Events
  // tab instead of only the browser console.
  private logStoryMomentEvent(moment: StoryMoment, agentId: string, outcome: string, description: string): void {
    console.log(`[StoryMoment:${outcome}] ${description}`)
    this.deps.eventBus.emit({
      type: 'story_moment',
      agentId,
      actionType: ActionType.IDLE,
      outcome,
      description,
      causationIds: [moment.sourceEventId],
      worldStateDelta: { momentId: moment.id, kind: moment.kind, title: moment.title, status: moment.status },
      observers: [],
    })
  }

  // Narrates only the very first villager a cult leader wins over -- later
  // recruits are common enough not to warrant their own popup.
  public queueFirstCultRecruitMoment(leader: Agent, cultId: string, cultName: string, recruit: Agent, sourceEventId: string): void {
    if (this.state.firstCultRecruitNarratedCultIds.has(cultId)) return
    this.state.firstCultRecruitNarratedCultIds.add(cultId)
    this.queueStoryMoment(
      'first_cultist_recruited',
      cultName,
      `${leader.state.name}, leader of "${cultName}", won their first true convert: ${recruit.state.name} pledged themselves to the cult.`,
      leader.state.id,
      sourceEventId
    )
  }

  // Narrates only the first time a given cult successfully poaches a
  // believer away from an existing faith (rather than converting an
  // unaffiliated villager) -- a distinct beat of apostasy and betrayal,
  // not a stranger's first awakening.
  public queueBelieverPoachedMoment(
    recruiter: Agent,
    cultId: string,
    cultName: string,
    convert: Agent,
    formerCultName: string,
    sourceEventId: string
  ): void {
    if (this.state.firstBelieverPoachedNarratedCultIds.has(cultId)) return
    this.state.firstBelieverPoachedNarratedCultIds.add(cultId)
    this.queueStoryMoment(
      'believer_poached',
      cultName,
      `${convert.state.name}, once devoted to "${formerCultName}", renounced that faith and pledged themselves instead to "${cultName}" at ${recruiter.state.name}'s urging.`,
      convert.state.id,
      sourceEventId
    )
  }

  // Narrates only the very first time each distinct deity ability (bless,
  // heal, smite, resurrect, manifest, weather, converse) is ever invoked in
  // the village -- later uses of an already-witnessed power don't repeat it.
  public queueFirstDeityAbilityMoment(ability: string, facts: string, agentId: string, sourceEventId: string): void {
    if (this.state.firstDeityAbilityNarratedKinds.has(ability)) return
    this.state.firstDeityAbilityNarratedKinds.add(ability)
    const label = ability.charAt(0).toUpperCase() + ability.slice(1)
    this.queueStoryMoment('deity_ability_first_used', label, facts, agentId, sourceEventId)
  }

  // Checked every tick rather than off a single death/exile event: an
  // agent can stop being alive through many separate paths (combat,
  // starvation, suicide, execution, exile, sacrifice), and re-deriving the
  // village's current survivor composition here is simpler and more
  // reliable than threading this check through every one of those sites.
  // Each of the two beats below narrates only once per game, same as the
  // other "first time" story moments.
  // How long every living villager has belonged to a cult. A village that has only just been swept into one belief
  // after something frightening is not yet a village that has been taken; cults come and go in days.
  private allCultSince: number | null = null
  private static readonly ALL_CULT_HOLD = 2 * 24 * 60

  // Set by the manager: true while the assembly has yet to vote on naming the cult's leader Alderman.
  public aldermanVotePending: () => boolean = () => false
  // True while two or more cults share a village with nobody outside them and have yet to ally or fall out.
  public rivalryPending: () => boolean = () => false
  private static readonly ALDERMAN_WAIT = 3 * 24 * 60

  public checkSurvivorComposition(agents: Agent[], now = 0): void {
    if (this.state.onlyCultistsSurviveNarrated && this.state.cultLeaderSoleSurvivorNarrated) return
    // residents only (visitors and the Entity are not the village), and only cosmic cults count: the Church of Christ is not one
    const living = agents.filter((agent) => agent.state.alive && !agent.state.demon && !agent.state.outsider)
    if (living.length === 0) return
    if (!living.every((agent) => isCosmicCult(agent.state.cult))) { this.allCultSince = null; return }

    if (living.length === 1) {
      const survivor = living[0]
      const role = survivor.state.cult?.role
      if (role === 'leader' || role === 'founder') {
        this.queueCultLeaderSoleSurvivorMoment(survivor)
        return
      }
    }
    this.allCultSince ??= now
    if (now - this.allCultSince < StorySystem.ALL_CULT_HOLD) return
    if (this.rivalryPending()) return
    // the village is not yet "the village that remains" while its assembly has yet to be asked to name the leader
    if (this.aldermanVotePending() && now - this.allCultSince < StorySystem.ALL_CULT_HOLD + StorySystem.ALDERMAN_WAIT) return
    this.queueOnlyCultistsSurviveMoment(living)
  }

  // Narrates only once: the moment every remaining villager belongs to a
  // cult, with no unconverted soul left alive to notice.
  private queueOnlyCultistsSurviveMoment(survivors: Agent[]): void {
    if (this.state.onlyCultistsSurviveNarrated) return
    this.state.onlyCultistsSurviveNarrated = true
    const names = survivors.map((agent) => agent.state.name).join(', ')
    this.queueStoryMoment(
      'only_cultists_survive',
      'The Village That Remains',
      `Every villager still alive is now a member of a cult -- the survivors are: ${names}. No unconverted soul remains in the village. The village was left to the cult by loss: so many had died or been driven out that only the converted remained.`,
      survivors[0].state.id,
      ''
    )
  }

  // Narrates only once: the cult's leader left as the very last living
  // soul in the village.
  private queueCultLeaderSoleSurvivorMoment(survivor: Agent): void {
    if (this.state.cultLeaderSoleSurvivorNarrated) return
    this.state.cultLeaderSoleSurvivorNarrated = true
    const cultName = survivor.state.cult?.name ?? 'their cult'
    this.queueStoryMoment(
      'cult_leader_sole_survivor',
      cultName,
      `${survivor.state.name}, leader of "${cultName}", is now the only living soul left in the village. Every other villager is dead, exiled, or otherwise gone.`,
      survivor.state.id,
      ''
    )
  }

  // Tells the end of each cult as it happens. Like the checks around it, this compares the village as it
  // stands now rather than hooking every way a member can die, be driven out or walk away.
  public checkFallenCults(agents: Agent[]): void {
    const living = new Map<string, { name: string; memberIds: string[] }>()
    for (const agent of agents) {
      const cult = agent.state.cult
      if (!agent.state.alive || !cult) continue
      // starting from everyone seen in it before, so that those lost earlier are still accounted for
      const entry = living.get(cult.id) ?? { name: cult.name, memberIds: [...(this.state.livingCults.get(cult.id)?.memberIds ?? [])] }
      entry.name = cult.name
      if (!entry.memberIds.includes(agent.state.id)) entry.memberIds.push(agent.state.id)
      living.set(cult.id, entry)
    }
    for (const [cultId, cult] of this.state.livingCults) {
      if (living.has(cultId)) continue
      const members = cult.memberIds
        .map((id) => agents.find((agent) => agent.state.id === id))
        .filter((agent): agent is Agent => Boolean(agent))
      if (members.length === 0) continue
      this.queueStoryMoment(
        'cult_fallen',
        `The end of ${cult.name}`,
        `"${cult.name}" has no living member left. ${members.map((member) => this.fateOf(member, agents)).join(' ')}`,
        members[0].state.id,
        ''
      )
    }
    this.state.livingCults = living
  }

  private fateOf(member: Agent, agents: Agent[]): string {
    const { id, name, alive, exiled } = member.state
    if (alive) return `${name} has forsaken it.`
    if (exiled) return `${name} was driven from the village.`
    const death = [...this.deps.eventBus.getHistory()].reverse().find((event) =>
      (event.type === 'death' && event.agentId === id) || (event.outcome === 'death' && event.targetId === id))
    const how = death?.description.replace(/agent_\d+/g, (other) => agents.find((a) => a.state.id === other)?.state.name ?? 'someone')
    return how ? `${name} is dead (${how.replace(/\.$/, '')}).` : `${name} is dead.`
  }

  // Checked every tick, same as checkSurvivorComposition: cult membership
  // (and its clean-up on the last member's death/exile) happens across many
  // scattered sites, so re-deriving "does any cult still exist" here is
  // simpler than threading a call through each of them. Only fires once a
  // cult has actually existed in this game, so a fresh village with no
  // cults yet doesn't immediately narrate its own absence.
  public checkCultExtinction(agents: Agent[]): void {
    if (this.state.cultsExtinguishedNarrated) return
    const anyCultExists = agents.some((agent) => !!agent.state.cult)
    if (anyCultExists) {
      this.state.cultsHaveExistedInGame = true
      return
    }
    if (!this.state.cultsHaveExistedInGame) return
    this.state.cultsExtinguishedNarrated = true
    this.queueStoryMoment(
      'cults_extinguished',
      'The Last Cult Falls',
      'Every cult that ever rose in the village -- and every leader who ever led one -- is now gone. No cult and no cult leader remains anywhere in the village.',
      agents[0]?.state.id ?? 'world',
      ''
    )
  }

  // Waits for the shared LLM request slot to free up rather than giving up
  // immediately: story moments are often queued back-to-back (e.g. a
  // Priest's secret acceptance immediately followed by their church's
  // corruption), and the first would otherwise permanently steal the slot
  // out from under the second. While this is waiting, pendingStoryMomentNarrations
  // stays above zero, so every other soft-yield LLM call site (court
  // statements, policy votes, daily plans, prophetic claims, ordinary
  // decisions) backs off and lets the freed slot go to the narration first --
  // a key story moment takes priority over routine agent activity. This is
  // only a grace period, not a hard cutoff: the caller doesn't give up when
  // it elapses, it proceeds without the slot (see generateStoryMomentNarration).
  private async waitForLLMSlot(maxWaitMs = 20000): Promise<boolean> {
    const start = Date.now()
    while (this.deps.isLLMRequestInFlight()) {
      if (Date.now() - start >= maxWaitMs) return false
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return true
  }

  private async generateStoryMomentNarration(moment: StoryMoment, facts: string, agentId: string): Promise<void> {
    if (!this.deps.aiProvider?.isAvailable()) {
      this.recordPlainMoment(moment, facts)
      this.logStoryMomentEvent(moment, agentId, 'failed', `Story moment narration skipped: ${moment.kind} (${moment.title}) -- no AI provider available.`)
      return
    }
    this.state.pendingStoryMomentNarrations++
    let gotSlot = await this.waitForLLMSlot()
    this.state.pendingStoryMomentNarrations--
    // A story moment must eventually narrate rather than silently drop: an
    // ordinary request can legitimately run for many minutes against a slow
    // local model (see the 1800000ms provider timeout in SimulationManager),
    // so no bounded wait can be trusted to outlast whatever's already in
    // flight. Rather than give up, fire the narration anyway once the wait
    // is exhausted -- it briefly runs alongside whatever's blocking instead
    // of behind it. gotSlot tracks whether we actually own the mutex, so we
    // only flip llmRequestInFlight when we're the one who set it.
    if (!gotSlot) {
      this.logStoryMomentEvent(moment, agentId, 'delayed', `Story moment narration proceeding without a free LLM slot: ${moment.kind} (${moment.title}) -- an unusually long request is still in flight.`)
    }
    if (gotSlot) this.deps.setLLMRequestInFlight(true)
    try {
      const secrets = this.secrets()
      const seen = redact(facts, secrets)
      const prompt = this.deps.promptBuilder.buildKeyMomentNarrationPrompt(moment.kind, seen, peopleLine(seen, this.deps.getAgents()))
      const result = await this.deps.runLLMRequestWithRetry(
        agentId,
        'story moment narration',
        () => this.deps.aiProvider!.narrateKeyMoment(prompt),
        4
      )
      moment.narrative = redact(result.narrative, secrets)
      // Falls back to the plain context label when the model omits a title:
      // the narration itself is the load-bearing part of the moment, so a
      // missing headline shouldn't fail the whole thing.
      moment.headline = redact(result.title || moment.title, secrets)
      moment.status = 'ready'
      const preview = moment.narrative.length > 120 ? `${moment.narrative.slice(0, 120)}...` : moment.narrative
      this.logStoryMomentEvent(moment, agentId, 'ready', `Story moment narrated: ${moment.kind} (${moment.title}) -- headline "${moment.headline}" -- "${preview}"`)
      // the entry is already readable; its picture follows (the chain keeps the LLM requests in order)
      if (gotSlot) { this.deps.setLLMRequestInFlight(false); gotSlot = false }
      await this.illustrate(moment, facts, agentId)
    } catch (error) {
      if (!this.deps.isAgentRefreshCancellation(error)) {
        console.warn('[AgentManager] Story moment narration failed.', error)
      }
      // a failure after the prose arrived (the picture) must not overwrite it
      if (moment.status === 'pending') {
        this.recordPlainMoment(moment, facts)
        llmLog.fallback(VILLAGE, 'chronicle entry')
      }
      const reason = error instanceof Error ? error.message : String(error)
      this.logStoryMomentEvent(moment, agentId, 'failed', `Story moment narration failed: ${moment.kind} (${moment.title}) -- ${reason}`)
    } finally {
      if (gotSlot) this.deps.setLLMRequestInFlight(false)
    }
  }

  // A turn of events is never left out of the chronicle: the panel shows only finished entries, so an
  // entry the model could not write is finished with the facts themselves.
  private recordPlainMoment(moment: StoryMoment, facts: string): void {
    const secrets = this.secrets()
    moment.headline = redact(moment.title, secrets)
    moment.narrative = redact(facts, secrets)
    moment.status = 'ready'
    chronicleImages.announce(moment.id)
  }

  // ---- the picture for a story --------------------------------------------------------------
  // After a story is narrated, the model acts as picture editor: it picks what to photograph (from
  // the buildings and villagers that actually exist), the angle, the hour, the weather and the caption.
  // The 3D engine then takes the photograph, and it is developed into a period plate.

  private async illustrate(moment: StoryMoment, facts: string, agentId: string): Promise<void> {
    const illustrator = this.deps.getIllustrator()
    if (!illustrator) return // 2D view: nothing to photograph with (a story told then has no picture; see retryIllustration)
    moment.illustration = { status: 'pending', caption: '' }
    chronicleImages.announce(moment.id)
    try {
      const candidates = this.deps.getShotCandidates()
      let direction: ShotDirection | null = null
      if (this.deps.aiProvider?.isAvailable()) {
        // A short request that must not hold the exclusive LLM slot: while that is held no villager can
        // start a new plan or decision, so everyone who finishes a task stands still until it is released.
        // It is also filed under its own name, not the story's villager, so that villager's own pending
        // request is left alone.
        try {
          const prompt = this.buildShotPrompt(moment, facts, candidates)
          direction = await this.deps.runLLMRequestWithRetry('chronicle', 'story illustration', () => this.deps.aiProvider!.directIllustration(prompt), 2)
        } catch (error) {
          if (!this.deps.isAgentRefreshCancellation(error)) console.warn('[StorySystem] The picture editor failed; using a default shot.', error)
          llmLog.fallback(VILLAGE, 'picture direction')
        }
      }
      const shot = this.resolveShot(direction, candidates, moment, agentId)
      // a missed shot is tried again a couple of times (a busy or hidden renderer can fail one)
      let image: string | null = null
      for (let attempt = 0; attempt < 3 && !image; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 4000))
        image = await illustrator(shot)
      }
      if (!image) throw new Error('the renderer could not take the picture after three tries')
      chronicleImages.put(moment.id, image)
      moment.illustration = { status: 'ready', caption: redact(shot.caption, this.secrets()) }
      this.logStoryMomentEvent(moment, agentId, 'illustrated', `Story moment illustrated: ${moment.kind} (${moment.title}) -- ${shot.subjectLabel}, ${shot.framing}, ${shot.angle}, ${shot.time} -- "${shot.caption}"`)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      moment.illustration = { status: 'failed', caption: '', reason }
      this.logStoryMomentEvent(moment, agentId, 'illustration_failed', `Story moment picture failed: ${moment.kind} (${moment.title}) -- ${reason}`)
    }
    chronicleImages.announce(moment.id)
  }

  // ---- the village paper --------------------------------------------------------------------
  // Dramatic turns are told by the chronicle (the omniscient, Lovecraftian voice). What the village itself
  // knows, and would print, goes in the newspaper: news reports, obituaries, a daily column of notices, and
  // tabloid pieces for rumours that have gone round everyone. Each is written by the model in its house style,
  // or from a plain template when the model is not available.

  private articleChain: Promise<void> = Promise.resolve()
  private pendingArticles = 0

  public queueArticle(
    format: ArticleFormat,
    kind: StoryMomentKind,
    title: string,
    facts: string,
    agentId: string,
    sourceEventId: string
  ): void {
    // keep the desk from falling behind a slow model: when it is, the least important pieces are dropped
    if (this.pendingArticles >= 6 && (format === 'tabloid' || format === 'notices')) return
    if (this.pendingArticles >= 12) return
    const minute = this.deps.getAbsoluteMinute()
    const moment: StoryMoment = {
      id: `story_${Date.now()}_${++this.state.storyMomentCounter}`,
      kind,
      title,
      headline: '',
      narrative: '',
      status: 'pending',
      createdAtMinute: minute,
      sourceEventId,
      format,
      edition: this.deps.getCurrentDay(),
      agentId,
    }
    this.state.storyMoments.push(moment)
    this.facts.set(moment.id, { facts, agentId })
    this.pendingArticles++
    this.articleChain = this.articleChain.then(() => this.writeArticle(moment, facts, agentId)).finally(() => { this.pendingArticles-- })
  }

  private async writeArticle(moment: StoryMoment, facts: string, agentId: string): Promise<void> {
    const format = moment.format as ArticleFormat
    let draft: { headline: string; deck: string; byline: string; paragraphs: string[]; pullQuote: string } | null = null
    const secrets = this.secrets()
    const known = redact(facts, secrets)
    if (this.deps.aiProvider?.isAvailable()) {
      try {
        const prompt = `Today is day ${this.deps.getCurrentDay()} in the village.\nWhat is to be written: ${moment.title}\nWhat happened (build your story on this; keep these people, events and numbers as they are):\n${known}\n${peopleLine(known, this.deps.getAgents())}`
        draft = await this.deps.runLLMRequestWithRetry('gazette', 'gazette article', () => this.deps.aiProvider!.writeArticle(format, prompt), 2)
      } catch (error) {
        if (!this.deps.isAgentRefreshCancellation(error)) console.warn('[StorySystem] The newspaper could not get this piece from the model; using a plain version.', error)
      }
    }
    if (!draft) {
      draft = this.plainArticle(moment, known)
      llmLog.fallback(VILLAGE, 'gazette article')
    }
    moment.headline = redact(draft.headline, secrets)
    moment.deck = redact(draft.deck, secrets)
    moment.byline = draft.byline
    moment.pullQuote = redact(draft.pullQuote, secrets)
    moment.narrative = redact(draft.paragraphs.join('\n\n'), secrets)
    moment.status = 'ready'
    this.logStoryMomentEvent(moment, agentId, 'ready', `Gazette ${format}: "${moment.headline}"`)
    chronicleImages.announce(moment.id)
    if (format !== 'notices' && format !== 'digest') await this.illustrate(moment, facts, agentId)
  }

  // The paper still comes out when the model does not: plain, factual and short.
  private plainArticle(moment: StoryMoment, facts: string): { headline: string; deck: string; byline: string; paragraphs: string[]; pullQuote: string } {
    const lines = facts.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('NOTE:')) // notes are for the writer, not the reader
    const label: Record<ArticleFormat, string> = { news: 'From the Parish', tabloid: 'The Talk of the Town', obituary: 'Obituary', notices: 'Notices and Advertisements', digest: 'The Day\'s Talk' }
    const format = moment.format as ArticleFormat
    return {
      headline: format === 'obituary' ? moment.title : label[format] === moment.title ? label[format] : moment.title,
      deck: label[format],
      byline: format === 'tabloid' ? 'From Our Special Correspondent' : 'By Our Correspondent',
      paragraphs: lines.length ? lines : [moment.title],
      pullQuote: '',
    }
  }

  public getChronicle(): StoryMoment[] {
    return this.state.storyMoments.filter((m) => (m.format ?? 'chronicle') === 'chronicle')
  }

  public getArticles(): StoryMoment[] {
    return this.state.storyMoments.filter((m) => (m.format ?? 'chronicle') !== 'chronicle')
  }

  // Take the picture for a story that has none (it failed, or the 3D view was not running when it was told).
  public retryIllustration(momentId: string): boolean {
    const moment = this.state.storyMoments.find((m) => m.id === momentId)
    const saved = this.facts.get(momentId)
    if (!moment || moment.status !== 'ready' || moment.illustration?.status === 'pending') return false
    void this.illustrate(moment, saved?.facts ?? moment.title, saved?.agentId ?? moment.agentId ?? 'narrative')
    return true
  }

  // The villager a story is about, if it is about one: its picture is of them, not of where they happen to be.
  private starOf(moment: StoryMoment, c: ShotCandidates, agentId: string): ShotCandidates['villagers'][number] | undefined {
    if (PLACE_STORIES.has(moment.kind)) return undefined
    const headline = `${moment.headline} ${moment.title}`
    const firstNamed = (text: string, names: (name: string) => string): ShotCandidates['villagers'][number] | undefined => {
      let best: { v: ShotCandidates['villagers'][number]; at: number } | undefined
      for (const v of c.villagers) {
        const at = text.search(new RegExp(`\\b${names(v.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`))
        if (at >= 0 && (!best || at < best.at)) best = { v, at }
      }
      return best?.v
    }
    // older entries did not record who they were about: go by the names in what was written
    return firstNamed(headline, (name) => name)
      ?? c.villagers.find((v) => v.id === agentId)
      ?? (moment.agentId ? undefined : firstNamed(headline, (name) => name.split(' ')[0]) ?? firstNamed(moment.narrative, (name) => name))
  }

  // Whose shape looms in the picture, if anyone's: the power the story names, else the one its villager
  // holds to, else one that stays the same for this story however often it is photographed.
  private elderOf(moment: StoryMoment, facts: string, agentId: string): string | undefined {
    if ((moment.format ?? 'chronicle') !== 'chronicle') return undefined
    if (moment.kind === 'world_event' && CTHULHU_EVENTS.test(moment.title)) return 'Cthulhu'
    if (!ELDER_STORIES.has(moment.kind)) return undefined
    const agents = this.deps.getAgents()
    const believed = agents.flatMap((a) => a.state.beliefSystem.deities.map((d) => d.name))
    const names = [...new Set([...ELDER_NAMES, ...believed])].filter((n) => n.trim() && !CHURCH_GOD.test(n))
    const text = `${moment.headline} ${moment.title} ${facts} ${moment.narrative}`
    let named: { name: string; at: number } | undefined
    for (const name of names) {
      const words = name.replace(/^the /i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const at = text.search(new RegExp(/^the /i.test(name) ? `\\b[Tt]he ${words}\\b` : `\\b${words}\\b`))
      if (at >= 0 && (!named || at < named.at)) named = { name, at }
    }
    if (named) return named.name
    const own = [...(agents.find((a) => a.state.id === agentId)?.state.beliefSystem.deities ?? [])]
      .sort((a, b) => b.confidence - a.confidence)
      .find((d) => !CHURCH_GOD.test(d.name))
    if (own) return own.name
    return ELDER_NAMES[[...moment.title].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % ELDER_NAMES.length]
  }

  private buildShotPrompt(moment: StoryMoment, facts: string, c: ShotCandidates): string {
    const weather = this.deps.simManager.getWeather().condition
    const hour = Math.floor(this.deps.getMinuteOfDay() / 60)
    const buildingName = (id?: string): string | undefined => c.buildings.find((b) => b.id === id)?.name
    const buildings = c.buildings.map((b) => `${b.name} (${b.type})`).join('; ')
    const villagers = c.villagers.map((v) => `${v.name} (${v.job}, ${v.buildingId ? `indoors at ${buildingName(v.buildingId)}` : 'outdoors'})`).join('; ')
    const star = this.starOf(moment, c, this.facts.get(moment.id)?.agentId ?? moment.agentId ?? '')
    const elder = this.elderOf(moment, facts, this.facts.get(moment.id)?.agentId ?? moment.agentId ?? '')
    return `${star ? `This picture is a portrait of ${star.name}: give ${star.name} as the subject, and write a caption about them.\n` : ''}${elder ? 'When the plate is developed, a vast shape will show looming in the sky behind the subject. The caption may hint that something is amiss with the plate, but must not name or describe it.\n' : ''}The story that is to be illustrated.
Headline: ${moment.headline || moment.title}
What happened: ${facts}
The story as printed: ${moment.narrative.slice(0, 700)}

It is now ${hour}:00 on day ${this.deps.getCurrentDay()}, and the weather is ${weather}.

You may photograph ONLY these subjects, named exactly as listed.
Buildings: ${buildings}
Villagers: ${villagers}

Choose: "subject" (one exact name from above), "alsoInFrame" (up to three villager names who should be in the picture: only people who are outdoors and close to the subject), "framing" (close-up, medium or wide), "angle" (low looks up and makes things loom, eye, or high looks down on a scene), "side" (a building's front, with its door, faces south; the others show its flanks or back), "time" (dawn, day, dusk or night: choose what suits the story, not necessarily the present hour), "weather" (clear, cloudy, rain or storm), and "caption": one sentence in the voice of a 1920s newspaper cutline, no quotation marks, which describes the picture without spoiling more than the story already says.`
  }

  // Turns the editor's direction (or, failing that, a sensible default) into a shot the renderer can take.
  private resolveShot(d: ShotDirection | null, c: ShotCandidates, moment: StoryMoment, agentId: string): IllustrationShot {
    const find = <T extends { name: string }>(list: T[], name: string): T | undefined => {
      const n = name.trim().toLowerCase()
      if (!n) return undefined
      return list.find((x) => x.name.toLowerCase() === n) ?? list.find((x) => x.name.toLowerCase().includes(n) || n.includes(x.name.toLowerCase()))
    }
    const shot: IllustrationShot = {
      subjectLabel: '', x: 0, z: 0, size: 1, agentIds: [],
      framing: d?.framing ?? 'medium', angle: d?.angle ?? 'eye', side: d?.side ?? 'front',
      time: d?.time ?? 'now', weather: d?.weather ?? 'now',
      caption: d?.caption || moment.headline || moment.title,
    }
    const aimAtBuilding = (b: ShotCandidates['buildings'][number]): void => {
      shot.subjectLabel = b.name
      shot.x = b.x
      shot.z = b.z
      shot.size = b.size
      shot.buildingId = b.id
    }
    const aimAtVillager = (v: ShotCandidates['villagers'][number]): void => {
      shot.portraitId = v.id
      shot.subjectLabel = v.name
      shot.x = v.x
      shot.z = v.z
      shot.size = 0.8
      shot.agentIds = [v.id]
    }
    // the model's subject, if it named one that exists
    let aimed = false
    const star = this.starOf(moment, c, agentId)
    if (star) { aimAtVillager(star); aimed = true }
    else if (d) {
      const b = find(c.buildings, d.subject)
      const v = find(c.villagers, d.subject)
      if (b) { aimAtBuilding(b); aimed = true } else if (v) { aimAtVillager(v); aimed = true }
    }
    // otherwise the villager the story is about, then the building its kind suggests, then the square
    if (!aimed) {
      const v = c.villagers.find((x) => x.id === agentId)
      const typeFor: Partial<Record<StoryMomentKind, BuildingType>> = {
        church_corrupted: BuildingType.CHURCH, priest_corrupted: BuildingType.CHURCH, flock_corrupted: BuildingType.CHURCH,
        village_collapse: BuildingType.TOWN_SQUARE, cult_dissolved: BuildingType.CHURCH, investigator_victory: BuildingType.GUARDHOUSE, investigator_closed: BuildingType.GUARDHOUSE, investigator_called: BuildingType.GUARDHOUSE, investigator_left: BuildingType.GUARDHOUSE, investigator_successor: BuildingType.GUARDHOUSE, investigator_party: BuildingType.GUARDHOUSE, examiner_called: BuildingType.CHURCH, alderman_named: BuildingType.TOWN_SQUARE,
      }
      const wanted = typeFor[moment.kind]
      const b = wanted ? c.buildings.find((x) => x.type === wanted) : undefined
      const square = c.buildings.find((x) => x.type === BuildingType.TOWN_SQUARE) ?? c.buildings[0]
      if (v) aimAtVillager(v)
      else if (b) aimAtBuilding(b)
      else if (square) aimAtBuilding(square)
    }
    if (d) {
      for (const name of d.alsoInFrame) {
        const v = find(c.villagers, name)
        if (v && !v.buildingId && !shot.agentIds.includes(v.id)) shot.agentIds.push(v.id)
      }
    }
    shot.elder = this.elderOf(moment, this.facts.get(moment.id)?.facts ?? '', agentId)
    // close enough to know the face
    if (shot.portraitId && shot.framing === 'wide') shot.framing = 'medium'
    return shot
  }
}
