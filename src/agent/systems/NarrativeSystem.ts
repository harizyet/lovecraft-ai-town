import { Agent } from '@/agent/Agent'
import { ActionType, CampStance, PolicyProposal, PolicySession, RelationshipType } from '@/types'
import { NarrativeText } from '@/ai/AIProvider'
import { MS_PER_GAME_HOUR, resetWorldConditions, worldConditions, WorldConditionMods } from '@/agent/WorldConditions'
import type { PoliticalSystem } from './PoliticalSystem'
import type { RumourSystem } from './RumourSystem'
import { SystemDeps } from './SystemDeps'

// The narrative director. It advances the story of the village on its own: now and then a
// calamity (famine, drought, sickness...) or a stroke of fortune befalls the whole community
// and the assembly must vote on how to meet it, and between times the two political camps
// scheme against one another. The game fixes the *mechanics* of each event and plot; the LLM
// (when available) writes the story around them, and plain templates stand in when it is not.

export type NarrativeKind = 'famine' | 'drought' | 'plague' | 'harsh_winter' | 'omen' | 'bountiful_harvest'
export type PlotKind = 'smear' | 'sabotage' | 'vote_rigging'
type Camp = 'gentry' | 'commons'

interface Instant {
  wealth?: number
  hunger?: number
  social?: number
  sanity?: number
}

interface Template {
  title: string
  description: string
  question: string
  passText: string
  failText: string
  days: [number, number]
  active: WorldConditionMods // while the village has not yet decided
  ifPassed: WorldConditionMods
  ifRejected: WorldConditionMods
  passedInstant?: Instant
  rejectedInstant?: Instant
  stances: { gentry: CampStance; commons: CampStance }
  weather?: 'clear' | 'cloudy' | 'rain' | 'storm'
  weight: number
}

const TEMPLATES: Record<NarrativeKind, Template> = {
  famine: {
    title: 'The Hungry Weeks',
    description: 'The stores are thin and the last harvest was poor. Bread is dear and larders are bare; people are going hungry.',
    question: 'Shall the village pool its stores and ration them to everyone alike?',
    passText: 'Stores are pooled and rationed: hunger bites more slowly and meals go further, at a small cost to every purse.',
    failText: 'No rationing is agreed. The famine deepens and tempers fray.',
    days: [4, 6],
    active: { hungerRate: 1.9, foodRelief: 0.5 },
    ifPassed: { hungerRate: 1.25, foodRelief: 0.9 },
    ifRejected: { hungerRate: 2.1, foodRelief: 0.4, drainPerHour: 0.4 },
    passedInstant: { wealth: -5 },
    rejectedInstant: { sanity: -6 },
    stances: { gentry: 'oppose', commons: 'support' },
    weight: 3,
  },
  drought: {
    title: 'The Dry Season',
    description: 'No rain for weeks. The wells run low, the fields crack and the crops wither where they stand.',
    question: 'Shall the village dig deeper wells and share the water by common agreement?',
    passText: 'Deeper wells are dug and the water is shared; the fields recover a little and meals feed better.',
    failText: 'The wells are left as they are. The fields burn and food grows scarcer.',
    days: [4, 6],
    active: { foodRelief: 0.6, hungerRate: 1.3 },
    ifPassed: { foodRelief: 0.9, hungerRate: 1.1 },
    ifRejected: { foodRelief: 0.5, hungerRate: 1.4, energyRate: 1.2 },
    passedInstant: { wealth: -3 },
    stances: { gentry: 'split', commons: 'support' },
    weather: 'clear',
    weight: 2,
  },
  plague: {
    title: 'The Fever',
    description: 'A wasting fever has come to the village. People take to their beds, and nobody agrees where it came from.',
    question: 'Shall the sick be quarantined and the apothecary given the village\'s support?',
    passText: 'The sick are kept apart and tended; the fever loosens its grip.',
    failText: 'No quarantine is agreed. The fever spreads from house to house.',
    days: [4, 5],
    active: { drainPerHour: 1.0, regenMul: 0.3 },
    ifPassed: { drainPerHour: 0.3, regenMul: 0.8 },
    ifRejected: { drainPerHour: 1.6, regenMul: 0 },
    passedInstant: { wealth: -4 },
    rejectedInstant: { sanity: -8 },
    stances: { gentry: 'support', commons: 'oppose' },
    weight: 2,
  },
  harsh_winter: {
    title: 'The Bitter Cold',
    description: 'An early, savage winter has settled over the hills. The wind finds every gap and the woodpiles are going down fast.',
    question: 'Shall the village open its firewood stores to every household?',
    passText: 'The woodpiles are shared out and every hearth stays lit.',
    failText: 'The stores stay closed. The cold gets into everyone.',
    days: [3, 5],
    active: { energyRate: 1.5, drainPerHour: 0.2 },
    ifPassed: { energyRate: 1.1 },
    ifRejected: { energyRate: 1.7, drainPerHour: 0.6 },
    passedInstant: { wealth: -4 },
    stances: { gentry: 'oppose', commons: 'support' },
    weather: 'cloudy',
    weight: 2,
  },
  omen: {
    title: 'The Wrong Stars',
    description: 'Strange lights have been seen over the hills at night, and the dogs will not stop howling. People sleep badly and speak of things they dreamed.',
    question: 'Shall the village hold a night vigil at the church to calm its fears?',
    passText: 'The church fills for the vigil; the fear loosens, a little.',
    failText: 'No vigil is held. The dread settles in and people dream badly.',
    days: [3, 4],
    active: { sanityDrainPerHour: 1.2 },
    ifPassed: { sanityDrainPerHour: 0.3 },
    ifRejected: { sanityDrainPerHour: 2.0 },
    passedInstant: { social: 15 },
    rejectedInstant: { sanity: -6 },
    stances: { gentry: 'split', commons: 'support' },
    weight: 1,
  },
  bountiful_harvest: {
    title: 'A Rare Plenty',
    description: 'The late harvest has come in heavy and the barns are full. For once there is more than enough to go round.',
    question: 'Shall the village hold a harvest feast for everyone?',
    passText: 'The whole village feasts together; bellies are full and old grudges soften.',
    failText: 'No feast is held; the surplus is quietly sold on.',
    days: [2, 3],
    active: { hungerRate: 0.7, regenMul: 1.5 },
    ifPassed: { hungerRate: 0.7, regenMul: 1.5 },
    ifRejected: {},
    passedInstant: { hunger: -30, social: 25, wealth: -5 },
    rejectedInstant: { wealth: 3 },
    stances: { gentry: 'support', commons: 'support' },
    weight: 0, // only after a hard time has passed
  },
}

