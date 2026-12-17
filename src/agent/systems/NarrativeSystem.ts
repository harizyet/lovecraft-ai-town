import { sanityLog } from '@/monitor/sanityLog'
import { Agent } from '@/agent/Agent'
import { isClosedBuilding } from '@/utils/AStarPathfinder'
import { ActionType, Building, CampStance, PolicyProposal, PolicySession, RelationshipType } from '@/types'
import { NarrativeText } from '@/ai/AIProvider'
import { MS_PER_GAME_HOUR, resetWorldConditions, worldConditions, WorldConditionMods } from '@/agent/WorldConditions'
import type { PoliticalSystem } from './PoliticalSystem'
import type { RumourSystem } from './RumourSystem'
import { SystemDeps } from './SystemDeps'
import { Fate, isMythos, MythosData, MythosEvents, MythosKind } from './MythosEvents'
import { llmLog, VILLAGE } from '@/monitor/llmLog'
import { getMode } from '@/modes/GameMode'

// The narrative director. It advances the story of the village on its own: now and then a
// calamity (famine, drought, sickness...) or a stroke of fortune befalls the whole community
// and the assembly must vote on how to meet it, and between times the two political camps
// scheme against one another. The game fixes the *mechanics* of each event and plot; the LLM
// (when available) writes the story around them, and plain templates stand in when it is not.

export type NarrativeKind = 'famine' | 'drought' | 'plague' | 'harsh_winter' | 'omen' | 'bountiful_harvest' | 'fire' | MythosKind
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

