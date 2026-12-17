import { Agent } from '@/agent/Agent'
import { worldConditions } from '@/agent/WorldConditions'
import { ActionType, AgentAction, Creed, OmenTheme, SimulationEvent } from '@/types'
import { sanityLog } from '@/monitor/sanityLog'
import { SystemDeps } from './SystemDeps'

// How a villager comes to believe something nobody taught them. What happens to them leaves omens, gathered by
// theme; a mind that is open to it puts the pieces together into a power, a grievance and a way to appease it;
// they act on it, judge whether they were answered, and, if it takes hold, draw someone else in. Nothing here is
// scheduled: it follows from the weather, the harvest, the deaths and the dreams a particular village gets.

const THEMES: Record<OmenTheme, { about: string; fallback: string; rite: string }> = {
  sky: { about: 'the weather: storms and rain that will not let up', fallback: 'the one who sends the weather', rite: 'leaving bread out in the rain' },
  harvest: { about: 'hunger and failing crops', fallback: 'the one under the furrows', rite: 'burying the first of what there is' },
  sickness: { about: 'sickness that goes from house to house', fallback: 'the one who breathes on the village', rite: 'burning a lock of hair' },
  death: { about: 'the dead, and how they died', fallback: 'the one who keeps the dead', rite: 'setting out a cup for the dead' },
  dream: { about: 'dreams that do not feel like their own', fallback: 'the one who speaks in sleep', rite: 'writing down each dream and reading it aloud' },
  unseen: { about: 'things seen that should not be there', fallback: 'the one who stands outside', rite: 'leaving a lamp and an open door' },
  old: { about: 'what was found of the village\'s past', fallback: 'the one the old people dealt with', rite: 'doing again what the old record describes' },
  earth: { about: 'the ground breaking and buildings falling', fallback: 'the one that turns beneath', rite: 'pouring milk on the ground' },
  wonder: { about: 'things that cannot happen, and did', fallback: 'the one who can do such things', rite: 'leaving a gift where it happened' },
  silence: { about: 'prayers that were never answered', fallback: 'the one who does answer', rite: 'kneeling somewhere that is not the church' },
}

const HALF_LIFE_HOURS = 60
const BELIEVE_AT = 32
const CONFIDE_AT = 40
const ALONE_AT = 85 // conviction at which someone stops waiting for company
const RITE_HOUR = 19

// what a trade has most to lose by
const CONCERNS: Record<string, Partial<Record<OmenTheme, number>>> = {
  Farmer: { sky: 1.6, harvest: 1.7 },
  Fisherman: { sky: 1.5, dream: 1.2 },
  Doctor: { sickness: 0.6, death: 1.2 },
  Priest: { silence: 1.3 },
  Scholar: { old: 1.6 },
}

export class BeliefSystem {
  private lastHour = -1
  private badHours = 0
  private mourned = new Map<string, number>() // a killing is reported more than once

  constructor(
    private deps: SystemDeps,
    private startRite: (agent: Agent, action: AgentAction) => void,
    private foundCult: (founder: Agent, name: string, deity: string, causationId: string) => boolean,
    private joinCult: (joiner: Agent, founder: Agent, deity: string) => boolean,
  ) {}

  private folk(): Agent[] {
    return this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
  }

  // How readily this mind makes a pattern of things.
  private openness(a: Agent, theme: OmenTheme): number {
    const s = a.state
    const stance = s.beliefSystem.religiousStance === 'atheist' ? 0.3 : s.beliefSystem.religiousStance === 'nonbeliever' ? 0.6 : 1
    return stance * (0.5 + s.personality.creativity * 0.6 + s.beliefSystem.faith / 250) * (1 + (100 - s.sanity) / 60) *
      (CONCERNS[s.currentJob ?? '']?.[theme] ?? 1)
  }

  public omen(agent: Agent, theme: OmenTheme, weight: number, what: string): void {
    if (!agent.state.alive || agent.state.demon || agent.state.outsider) return
    const omens = (agent.state.omens ??= {})
    const entry = (omens[theme] ??= { weight: 0, seen: [] })
    entry.weight = Math.min(100, entry.weight + weight * this.openness(agent, theme))
    if (what && entry.seen[entry.seen.length - 1] !== what) entry.seen = [...entry.seen, what].slice(-5)
    // a believer reads whatever comes as a word about their creed
    if (agent.state.creed?.theme === theme) agent.state.creed.sinceRite += weight
  }