export interface NarrativeEvent {
  id: string
  kind: NarrativeKind
  title: string
  description: string
  question: string
  passText: string
  failText: string
  startedDay: number
  endsDay: number
  status: 'voting' | 'active' | 'resolved'
  outcome?: 'passed' | 'rejected'
  mods: WorldConditionMods
  proposalId: string
}

export interface FactionPlot {
  id: string
  day: number
  kind: PlotKind
  camp: Camp
  targetCamp: Camp
  plotterId: string
  plotterName: string
  victimId?: string
  victimName?: string
  text: string
  summary: string
}

export interface NarrativeState {
  events: NarrativeEvent[]
  plots: FactionPlot[]
  counter: number
  lastEventDay: number
  lastPlotDay: number
  lastHardTimeEndDay: number
  voteBias: { camp: Camp; stance: 'support' | 'oppose'; untilDay: number } | null
  generating: boolean
}

export function createNarrativeState(): NarrativeState {
  return { events: [], plots: [], counter: 0, lastEventDay: 0, lastPlotDay: 0, lastHardTimeEndDay: 0, voteBias: null, generating: false }
}

const CAMP_NAMES: Record<Camp, string> = { gentry: 'the Gentry', commons: 'the Commons' }
const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)]

const SMEARS: Record<Camp, string[]> = {
  gentry: [
    '{v} has been quietly skimming from the village stores while the rest go without.',
    '{v} was seen at night where no honest person has business.',
    '{v} has been selling the village\'s secrets to outsiders.',
  ],
  commons: [
    '{v} lets the poor go hungry while their own table stays full.',
    '{v} has been cheating the common folk with weighted scales and false measures.',
    '{v} has been meeting with strangers behind closed doors.',
  ],
}

export class NarrativeSystem {
  private lastMinuteChecked = -1

  constructor(
    private deps: SystemDeps,
    public readonly state: NarrativeState,
    private political: PoliticalSystem,
    private rumours: RumourSystem
  ) {}

  // ---- public surface -------------------------------------------------------------------

  public getActiveEvents(): NarrativeEvent[] {
    return this.state.events.filter((e) => e.status !== 'resolved')
  }