// Game mode opens on an omen, and an Entity village meets more of them than most. These give each one its own
// sign and its own question: the model takes one as a spark and invents from there, and without a model one
// is used as it stands. The mechanics are the omen's in every case (yes steadies the village, no lets dread in).
const OMEN_VARIANTS: { title: string; sign: string; question: string; passText: string; failText: string }[] = [
  { title: 'The Wrong Stars', sign: 'Strange lights have been seen over the hills at night, and the dogs will not stop howling.', question: 'Shall the village post a night watch on the hill road?', passText: 'Lanterns burn on the hill road all night, and people sleep a little better for it.', failText: 'No watch is posted. Every window that looks toward the hills is shuttered, and nobody sleeps.' },
  { title: 'The Tide That Did Not Return', sign: 'The water drew back far past the old marks and left things on the sand that nobody will describe.', question: 'Shall the village clear the shore and burn what was left there?', passText: 'The shore is raked and the heap is burned. The smell passes, and so does some of the fear.', failText: 'The things are left where they lie. Children go down to look at them.' },
  { title: 'The Bell at Three', sign: 'Something rang the bell three times in the dead of night, and the tower door was found locked.', question: 'Shall the village take down the bell rope and seal the tower?', passText: 'The tower is nailed shut. The nights pass quietly enough.', failText: 'The tower is left as it was. People lie awake waiting for the hour.' },
  { title: 'The Sweet Water', sign: 'The wells have turned strangely sweet, and those who drink speak in their sleep.', question: 'Shall the wells be closed and water carried from the upper spring?', passText: 'Water is hauled down from the spring. The talking in the night stops for most.', failText: 'The wells stay open. The sleepers begin to answer one another.' },
  { title: 'The Birds on the Roofs', sign: 'Every bird in the valley has gathered on the rooftops, facing the same way, and none will sing.', question: 'Shall the whole village turn out with pans and shot to drive them off?', passText: 'The din lasts until dusk and the roofs are cleared. People laugh for the first time in days.', failText: 'The birds are left alone. They do not leave, and people stop going out of doors.' },
  { title: 'The Tracks in the Yard', sign: 'Wet tracks no animal could have made circle house after house and end nowhere.', question: 'Shall neighbours double up under one roof until this passes?', passText: 'No one sleeps alone, and the company does them good.', failText: 'Each household bars its own door and listens by itself.' },
]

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
    question: 'Shall the sick be quarantined and the clinic given the village\'s support?',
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
  fire: {
    title: 'The Fire',
    description: 'A fire, begun by accident, has burned a building to the ground. The village stands in the smoke wondering what to do.',
    question: 'Shall the village raise the burnt building again at common expense?',
    passText: 'Everyone gives what they can; timber is cut and the building will stand again.',
    failText: 'Nothing is rebuilt. The blackened ruin is left where it fell.',
    days: [2, 3],
    active: { sanityDrainPerHour: 0.3 },
    ifPassed: {},
    ifRejected: { sanityDrainPerHour: 0.6 },
    passedInstant: { wealth: -6, social: 12 },
    rejectedInstant: { sanity: -4 },
    stances: { gentry: 'split', commons: 'support' },
    weight: 2,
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
  // ---- the Mythos: stranger events, likelier as the village falls (see MythosEvents) ----
  shared_dreams: {
    title: 'The Same Dream',
    description: 'Everyone in the village has dreamed the same dream: a drowned city of green stone, and something vast that turns in its sleep. People wake pale and talk of nothing else.',
    question: 'Shall the village keep a waking vigil together at the church until the dreaming stops?',
    passText: 'The village keeps its vigil. The dreams thin, and the dreamers are steadied.',
    failText: 'No vigil is kept. The dream returns every night, and some begin to answer it.',
    days: [3, 4],
    active: { sanityDrainPerHour: 0.8 },
    ifPassed: { sanityDrainPerHour: 0.2 },
    ifRejected: { sanityDrainPerHour: 1.4 },
    passedInstant: { social: 15 },
    rejectedInstant: { sanity: -4 },
    stances: { gentry: 'support', commons: 'split' },
    weight: 3,
  },
  the_stranger: {
    title: 'The Stranger in the Black Coat',
    description: 'A tall, soft-spoken stranger has taken a room at the inn. He is generous and curious and always seems to know what you most want to hear. Quarrels follow him about the village.',
    question: 'Shall the stranger be asked to leave the village?',
    passText: 'The stranger is shown the road. He goes smiling; the harm done is not undone, but it stops.',
    failText: 'The stranger stays, and the village slowly comes apart around him.',
    days: [4, 6],
    active: {},
    ifPassed: {},
    ifRejected: { sanityDrainPerHour: 0.3 },
    stances: { gentry: 'support', commons: 'oppose' },
    weight: 2,
  },
  the_gate: {
    title: 'The Open Place',
    description: 'Where the old boundary stone stands the air has gone thin and strange. Clocks disagree. People go out for a walk and are found elsewhere, hours older, with no road behind them.',
    question: 'Shall the village mark off the place and forbid anyone to go near it?',
    passText: 'The place is fenced and avoided, and the strangeness mostly keeps to it.',
    failText: 'Nothing is done. The strangeness spreads, and more people are lost to it.',
    days: [3, 5],
    active: { energyRate: 1.25 },
    ifPassed: { energyRate: 1.05 },
    ifRejected: { energyRate: 1.5, sanityDrainPerHour: 0.5 },
    stances: { gentry: 'support', commons: 'split' },
    weight: 2,
  },
  the_colour: {
    title: 'The Colour in the Field',
    description: 'A shining stone fell on the farm in the night and gives off a light of no colour anyone can name. The crops nearby have turned grey and brittle, and the well tastes of metal.',
    question: 'Shall the farm be fenced off and its harvest burned?',
    passText: 'The farm is fenced and burned. The blight spreads slowly if at all, but the harvest is lost.',
    failText: 'The farm is left alone. The colour spreads, and everything near it sickens.',
    days: [4, 6],
    active: { foodRelief: 0.8, drainPerHour: 0.1 },
    ifPassed: { foodRelief: 0.75 },
    ifRejected: { foodRelief: 0.5, hungerRate: 1.3, drainPerHour: 0.3 },
    passedInstant: { wealth: -6 },
    stances: { gentry: 'support', commons: 'oppose' },
    weight: 2,
  },
  wrong_mind: {
    title: 'The Wrong Mind',
    description: 'A villager woke a stranger to themselves. They do not know their own neighbours, they ask what year it is, and they speak of vast halls full of books and things that have not happened yet.',
    question: 'Shall the afflicted be kept quietly at the clinic, watched over and left in peace?',
    passText: 'They are cared for and left in peace until whatever this is lets them go.',
    failText: 'They are left to wander, and the whispering begins that something else is wearing their face.',
    days: [3, 4],
    active: {},
    ifPassed: {},
    ifRejected: { sanityDrainPerHour: 0.3 },
    stances: { gentry: 'support', commons: 'support' },
    weight: 2,
  },
  tide_pact: {
    title: "The Tide's Bargain",
    description: 'The nets have never been so full. A voice from the water, heard by the fishermen and the drunk, offers more fish than the village can eat, and asks only that the village remember its promise.',
    question: "Shall the village accept the sea's bargain?",
    passText: 'The village accepts. The nets are full and every table is laden, and the first of the changes has already begun.',
    failText: 'The village refuses. The fish vanish and the water turns sullen.',
    days: [5, 7],
    active: { foodRelief: 1.5, hungerRate: 0.7 },
    ifPassed: { foodRelief: 1.5, hungerRate: 0.7, regenMul: 1.3 },
    ifRejected: { foodRelief: 0.6, energyRate: 1.2, drainPerHour: 0.3 },
    passedInstant: { wealth: 8, hunger: -25 },
    stances: { gentry: 'support', commons: 'support' },
    weight: 2,
  },
}