  // Omens come from whatever the village's own systems report.
  public onEvent(event: SimulationEvent): void {
    const find = (id?: string) => (id ? this.deps.getAgents().find((a) => a.state.id === id) : undefined)
    const self = find(event.agentId)
    const watchers = (event.observers ?? []).map(find).filter((a): a is Agent => Boolean(a))
    // only those who were there have seen it: nobody learns of a thing from the engine's own account of it
    const all = (theme: OmenTheme, weight: number) => watchers.forEach((a) => this.omen(a, theme, weight, event.description))
    switch (event.type) {
      case 'sign_seen': if (self) this.omen(self, 'unseen', 12, event.description); break
      case 'clue_found': if (self) this.omen(self, 'old', 14, event.description); break
      case 'demon_witnessed': all('unseen', 25); break
      case 'earthquake': this.folk().forEach((a) => this.omen(a, 'earth', 9, 'The ground shook under the whole village.')); break
      case 'destroy_building':
        if (watchers.length) all('earth', 9)
        else this.folk().forEach((a) => this.omen(a, 'earth', 6, 'Came upon ruins where a building had stood.'))
        break
      case 'death': if (self) this.mourn(self, find(event.targetId), watchers, Boolean((event.worldStateDelta as { suicide?: boolean }).suicide)); break
      case 'cult_forsaken': if (self) this.omen(self, 'silence', 18, event.description); break
      case 'sanity_shaken': if (self) this.omen(self, 'unseen', 6, event.description); break
      case 'resurrection_witnessed': all('death', 18); break
      // Anything out of the ordinary may be taken for the hand of a god, whoever or whatever was behind it. What
      // is remembered is only what was seen: nobody is told whose doing it was.
      case 'god_intervention': this.wonder(event); break
      case 'divine_side_effect': all('wonder', 14); break
      case 'relic_blessing': if (self) this.omen(self, 'wonder', 12, event.description); break
      case 'eldritch_blight': case 'land_corrupted': all('unseen', 10); break
      case 'dream_planted': if (self) this.omen(self, 'dream', 14, event.description); break
      default: break
    }
  }

  // Those close by see how it happened; the rest only hear that someone is dead.
  private mourn(dead: Agent, killer: Agent | undefined, watchers: Agent[], ownHand: boolean): void {
    const now = this.deps.getAbsoluteMinute()
    const last = this.mourned.get(dead.state.id)
    if (last !== undefined && now - last < 60) return
    this.mourned.set(dead.state.id, now)
    const name = dead.state.name
    for (const a of this.folk()) {
      if (a === dead) continue
      const there = watchers.includes(a) || a === killer || a.distanceTo(dead.state) <= 6
      const what = !there ? `Heard that ${name} is dead.`
        : ownHand ? `Saw ${name} dead by their own hand.`
        : killer && killer !== dead ? (a === killer ? `Killed ${name}.` : `Saw ${killer.state.name} kill ${name}.`)
        : `Saw ${name} die.`
      const close = a.state.relationships.some((r) => r.agentId === dead.state.id && r.strength >= 60)
      this.omen(a, 'death', close ? 14 : 5, what)
    }
  }

  private wonder(event: SimulationEvent): void {
    const target = this.deps.getAgents().find((a) => a.state.id === event.targetId)
    const name = target?.state.name ?? 'someone'
    const seen: Record<string, [number, number, string, string]> = {
      // [weight for the one it happened to, for those who saw, what they felt, what the others saw]
      resurrect: [45, 34, 'Was dead, and is not. Remembers nothing but being called back.', `Saw ${name}, who was dead, get up and breathe.`],
      heal: [30, 18, 'The hurt closed all at once, with nobody touching it.', `Saw ${name}'s injuries close all at once, with nobody touching them.`],
      bless: [20, 8, 'Felt something settle over them, warm and attentive.', `Saw ${name} change in a moment, as if something had leaned down to them.`],
      smite: [26, 20, 'Was struck by nothing anyone could see.', `Saw ${name} struck down by nothing at all.`],
      manifest: [24, 24, 'Saw something stand over the whole village.', 'Saw something stand over the whole village.'],
      weather: [9, 9, 'The sky changed all at once, as if at a word.', 'The sky changed all at once, as if at a word.'],
    }
    const what = seen[event.outcome ?? '']
    if (!what) return
    const [own, watched, felt, sawIt] = what
    for (const agent of this.folk()) {
      if (agent === target) this.omen(agent, 'wonder', own, felt)
      else if (!target || agent.distanceTo(target.state) <= 10) this.omen(agent, 'wonder', watched, sawIt)
      else this.omen(agent, 'wonder', watched * 0.3, `Heard it told: ${sawIt.replace(/^Saw /, 'that someone saw ')}`)
    }
  }