  // One line for the HUD, e.g. "Famine — day 2 of 5 · rationed"
  public getStatus(): string {
    const e = this.getActiveEvents()[0]
    if (!e) return ''
    const day = this.deps.getCurrentDay()
    const total = Math.max(1, e.endsDay - e.startedDay)
    const left = Math.max(0, e.endsDay - day)
    const stage = e.status === 'voting' ? 'assembly deciding' : e.outcome === 'passed' ? 'response agreed' : 'unanswered'
    return `${e.title} — ${Math.min(total, total - left + 1)}/${total} days · ${stage}`
  }

  // What the 3D view should dress the world as: the event in force and how strongly.
  public getVisualState(): { kind: NarrativeKind; level: number } | null {
    const e = this.getActiveEvents()[0]
    if (!e) return null
    const eased = e.status === 'active' && e.outcome === 'passed' && e.kind !== 'bountiful_harvest' ? 0.6 : 1
    return { kind: e.kind, level: eased }
  }

  // The camp members' agreed line for the next assembly vote, if a plot has set one.
  public getVoteBias(camp: string | undefined): 'support' | 'oppose' | null {
    const b = this.state.voteBias
    if (!b || !camp || b.camp !== camp) return null
    return this.deps.getCurrentDay() <= b.untilDay ? b.stance : null
  }

  // ---- the director's clock -------------------------------------------------------------