// A measure that backfires leaves things worse than if nothing had been done.
function worsened(m: WorldConditionMods): WorldConditionMods {
  return {
    ...m,
    hungerRate: m.hungerRate ? m.hungerRate * 1.2 : m.hungerRate,
    energyRate: m.energyRate ? m.energyRate * 1.2 : m.energyRate,
    foodRelief: m.foodRelief ? m.foodRelief * 0.85 : m.foodRelief,
    drainPerHour: (m.drainPerHour ?? 0) * 1.5 + 0.2,
    sanityDrainPerHour: (m.sanityDrainPerHour ?? 0) * 1.5 + 0.2,
  }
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
  data?: MythosData
  // The Mythos events: what the village's answer really amounted to (see MythosEvents), when it learns that,
  // and whether the assembly was ever asked.
  fate?: Fate
  revealAtMinute?: number
  revealed?: boolean
  noVote?: boolean
  // The Fire: the building that burned, kept so it can be put back if the assembly votes to rebuild.
  fire?: { building: Building }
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
  // The Tide's Bargain, once signed: the village keeps paying it.
  pact: { signedDay: number; lastDay: number } | null
}

export function createNarrativeState(): NarrativeState {
  return { events: [], plots: [], counter: 0, lastEventDay: 0, lastPlotDay: 0, lastHardTimeEndDay: 0, voteBias: null, generating: false, pact: null }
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
  private lastHourChecked = -1
  private lastDayChecked = -1
  private peakLiving = 0
  private mythos: MythosEvents

  constructor(
    private deps: SystemDeps,
    public readonly state: NarrativeState,
    private political: PoliticalSystem,
    private rumours: RumourSystem
  ) {
    this.mythos = new MythosEvents(deps, rumours, {
      setVoteBias: (camp, stance, untilDay) => { this.state.voteBias = { camp, stance, untilDay } },
      worsen: (victim, other, amount) => this.worsen(victim, other, amount),
      signPact: (day) => { this.state.pact = { signedDay: day, lastDay: day } },
    })
  }

  // ---- public surface -------------------------------------------------------------------

  // Saves: the director's whole record (every world event, plot and pact so far) and the peak population
  // its dread measure is read against.
  public exportState(): Record<string, unknown> {
    return { ...this.state, generating: false, peakLiving: this.peakLiving }
  }

  public importState(saved: any): void {
    if (!saved) return
    const fresh = createNarrativeState()
    for (const key of Object.keys(fresh) as (keyof NarrativeState)[]) {
      if (saved[key] !== undefined) (this.state as any)[key] = saved[key]
    }
    this.state.generating = false
    this.peakLiving = saved.peakLiving ?? this.peakLiving
  }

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
    const stage = e.status === 'voting' ? 'assembly deciding'
      : e.noVote ? 'no answer to be found'
      : e.revealed && e.fate === 'backfire' ? 'the measure made it worse'
      : e.revealed && (e.fate === 'futile' || e.fate === 'twist') ? 'the measure failed'
      : e.outcome === 'passed' ? 'response agreed' : 'unanswered'
    return `${e.title} — ${Math.min(total, total - left + 1)}/${total} days · ${stage}`
  }

  // What the 3D view should dress the world as: the event in force and how strongly.
  public getVisualState(): { kind: NarrativeKind; level: number; site?: { x: number; y: number } } | null {
    const e = this.getActiveEvents()[0]
    if (!e) return null
    const eased = e.status === 'active' && e.outcome === 'passed' && e.kind !== 'bountiful_harvest' && (!isMythos(e.kind) || e.fate === 'helps') ? 0.6 : 1
    return { kind: e.kind, level: eased, site: e.data?.site }
  }

  // The public facts of a world event that has ended, for the newspaper (never the secret truth behind it).
  public publicFacts(kind: string): string | null {
    const e = [...this.state.events].reverse().find((x) => x.kind === kind)
    if (!e) return null
    const answer = e.noVote ? 'The assembly was never called; nobody could think what to put to a vote.'
      : e.outcome === 'passed' ? `The assembly voted yes: ${e.passText}` : `The assembly voted no: ${e.failText}`
    const result = e.revealed && e.fate && e.fate !== 'helps' && e.fate !== 'unanswered'
      ? e.fate === 'backfire' ? ' The measure, it was later found, had made matters worse.' : ' The measure, it was later found, had changed nothing.'
      : ''
    return `${e.title}: ${e.description}\nIt ran from day ${e.startedDay} to day ${e.endsDay}.\n${answer}${result}`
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

    // the Mythos events act hour by hour, and a signed pact keeps claiming its price
    const hourIndex = Math.floor(minute / 60)
    if (hourIndex !== this.lastHourChecked) {
      this.lastHourChecked = hourIndex
      const hourOfDay = Math.floor(this.deps.getMinuteOfDay() / 60)
      for (const e of this.getActiveEvents()) if (isMythos(e.kind)) this.mythos.hourly(e, hourOfDay)
      this.mythos.progressTransformations(hourOfDay)
    }
    if (day !== this.lastDayChecked) {
      this.lastDayChecked = day
      this.mythos.releaseOverdue(day)
      this.payPact(day)
    }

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

  // A signed pact never ends: every couple of days another villager begins to change, up to two in five.
  private payPact(day: number): void {
    const pact = this.state.pact
    if (!pact || day - pact.lastDay < 2) return
    const living = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon)
    if (living.filter((a) => a.state.transformation).length >= Math.ceil(living.length * 0.4)) return
    pact.lastDay = day
    this.mythos.transformOne()
  }

  // The opening beat of a Cosmic Entity village: the omen arrives at once instead of waiting for the dice.
  public beginOpeningOmen(): void {
    if (this.state.generating || this.state.events.some((e) => e.status !== 'resolved' && e.kind === 'omen')) return
    void this.startEvent('omen')
  }

  // 0..1: how far the village has fallen, from the corruption in its ground, its dead, its cults and its days.
  private dreadFactor(day: number, living: Agent[]): number {
    this.peakLiving = Math.max(this.peakLiving, living.length)
    const deaths = this.peakLiving > 0 ? 1 - living.length / this.peakLiving : 0
    const cults = living.some((a) => a.state.cult) ? 0.25 : 0
    return Math.max(0, Math.min(1, this.deps.getTownCorruptionLevel() * 1.5 + deaths * 1.5 + cults + Math.min(0.3, day * 0.02)))
  }

  private hourOfDay(): number {
    return this.deps.getMinuteOfDay() / 60
  }

  private chooseKind(day: number, living: Agent[]): NarrativeKind {
    const avgHunger = living.reduce((s, a) => s + a.state.needs.hunger, 0) / living.length
    const dread = this.dreadFactor(day, living)
    const weights = (Object.keys(TEMPLATES) as NarrativeKind[]).map((k) => {
      let w = TEMPLATES[k].weight
      if (isMythos(k)) {
        // the stranger events wait until the village has begun to fall, then become likelier as it does
        w = !this.deps.pacingAllows('mythos') || dread < 0.12 ? 0 : w * dread * 3
        if (k === 'tide_pact' && this.state.pact) w = 0
      } else {
        w *= 1 - 0.5 * dread
      }
      if (k === 'famine' && avgHunger > 50) w += 3
      if (k === 'fire' && (day < 4 || !this.pickFireVictim())) w = 0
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
      let tpl = TEMPLATES[kind]
      const day = this.deps.getCurrentDay()
      let burnt: Building | undefined
      if (kind === 'fire') {
        burnt = this.pickFireVictim()
        if (!burnt) return
        tpl = {
          ...tpl,
          title: `The Fire at ${burnt.name}`,
          description: `An accidental fire has burned ${burnt.name} to the ground. Those inside got out, singed and frightened, and the village stands in the smoke wondering what to do.`,
          question: `Shall the village rebuild ${burnt.name} at common expense?`,
          passText: `Everyone gives what they can; timber is cut and ${burnt.name} will stand again.`,
          failText: `Nothing is rebuilt. The ruin of ${burnt.name} is left where it fell.`,
        }
      }
      let spark: (typeof OMEN_VARIANTS)[number] | undefined
      if (kind === 'omen' && getMode() === 'entity') {
        const used = new Set(this.state.events.map((e) => e.title))
        const fresh = OMEN_VARIANTS.filter((v) => !used.has(v.title))
        const pool = fresh.length ? fresh : OMEN_VARIANTS
        spark = pool[Math.floor(Math.random() * pool.length)]
        tpl = { ...tpl, title: spark.title, description: `${spark.sign} People sleep badly and speak of things they dreamed.`, question: spark.question, passText: spark.passText, failText: spark.failText }
        // the opening omen arrives while the village is first thinking; give the model a moment to come free
        for (let waited = 0; waited < 40 && this.deps.aiProvider?.isAvailable() && this.deps.isLLMRequestInFlight(); waited++) await new Promise((r) => setTimeout(r, 500))
      }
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
              spark
                ? `Write the village's world event: an omen, a sign that something is wrong, which frightens people and costs them sleep.\nInvent your own sign and your own answer to it. For flavour only, one possibility is: "${spark.sign}" -- do better than copying it, and tie it to a real place or person in the village if you can.\nThe assembly question must be a yes/no question proposing one concrete thing the villagers would do together about YOUR sign. Do not propose a vigil or prayers at the church. Voting yes must steady the village; voting no must let the dread deepen.\nSigns already seen (do not repeat them): ${this.state.events.map((e) => e.title).join('; ') || 'none'}.\nVillage today: ${ctx}`
                : `Write the village's world event: a ${kind.replace('_', ' ')}.\nThe mechanics: ${tpl.description} If the assembly votes yes: ${tpl.passText} If it votes no: ${tpl.failText}\nThe assembly question must ask, as a yes/no question, whether to do the following: ${tpl.question}\nVillage today: ${ctx}`
            ),
            2
          )
        } catch (error) {
          if (!this.deps.isAgentRefreshCancellation(error)) console.warn('[Narrative] Event text failed; using the template.', error)
          llmLog.fallback(VILLAGE, 'world event text')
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
      if (burnt) {
        event.fire = { building: JSON.parse(JSON.stringify(burnt)) }
        this.deps.worldInteraction.burnBuilding(burnt, this.deps.getAgents(), null)
      }
      this.state.events.push(event)
      if (tpl.weather) this.deps.simManager.setWeatherByDivineIntervention(tpl.weather)
      if (isMythos(kind)) this.mythos.begin(event)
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

      // Some of the old things do not wait to be asked: the assembly is never even convened.
      if (isMythos(kind) && this.mythos.rollNoVote(kind)) {
        event.noVote = true
        event.status = 'active'
        event.outcome = 'rejected'
        event.mods = tpl.ifRejected
        this.mythos.resolve(event, false)
        this.applyConditions()
        this.deps.eventBus.emit({
          type: 'world_event',
          agentId: 'world',
          actionType: ActionType.IDLE,
          outcome: `${kind}_no_assembly`,
          description: `${event.title}: nobody could think what to put to a vote. The assembly was never called.`,
          causationIds: [logged.id],
          worldStateDelta: { kind },
          observers: this.deps.getAgents().filter((a) => a.state.alive).map((a) => a.state.id),
        })
        return
      }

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
    if (isMythos(event.kind)) {
      // what the assembly decided is only half of it: the real outcome is rolled apart from the vote
      const fate = this.mythos.resolve(event, passed)
      event.mods = fate === 'helps' ? tpl.ifPassed : fate === 'backfire' ? worsened(tpl.ifRejected) : tpl.ifRejected
      this.applyConditions()
    }
    this.applyConditions()
    return passed ? event.passText : event.failText
  }

  // An accidental fire: a building that is not open ground, and not while the Entity walks.
  private pickFireVictim(): Building | undefined {
    if (this.deps.getAgents().some((a) => a.state.alive && a.state.demon)) return undefined
    const all = Array.from(this.deps.world.buildings.values()).filter((b) => isClosedBuilding(b))
    if (all.length < 5) return undefined
    return all[Math.floor(Math.random() * all.length)]
  }

  // When the assembly voted to rebuild, the building is raised again as the event ends.
  private rebuildAfterFire(e: NarrativeEvent): void {
    if (e.outcome !== 'passed' || !e.fire) return
    const b = e.fire.building
    if (this.deps.world.buildings.has(b.id)) return
    const blocked = Array.from(this.deps.world.buildings.values()).some((o) =>
      o.position.x < b.position.x + b.size.x && o.position.x + o.size.x > b.position.x &&
      o.position.y < b.position.y + b.size.y && o.position.y + o.size.y > b.position.y)
    if (blocked) return
    this.deps.world.restoreBuilding(b)
    const logged = this.deps.eventBus.emit({
      type: 'world_event',
      agentId: 'world',
      actionType: ActionType.BUILD,
      outcome: 'fire_rebuilt',
      description: `${b.name} was rebuilt where it burned, raised again by the whole village.`,
      causationIds: [],
      worldStateDelta: { kind: 'fire', buildingId: b.id },
      observers: this.deps.getAgents().filter((a) => a.state.alive).map((a) => a.state.id),
    })
    this.deps.story.queueStoryMoment('world_event', `${b.name} Rebuilt`, `${b.name} was rebuilt where it burned, raised again by the whole village.`, 'narrative', logged.id)
  }

  private applyInstant(i: Instant): void {
    for (const a of this.deps.getAgents()) {
      if (!a.state.alive || a.state.demon) continue
      if (i.wealth) a.state.wealth = Math.max(0, Math.min(100, a.state.wealth + i.wealth))
      if (i.hunger) a.state.needs.hunger = Math.max(0, Math.min(100, a.state.needs.hunger + i.hunger))
      if (i.social) a.state.needs.social = Math.max(0, Math.min(100, a.state.needs.social + i.social))
      if (i.sanity && !a.state.permanentInsanity) sanityLog.set(a.state, Math.max(25, Math.min(100, a.state.sanity + i.sanity)), 'world', i.sanity > 0 ? 'Heartened by how the village answered its trouble' : 'Shaken by how the village answered its trouble')
    }
  }

  private endEvent(e: NarrativeEvent): void {
    e.status = 'resolved'
    if (e.kind === 'fire' && e.fire) this.rebuildAfterFire(e)
    if (isMythos(e.kind)) this.mythos.end(e)
    if (e.kind !== 'bountiful_harvest' && e.kind !== 'omen' && !isMythos(e.kind)) this.state.lastHardTimeEndDay = this.deps.getCurrentDay()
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
          llmLog.fallback(VILLAGE, 'plot text')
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