  public update(): void {
    const now = this.deps.getAbsoluteMinute()
    const hour = Math.floor(now / 60)
    if (hour === this.lastHour) return
    this.lastHour = hour
    this.hardship()
    const hourOfDay = Math.floor(this.deps.getMinuteOfDay() / 60)
    for (const agent of this.folk()) {
      this.fade(agent)
      if (hourOfDay >= 0 && hourOfDay < 5) this.dream(agent)
      if (agent.state.creed) this.live(agent, hourOfDay)
      else this.maybeBelieve(agent)
    }
  }

  // Weather and want press hour by hour, and press harder the longer they last.
  private hardship(): void {
    const weather = this.deps.simManager.getWeather().condition
    this.badHours = weather === 'rain' || weather === 'storm' ? this.badHours + 1 : Math.max(0, this.badHours - 2)
    const headline = worldConditions.headline.toLowerCase()
    for (const a of this.folk()) {
      if (this.badHours > 2 && (weather === 'rain' || weather === 'storm')) {
        this.omen(a, 'sky', Math.min(8, this.badHours) * 0.12, `${weather === 'storm' ? 'Another storm' : 'Still raining'}: hours on end of it.`)
      }
      if (a.state.needs.hunger > 70) this.omen(a, 'harvest', 0.4, 'Went hungry, again.')
      if (a.state.health < 45) this.omen(a, 'sickness', 0.5, 'Has not been well in body.')
      if (!headline) continue
      if (/famine|harvest|hunger|drought/.test(headline)) this.omen(a, 'harvest', 0.25, worldConditions.headline)
      else if (/plague|sick|fever/.test(headline)) this.omen(a, 'sickness', 0.3, worldConditions.headline)
      else if (/winter|storm|frost|flood/.test(headline)) this.omen(a, 'sky', 0.25, worldConditions.headline)
      else this.omen(a, 'unseen', 0.15, worldConditions.headline)
    }
  }

  private fade(agent: Agent): void {
    const keep = Math.pow(0.5, 1 / HALF_LIFE_HOURS)
    for (const entry of Object.values(agent.state.omens ?? {})) entry!.weight *= keep
  }

  // What weighs on a person comes back at night, now and then, as something that seems to be sent.
  private dream(agent: Agent): void {
    const [theme, entry] = this.strongest(agent)
    if (!theme || !entry || entry.weight < 10 || Math.random() > (entry.weight + (100 - agent.state.sanity)) / 1500) return
    const what = `Dreamed about ${THEMES[theme].about}, and woke certain the dream was sent.`
    this.omen(agent, theme, 8, what)
    this.omen(agent, 'dream', 6, what)
    sanityLog.set(agent.state, Math.max(20, agent.state.sanity - 3), 'nightmare', 'A dream that seemed to be sent')
    this.record(agent, 'vivid_dream', `${agent.state.name}: ${what}`)
  }

  private strongest(agent: Agent): [OmenTheme | undefined, { weight: number; seen: string[] } | undefined] {
    const best = (Object.entries(agent.state.omens ?? {}) as [OmenTheme, { weight: number; seen: string[] }][]).sort((a, b) => b[1].weight - a[1].weight)[0]
    return best ? best : [undefined, undefined]
  }

  // The heaviest things on this mind, of every kind, so that unlike troubles can be read as one.
  private lived(agent: Agent): string[] {
    const omens = (Object.values(agent.state.omens ?? {}) as { weight: number; seen: string[] }[]).filter((o) => o.weight >= 4).sort((a, b) => b.weight - a.weight).slice(0, 3)
    return [...new Set(omens.flatMap((o, i) => o.seen.slice(i === 0 ? -4 : -2)))]
  }

  private record(agent: Agent, outcome: string, description: string): string {
    const event = this.deps.eventBus.emit({
      type: 'belief', agentId: agent.state.id, actionType: ActionType.PRAY, outcome,
      description, causationIds: [], worldStateDelta: {}, observers: [agent.state.id],
    })
    agent.addRecentMemory(event)
    return event.id
  }