  public update(): void {
    const minute = this.deps.getAbsoluteMinute()
    if (minute === this.lastMinuteChecked) return
    this.lastMinuteChecked = minute
    const day = this.deps.getCurrentDay()

    for (const e of this.state.events) {
      if (e.status !== 'resolved' && day >= e.endsDay && e.status === 'active') this.endEvent(e)
    }
    this.applyConditions()

    if (this.state.generating) return
    const living = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon)
    if (living.length < 3) return
    // keep clear of the courts and the assembly; and never while a crisis is already running
    const busy = this.deps.isCourtActive() || this.deps.isPolicyVoteActive() || this.getActiveEvents().length > 0
    if (!busy && day >= 3 && day - this.state.lastEventDay >= 3 && this.hourOfDay() >= 7 && this.hourOfDay() <= 18) {
      this.state.lastEventDay = day
      void this.startEvent(this.chooseKind(day, living))
      return
    }
    if (day >= 2 && day - this.state.lastPlotDay >= 2 && this.hourOfDay() >= 8 && this.hourOfDay() <= 20) {
      this.state.lastPlotDay = day
      void this.startPlot(living)
    }
  }

  private hourOfDay(): number {
    return this.deps.getMinuteOfDay() / 60
  }

  private chooseKind(day: number, living: Agent[]): NarrativeKind {
    const avgHunger = living.reduce((s, a) => s + a.state.needs.hunger, 0) / living.length
    const weights = (Object.keys(TEMPLATES) as NarrativeKind[]).map((k) => {
      let w = TEMPLATES[k].weight
      if (k === 'famine' && avgHunger > 50) w += 3
      if (k === 'omen') w += this.deps.getTownCorruptionLevel() * 6
      if (k === 'bountiful_harvest' && this.state.lastHardTimeEndDay > 0 && day - this.state.lastHardTimeEndDay <= 4) w = 4
      // do not repeat the previous kind straight away
      if (this.state.events[this.state.events.length - 1]?.kind === k) w *= 0.2
      return { k, w }
    })
    const total = weights.reduce((s, x) => s + x.w, 0)
    let r = Math.random() * total
    for (const x of weights) {
      r -= x.w
      if (r <= 0) return x.k
    }
    return 'famine'
  }

  // ---- world events ---------------------------------------------------------------------

  private async startEvent(kind: NarrativeKind): Promise<void> {
    this.state.generating = true
    try {
      const tpl = TEMPLATES[kind]
      const day = this.deps.getCurrentDay()
      const days = tpl.days[0] + Math.floor(Math.random() * (tpl.days[1] - tpl.days[0] + 1))
      let text: Partial<NarrativeText> = {}
      if (this.deps.aiProvider?.isAvailable() && !this.deps.isLLMRequestInFlight()) {
        const ctx = this.describeVillage()
        this.deps.setLLMRequestInFlight(true)
        try {
          text = await this.deps.runLLMRequestWithRetry(
            'narrative',
            'world event narration',
            () => this.deps.aiProvider!.generateNarrativeText(
              `Write the village's world event: a ${kind.replace('_', ' ')}.\nThe mechanics: ${tpl.description} If the assembly votes yes: ${tpl.passText} If it votes no: ${tpl.failText}\nThe assembly question must ask, as a yes/no question, whether to do the following: ${tpl.question}\nVillage today: ${ctx}`
            ),
            2
          )
        } catch (error) {
          if (!this.deps.isAgentRefreshCancellation(error)) console.warn('[Narrative] Event text failed; using the template.', error)
        } finally {
          this.deps.setLLMRequestInFlight(false)
        }
      }
      const event: NarrativeEvent = {
        id: `world_event_${++this.state.counter}`,
        kind,
        title: text.title || tpl.title,
        description: text.description || tpl.description,
        question: text.question || tpl.question,
        passText: text.passed || tpl.passText,
        failText: text.rejected || tpl.failText,
        startedDay: day,
        endsDay: day + days,
        status: 'voting',
        mods: tpl.active,
        proposalId: '',
      }
      event.proposalId = event.id
      this.state.events.push(event)
      if (tpl.weather) this.deps.simManager.setWeatherByDivineIntervention(tpl.weather)
      this.applyConditions()

      const logged = this.deps.eventBus.emit({
        type: 'world_event',
        agentId: 'world',
        actionType: ActionType.IDLE,
        outcome: kind,
        description: `${event.title}: ${event.description}`,
        causationIds: [],
        worldStateDelta: { kind, days, severityMods: tpl.active },
        observers: this.deps.getAgents().filter((a) => a.state.alive).map((a) => a.state.id),
      })
      for (const a of this.deps.getAgents().filter((x) => x.state.alive)) a.addRecentMemory(logged)
      this.deps.story.queueStoryMoment('world_event', event.title, `${event.description} ${event.question}`, 'narrative', logged.id)

      const proposal: PolicyProposal = {
        id: event.id,
        question: event.question,
        description: event.description,
        targetJob: '',
        wealthDelta: 0,
        effect: 'narrative',
        effectSummary: `If passed: ${event.passText} If rejected: ${event.failText}`,
        narrativeEventId: event.id,
        narrativeStances: tpl.stances,
      }
      this.political.queueProposal(proposal)
    } finally {
      this.state.generating = false
    }
  }

  // Called by the assembly when a world-event vote closes.
  public resolveVote(session: PolicySession, passed: boolean): string {
    const event = this.state.events.find((e) => e.id === session.narrativeEventId)
    if (!event) return passed ? 'The assembly agreed to the measure.' : 'The assembly rejected the measure.'
    const tpl = TEMPLATES[event.kind]
    event.status = 'active'
    event.outcome = passed ? 'passed' : 'rejected'
    event.mods = passed ? tpl.ifPassed : tpl.ifRejected
    const instant = passed ? tpl.passedInstant : tpl.rejectedInstant
    if (instant) this.applyInstant(instant)
    this.applyConditions()
    return passed ? event.passText : event.failText
  }

  private applyInstant(i: Instant): void {
    for (const a of this.deps.getAgents()) {
      if (!a.state.alive || a.state.demon) continue
      if (i.wealth) a.state.wealth = Math.max(0, Math.min(100, a.state.wealth + i.wealth))
      if (i.hunger) a.state.needs.hunger = Math.max(0, Math.min(100, a.state.needs.hunger + i.hunger))
      if (i.social) a.state.needs.social = Math.max(0, Math.min(100, a.state.needs.social + i.social))
      if (i.sanity && !a.state.permanentInsanity) a.state.sanity = Math.max(25, Math.min(100, a.state.sanity + i.sanity))
    }
  }

  private endEvent(e: NarrativeEvent): void {
    e.status = 'resolved'
    if (e.kind !== 'bountiful_harvest' && e.kind !== 'omen') this.state.lastHardTimeEndDay = this.deps.getCurrentDay()
    this.deps.eventBus.emit({
      type: 'world_event',
      agentId: 'world',
      actionType: ActionType.IDLE,
      outcome: `${e.kind}_ended`,
      description: `${e.title} has passed.`,
      causationIds: [],
      worldStateDelta: { kind: e.kind },
      observers: [],
    })
  }

  // The village-wide modifiers are the combination of every event still in force.
  private applyConditions(): void {
    resetWorldConditions()
    const live = this.getActiveEvents()
    for (const e of live) {
      const m = e.mods
      if (m.hungerRate) worldConditions.hungerRate *= m.hungerRate
      if (m.energyRate) worldConditions.energyRate *= m.energyRate
      if (m.foodRelief) worldConditions.foodRelief *= m.foodRelief
      if (m.regenMul !== undefined) worldConditions.regenMul *= m.regenMul
      if (m.drainPerHour) worldConditions.drainPerHour += m.drainPerHour
      if (m.sanityDrainPerHour) worldConditions.sanityDrainPerHour += m.sanityDrainPerHour
    }
    if (live.length) worldConditions.headline = live.map((e) => `${e.title} (${e.description})`).join(' ')
  }

  private describeVillage(): string {
    const living = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon)
    const avg = (f: (a: Agent) => number): number => Math.round(living.reduce((s, a) => s + f(a), 0) / Math.max(1, living.length))
    const gentry = living.filter((a) => a.state.politicalCamp?.id === 'gentry').length
    const commons = living.filter((a) => a.state.politicalCamp?.id === 'commons').length
    return `day ${this.deps.getCurrentDay()}; ${living.length} villagers (${gentry} Gentry, ${commons} Commons); average hunger ${avg((a) => a.state.needs.hunger)}/100, health ${avg((a) => a.state.health)}, sanity ${avg((a) => a.state.sanity)}; weather ${this.deps.simManager.getWeather().condition}.`
  }

  // ---- faction intrigue -----------------------------------------------------------------

  private async startPlot(living: Agent[]): Promise<void> {
    this.state.generating = true
    try {
      const camp: Camp = Math.random() < 0.5 ? 'gentry' : 'commons'
      const targetCamp: Camp = camp === 'gentry' ? 'commons' : 'gentry'
      const members = (c: Camp): Agent[] => living.filter((a) => a.state.politicalCamp?.id === c && !a.state.permanentInsanity)
      const plotters = members(camp)
      const victims = members(targetCamp)
      if (!plotters.length || !victims.length) return
      // the schemer is the most ambitious of the camp; the mark is its rival's most respected member
      const plotter = plotters.reduce((best, a) => (a.state.personality.ambition > best.state.personality.ambition ? a : best))
      const victim = victims.reduce((best, a) => (a.state.reputation > best.state.reputation ? a : best))
      const kind = pick<PlotKind>(['smear', 'smear', 'sabotage', 'vote_rigging'])

      const factual = this.plotFacts(kind, camp, targetCamp, plotter, victim)
      let text: Partial<NarrativeText> = {}
      if (this.deps.aiProvider?.isAvailable() && !this.deps.isLLMRequestInFlight()) {
        this.deps.setLLMRequestInFlight(true)
        try {
          text = await this.deps.runLLMRequestWithRetry(
            plotter.state.id,
            'faction plot narration',
            () => this.deps.aiProvider!.generateNarrativeText(
              `${factual.brief}\nFor "title" write the plot's name. For "description" write ${factual.descriptionAsk}. Leave "question", "passed" and "rejected" as empty strings.\nVillage today: ${this.describeVillage()}`
            ),
            2
          )
        } catch (error) {
          if (!this.deps.isAgentRefreshCancellation(error)) console.warn('[Narrative] Plot text failed; using the template.', error)
        } finally {
          this.deps.setLLMRequestInFlight(false)
        }
      }
      const day = this.deps.getCurrentDay()
      const plot: FactionPlot = {
        id: `plot_${++this.state.counter}`,
        day,
        kind,
        camp,
        targetCamp,
        plotterId: plotter.state.id,
        plotterName: plotter.state.name,
        victimId: kind === 'vote_rigging' ? undefined : victim.state.id,
        victimName: kind === 'vote_rigging' ? undefined : victim.state.name,
        text: text.description || factual.fallbackText,
        summary: factual.summary,
      }
      this.state.plots.push(plot)
      const result = this.executePlot(plot, plotter, victim, living)

      const logged = this.deps.eventBus.emit({
        type: 'faction_plot',
        agentId: plotter.state.id,
        targetId: plot.victimId,
        actionType: ActionType.IDLE,
        outcome: kind,
        description: `${text.title ? `${text.title}: ` : ''}${plotter.state.name} of ${CAMP_NAMES[camp]} ${result}`,
        causationIds: [],
        worldStateDelta: { plot: kind, camp, targetCamp },
        observers: [plotter.state.id],
      })
      plotter.addRecentMemory(logged)
      this.deps.story.queueStoryMoment('faction_plot', text.title || `${CAMP_NAMES[camp]} move against ${CAMP_NAMES[targetCamp]}`, `${plot.text} (${plotter.state.name} of ${CAMP_NAMES[camp]}${plot.victimName ? `, against ${plot.victimName} of ${CAMP_NAMES[targetCamp]}` : ''}.)`, plotter.state.id, logged.id)
    } finally {
      this.state.generating = false
    }
  }

  private plotFacts(kind: PlotKind, camp: Camp, targetCamp: Camp, plotter: Agent, victim: Agent): { brief: string; descriptionAsk: string; fallbackText: string; summary: string } {
    const names = `${plotter.state.name} (${plotter.state.currentJob ?? 'villager'}, ${CAMP_NAMES[camp]}) and ${victim.state.name} (${victim.state.currentJob ?? 'villager'}, ${CAMP_NAMES[targetCamp]})`
    if (kind === 'smear') {
      const line = pick(SMEARS[camp]).replace('{v}', victim.state.name)
      return {
        brief: `Political intrigue: ${plotter.state.name} of ${CAMP_NAMES[camp]} decides to ruin the standing of ${victim.state.name} of ${CAMP_NAMES[targetCamp]} by starting a false rumour. Players: ${names}.`,
        descriptionAsk: `the slanderous rumour itself, one sentence about ${victim.state.name}, as it would be whispered in the village (no quotation marks)`,
        fallbackText: line,
        summary: 'started a malicious rumour',
      }
    }
    if (kind === 'sabotage') {
      return {
        brief: `Political intrigue: ${plotter.state.name} of ${CAMP_NAMES[camp]} quietly sabotages ${victim.state.name} of ${CAMP_NAMES[targetCamp]}, damaging their business and taking a share of the proceeds. Players: ${names}.`,
        descriptionAsk: `two sentences on how it was done and why nobody suspects ${plotter.state.name}`,
        fallbackText: `${plotter.state.name} saw to it that ${victim.state.name}'s dealings went badly, and gained from it, leaving no trace that could be traced back.`,
        summary: 'sabotaged a rival',
      }
    }
    return {
      brief: `Political intrigue: ${plotter.state.name} persuades the ${CAMP_NAMES[camp]} to vote as a bloc at the next assembly, against whatever the rival camp wants. Players: ${names}.`,
      descriptionAsk: 'two sentences on how the bloc was formed behind closed doors',
      fallbackText: `${plotter.state.name} spent the evening going from door to door, and by morning ${CAMP_NAMES[camp]} had agreed to stand together at the next assembly.`,
      summary: 'bound their camp to vote as a bloc',
    }
  }

  private executePlot(plot: FactionPlot, plotter: Agent, victim: Agent, living: Agent[]): string {
    if (plot.kind === 'smear') {
      const rumour = this.rumours.createRumour(plot.text, 'invented', plotter.state.id, undefined, 0.55)
      const audience = living.filter((a) => a !== plotter && a !== victim).sort(() => Math.random() - 0.5).slice(0, 2)
      for (const hearer of audience) this.rumours.deliverRumour(rumour, hearer, plotter.state.id, [])
      victim.state.reputation = Math.max(0, victim.state.reputation - 6)
      this.worsen(victim, plotter, 15)
      return `spread a rumour about ${victim.state.name}: "${plot.text}"`
    }
    if (plot.kind === 'sabotage') {
      const loss = Math.min(12, victim.state.wealth)
      victim.state.wealth -= loss
      plotter.state.wealth = Math.min(100, plotter.state.wealth + Math.ceil(loss / 2))
      victim.state.reputation = Math.max(0, victim.state.reputation - 3)
      this.worsen(victim, plotter, 10)
      return `sabotaged ${victim.state.name}, costing them ${loss} in wealth`
    }
    const stance: 'support' | 'oppose' = Math.random() < 0.5 ? 'support' : 'oppose'
    this.state.voteBias = { camp: plot.camp, stance, untilDay: this.deps.getCurrentDay() + 3 }
    return `bound ${CAMP_NAMES[plot.camp]} to vote together at the next assembly`
  }

  // The victim comes to suspect the plotter.
  private worsen(victim: Agent, plotter: Agent, amount: number): void {
    const rel = victim.state.relationships.find((r) => r.agentId === plotter.state.id)
    if (rel) {
      rel.strength = Math.max(0, rel.strength - amount)
      if (rel.strength < 30) rel.type = RelationshipType.ENEMY
    } else {
      victim.state.relationships.push({ agentId: plotter.state.id, type: RelationshipType.ENEMY, strength: 15, lastInteraction: this.deps.getAbsoluteMinute() })
    }
  }
}