  // A turn in someone's belief is a chapter of the village's story: kept secret until the end, with only what
  // a neighbour might have noticed written down at the time (see Witness).
  private chapter(agent: Agent, kind: 'belief_formed' | 'belief_deepened' | 'belief_joined' | 'belief_abandoned', facts: string, eventId: string): void {
    this.deps.story.queueStoryMoment(kind, 'A Private Belief', facts, agent.state.id, eventId)
  }

  private maybeBelieve(agent: Agent): void {
    const s = agent.state
    const [theme, entry] = this.strongest(agent)
    if (!theme || !entry || entry.weight < BELIEVE_AT || s.obsession || (s.cult && !s.cult.id.startsWith('cult_christian_'))) return
    if (Math.random() > Math.min(0.2, (entry.weight - BELIEVE_AT) / 120 + 0.02)) return
    if (!this.deps.aiProvider?.isAvailable() || !this.deps.canStartSharedLLMRequest()) return

    // held in place while the model is asked, so the same person is not asked twice
    const places = this.deps.world.getBuildings().map((b) => b.name)
    const creed: Creed = {
      theme, power: '', belief: '', practice: '', place: '', cultName: '', strength: 0,
      since: this.deps.getAbsoluteMinute(), rites: 0, sinceRite: 0, lastRiteDay: 0,
    }
    s.creed = creed
    const prompt = `You are ${s.name}, ${(s.currentJob ?? 'villager').toLowerCase()} in a small New England village in the 1920s. ${s.beliefSystem.religiousStance === 'atheist' ? 'You have never believed in anything, which makes this harder to admit.' : ''}
Lately you cannot stop thinking about ${THEMES[theme].about}. What you have seen for yourself:
${this.lived(agent).map((line) => `- ${line}`).join('\n')}
${theme === 'wonder' ? 'You have begun to believe that something did this, that it can do more, and that it is owed. You may feel gratitude, awe or fear.' : 'You have begun to believe there is something behind it that wants something.'} Put it in your own words.
Places in the village: ${places.join('; ')}.`
    this.deps.beginSharedLLMRequest()
    void (async () => {
      try {
        const answer = await this.deps.runLLMRequestWithRetry(s.id, `${s.name} private belief`, () => this.deps.aiProvider!.formBelief(s.name, prompt), 2)
        Object.assign(creed, answer)
      } catch (error) {
        if (this.deps.isAgentRefreshCancellation(error)) { s.creed = undefined; return }
      } finally {
        this.deps.endSharedLLMRequest()
      }
      creed.power ||= THEMES[theme].fallback
      creed.belief ||= `It is not chance. ${creed.power} wants something of me.`
      creed.practice ||= THEMES[theme].rite
      creed.place = places.find((p) => p === creed.place) ?? places[Math.floor(Math.random() * places.length)] ?? ''
      creed.cultName ||= `those who answer ${creed.power}`
      creed.strength = 22 + Math.min(18, entry.weight - BELIEVE_AT)
      entry.weight *= 0.5
      const facts = `${s.name} has come to believe: "${creed.belief}" They mean to appease ${creed.power} by ${creed.practice} at ${creed.place}.`
      this.chapter(agent, 'belief_formed', facts, this.record(agent, 'formed', facts))
    })()
  }

  // A creed is lived: a rite each evening, then a judgement on what came after it.
  private live(agent: Agent, hourOfDay: number): void {
    const s = agent.state
    const creed = s.creed!
    if (!creed.belief) return // still being put into words
    const day = this.deps.getCurrentDay()
    if (hourOfDay === RITE_HOUR && creed.lastRiteDay !== day && !s.madness) {
      this.judge(agent, creed)
      creed.lastRiteDay = day
      creed.rites++
      creed.sinceRite = 0
      this.startRite(agent, {
        action: 'pray', target: creed.place, reasoning: `${creed.practice}, for ${creed.power}`,
        dialogue: '', emotionalState: 'determined', durationMinutes: 45,
      } as AgentAction)
      const id = this.record(agent, 'rite', `${s.name} went to ${creed.place} to appease ${creed.power}: ${creed.practice}.`)
      // someone may notice what is done, though not why
      const near = this.folk().some((other) => other !== agent && agent.distanceTo(other.state) <= 6)
      if (near && creed.rites % 3 === 1) this.deps.story.queueStoryMoment('sign', 'Seen at Dusk', `${s.name} was seen at ${creed.place} in the evening, ${creed.practice}. Asked nothing, and offered no reason.`, s.id, id)
    }
    if (creed.strength >= CONFIDE_AT) this.confide(agent, creed)
  }

  private judge(agent: Agent, creed: Creed): void {
    if (creed.rites === 0) return
    const before = creed.strength
    if (creed.sinceRite < 1) creed.strength += 7 // quiet after the rite: it was heard
    else if (creed.sinceRite < 12) creed.strength += 4 // not yet enough: it wants more
    else creed.strength += 10 // worse: it is angry, and they were right about it all along
    // doubt: the cautious, and those of another faith, let some of it go
    creed.strength -= agent.state.personality.caution * 5 + (agent.state.beliefSystem.religiousStance === 'atheist' ? 4 : 0)
    creed.strength = Math.max(0, Math.min(100, creed.strength))
    if (creed.strength <= 8) {
      const facts = `${agent.state.name} has stopped going to ${creed.place}, and no longer believes anything is listening.`
      this.chapter(agent, 'belief_abandoned', facts, this.record(agent, 'abandoned', facts))
      agent.state.creed = undefined
    } else if (before < CONFIDE_AT && creed.strength >= CONFIDE_AT) {
      const facts = `${agent.state.name} is now sure of ${creed.power}, and cannot bear to be alone with it.`
      this.chapter(agent, 'belief_deepened', facts, this.record(agent, 'deepened', facts))
    }
  }

  private confide(agent: Agent, creed: Creed): void {
    const mine = agent.state.cult
    const leads = mine && !mine.id.startsWith('cult_christian_') && (mine.role === 'leader' || mine.role === 'founder')
    // speaking of it takes nerve: not two days running
    if (creed.lastConfided && this.deps.getCurrentDay() - creed.lastConfided < 2) return
    const near = agent.getNearbyAgents(this.folk()).filter((other) =>
      other !== agent && !other.state.demon && !other.state.outsider && other.state.alive &&
      !(other.state.cult && !other.state.cult.id.startsWith('cult_christian_')))
    if (near.length === 0) {
      if (!mine?.id.startsWith('cult_omen_') && creed.strength >= ALONE_AT) this.found(agent, creed)
      return
    }
    // whoever has felt something of the same is told first
    const other = near.sort((a, b) => (b.state.omens?.[creed.theme]?.weight ?? 0) - (a.state.omens?.[creed.theme]?.weight ?? 0))[0]
    creed.lastConfided = this.deps.getCurrentDay()
    const bond = agent.state.relationships.find((r) => r.agentId === other.state.id)?.strength ?? 40
    const shared = other.state.omens?.[creed.theme]?.weight ?? 0
    // a place in the church is something to give up
    const churched = other.state.cult?.id.startsWith('cult_christian_') ? other.state.beliefSystem.faith / 400 : 0
    const chance = Math.max(0.02, Math.min(0.5, (bond - 35) / 200 + shared / 60 + this.openness(other, creed.theme) * 0.12 + (creed.strength - CONFIDE_AT) / 200 - other.state.personality.caution * 0.2 - churched))
    this.omen(other, creed.theme, 6, `${agent.state.name} spoke in private of ${creed.power}.`)
    if (Math.random() >= chance) {
      creed.strength -= 3
      this.record(other, 'refused', `${agent.state.name} spoke to ${other.state.name} of ${creed.power}. ${other.state.name} would not hear it.`)
      return
    }
    // a member brings others into the group they are already in, rather than founding it a second time
    const belongs = leads || mine?.id.startsWith('cult_omen_')
    if (!belongs && !this.found(agent, creed)) return
    if (this.joinCult(other, agent, creed.power)) {
      other.state.creed = { ...creed, strength: creed.strength * 0.7, rites: 0, sinceRite: 0, lastRiteDay: 0, lastConfided: this.deps.getCurrentDay() }
      const facts = `${other.state.name} listened to ${agent.state.name}, and now believes in ${creed.power} too.`
      this.chapter(other, 'belief_joined', facts, this.record(other, 'joined', facts))
    }
  }

  private found(agent: Agent, creed: Creed): boolean {
    const id = this.record(agent, 'founded', `${agent.state.name} has given what they believe a name: ${creed.cultName}.`)
    return this.foundCult(agent, creed.cultName, creed.power, id)
  }
}
