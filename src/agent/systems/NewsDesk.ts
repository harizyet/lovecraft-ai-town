import { Agent } from '@/agent/Agent'
import { SimulationEvent } from '@/types'
import { SystemDeps } from './SystemDeps'

// The village paper's newsroom. It watches what happens and decides what is news. The newspaper only ever
// prints what the village could publicly know (the chronicle, in its Lovecraftian voice, tells the truth
// behind it), so the desk is fed the public facts of each event and nothing secret:
//   - a death            -> an obituary
//   - a court's verdict  -> a news report
//   - an assembly vote   -> a council report
//   - a crisis that ends -> a news report on how it was met
//   - an outsider comes  -> a news report
//   - a rumour that has gone round (nearly) the whole village -> a tabloid piece
//   - each morning       -> a column of notices and advertisements
// Writing is done by StorySystem (the model in a house style, or a plain template without it).

export class NewsDesk {
  private obituaried = new Set<string>()
  private tabloidRumours = new Set<string>()
  private lastNoticesDay = 0
  private lastTabloidDay = 0
  private lastRumourCheck = -1
  private lastDigestDay = 0
  // What the village heard of, by day, for the evening column; and how widely each rumour had spread when the
  // last column was written, so the next one can say what has moved since.
  private dayItems: { day: number; text: string }[] = []
  private reachAtDigest = new Map<string, number>()
  private seenRumours = new Map<string, number>()
  // What the desk has seen of killings, so that a death is reported as what it was (a murder, or a mob's work)
  // and not by the bare id the combat code leaves on the death record.
  private mobs = new Map<string, { cultName: string; members: string[]; at: number }>()
  private killings = new Map<string, { killerId: string; sacrifice: boolean; eventId: string; instant?: boolean; named?: boolean }>()
  // Buildings the Entity has brought down lately (the ruins are a clue the village can see), and those the court has tried.
  private ruins: { name: string; minute: number }[] = []
  private tried = new Set<string>()
  // set by the manager: whether a death has come out (a body nobody uninvolved has found is only a missing villager)
  public isFound: (victimId: string) => boolean = () => true
  private missing = new Set<string>()
  private pendingDeaths: { event: SimulationEvent; minute: number }[] = []

  // Saves: what the desk has already reported, so a reloaded village is not told its own news twice.
  public exportState(): Record<string, unknown> {
    return {
      obituaried: Array.from(this.obituaried),
      tabloidRumours: Array.from(this.tabloidRumours),
      lastNoticesDay: this.lastNoticesDay,
      lastTabloidDay: this.lastTabloidDay,
      lastDigestDay: this.lastDigestDay,
      dayItems: this.dayItems,
      reachAtDigest: Array.from(this.reachAtDigest.entries()),
      seenRumours: Array.from(this.seenRumours.entries()),
      mobs: Array.from(this.mobs.entries()),
      killings: Array.from(this.killings.entries()),
    }
  }

  public importState(saved: any): void {
    if (!saved) return
    this.obituaried = new Set(saved.obituaried ?? [])
    this.tabloidRumours = new Set(saved.tabloidRumours ?? [])
    this.lastNoticesDay = saved.lastNoticesDay ?? 0
    this.lastTabloidDay = saved.lastTabloidDay ?? 0
    this.lastDigestDay = saved.lastDigestDay ?? 0
    this.dayItems = saved.dayItems ?? []
    this.reachAtDigest = new Map(saved.reachAtDigest ?? [])
    this.seenRumours = new Map(saved.seenRumours ?? [])
    this.mobs = new Map(saved.mobs ?? [])
    this.killings = new Map(saved.killings ?? [])
  }

  constructor(private deps: SystemDeps, private getNarrativeFacts: (kind: string) => string | null) {}

  public onEvent(event: SimulationEvent): void {
    switch (event.type) {
      case 'death': this.pendingDeaths.push({ event, minute: this.deps.getAbsoluteMinute() }); break
      case 'cult_mob': this.mobFormed(event); break
      case 'cult_alliance':
      case 'cult_war': this.note(event.description); break
      case 'attack': if (event.outcome === 'death' && event.targetId) this.killings.set(event.targetId, { killerId: event.agentId, sacrifice: Boolean((event.worldStateDelta as { cultSacrifice?: boolean } | undefined)?.cultSacrifice), eventId: event.id, instant: Boolean((event.worldStateDelta as { instantKill?: boolean } | undefined)?.instantKill) }); break
      case 'destroy_building': {
        if (this.agent(event.agentId)?.state.demon) this.ruins.push({ name: event.description.replace(/^.* destroyed /, ''), minute: this.deps.getAbsoluteMinute() })
        break
      }
      case 'earthquake': this.note(event.description); break
      case 'wedding': this.note(event.description.replace(/agent_\d+/g, (id) => this.agent(id)?.state.name ?? 'someone')); break
      case 'court_resolution': this.verdict(event); break
      case 'court_cancelled':
      case 'court_witness_discredited':
        if (event.outcome === 'no_witness' || event.outcome === 'witness_discredited' || event.outcome === 'discredited') this.caseNews(event)
        break
      case 'court_discredit_failed': this.note(event.description.replace(/agent_\d+/g, (id) => this.agent(id)?.state.name ?? 'someone')); break
      case 'policy_resolution': this.council(event); break
      case 'world_event': if (event.outcome?.endsWith('_ended')) this.eventEnded(event); break
      default: break
    }
  }

  private note(text: string): void {
    this.dayItems.push({ day: this.deps.getCurrentDay(), text })
    if (this.dayItems.length > 60) this.dayItems.splice(0, this.dayItems.length - 60)
  }

  private agent(id: string | undefined): Agent | undefined {
    return id ? this.deps.getAgents().find((a) => a.state.id === id) : undefined
  }

  private describe(a: Agent): string {
    const s = a.state
    const friends = s.relationships.filter((r) => r.strength >= 60).sort((x, y) => y.strength - x.strength).slice(0, 3)
      .map((r) => this.agent(r.agentId)?.state.name).filter(Boolean)
    const spouse = s.marriedTo ? this.agent(s.marriedTo) : undefined
    const married = spouse ? `, ${spouse.state.gender === 'female' ? 'wife' : 'husband'} of ${spouse.state.name}` : ''
    return `${s.name}, the village's ${(s.currentJob ?? 'villager').toLowerCase()}${married}${friends.length ? `, a friend of ${friends.join(' and ')}` : ''}`
  }

  // What the village would say of someone's standing, in words: the number is the game's, not the village's.
  private standing(a: Agent): string {
    const r = a.state.reputation
    return r >= 70 ? 'widely respected' : r >= 45 ? 'well thought of' : r >= 20 ? 'known to most, remarked on by few' : 'of little account in the village'
  }

  // Where the body was found, by a name the village uses.
  private placeOf(a: Agent): string {
    const x = Math.round(a.state.position.x)
    const y = Math.round(a.state.position.y)
    const inside = this.deps.world.getBuildingAt(x, y)
    if (inside) return `inside ${inside.name}`
    let best: { name: string; d: number } | undefined
    for (const b of this.deps.world.buildings.values()) {
      const d = Math.hypot(x - (b.position.x + b.size.x / 2), y - (b.position.y + b.size.y / 2))
      if (d <= 7 && (!best || d < best.d)) best = { name: b.name, d }
    }
    return best ? `out of doors, near ${best.name}` : 'out of doors'
  }

  private timeOfDay(minute: number): string {
    const h = Math.floor((((minute % 1440) + 1440) % 1440) / 60)
    return h < 5 ? 'in the small hours' : h < 8 ? 'at first light' : h < 12 ? 'in the morning' : h < 17 ? 'in the afternoon' : h < 20 ? 'towards evening' : 'at night'
  }

  // The people who were there, and whether a mind that has seen such a thing can be trusted to say what it saw.
  private witnessLine(deceased: Agent, killerId: string): { names: string[]; line: string } {
    const ids = deceased.state.lastDeath?.witnessIds ?? []
    const folk = ids.map((id) => this.agent(id)).filter((a): a is Agent => Boolean(a && a.state.id !== killerId && !a.state.demon))
    const names = folk.map((a) => (a.state.alive && !a.isInsane() ? a.state.name : `${a.state.name}, who is ${a.state.alive ? 'in no state to give a clear account' : 'now dead'}`))
    return { names, line: names.length ? `Seen by: ${names.join('; ')}.` : 'Nobody is known to have seen it done.' }
  }

  // Everything else the paper is told must be said plainly of a person; of the Entity, only what could be seen.
  private entityFacts(deceased: Agent, entity: Agent, killing: { instant?: boolean }): string {
    const now = this.deps.getAbsoluteMinute()
    const w = this.witnessLine(deceased, entity.state.id)
    const ruins = this.ruins.filter((r) => now - r.minute <= 360).map((r) => r.name)
    return [
      `${this.describe(deceased)}, ${this.standing(deceased)}, was found dead ${this.placeOf(deceased)}, ${this.timeOfDay(now)}.`,
      `The manner of the death: ${killing.instant ? 'a single terrible blow' : 'terrible wounds, as of repeated blows from something of great strength'}.`,
      `NOTE (for the writer; do not repeat it in the piece): the killer was NOT a villager and not anyone the village knows. Never give it a name, a trade, a home, a family, a history, a reputation or a gender, and never say it is "a resident" or "a man"; call it only "something", "a thing" or "a figure", and do not list what it lacks.`,
      `What could be seen of it: ${w.names.length ? 'those who saw it speak of something very large and wrong in its shape, that did not keep to the roads and went through hedges and walls; their accounts disagree and cannot be relied on.' : 'nothing; nobody saw it.'}`,
      w.line,
      ruins.length ? `Separately from the body: the walls of ${ruins.join(', ')} were found brought down, not burned. (Buildings only: not the body.)` : '',
      `NOTE: not known: what it was, where it came from, why it killed. Say plainly that these are not known. No constable, court or other official has anything to report; name no official, and quote no one.`,
    ].filter(Boolean).join('\n')
  }

  private mobFormed(event: SimulationEvent): void {
    const d = (event.worldStateDelta ?? {}) as { cultName?: string; memberIds?: string[] }
    const target = this.agent(event.targetId)
    const members = (d.memberIds ?? []).map((id) => this.agent(id)).filter((a): a is Agent => Boolean(a))
    if (!target || members.length === 0) return
    this.note(`It is whispered that a company of villagers has set out together against ${target.state.name}.`)
    this.mobs.set(target.state.id, { cultName: d.cultName ?? 'their cult', members: members.map((m) => m.state.id), at: this.deps.getAbsoluteMinute() })
    this.deps.story.queueStoryMoment(
      'cult_mob',
      `A mob gathers against ${target.state.name}`,
      `${members.map((m) => `${m.state.name} (${(m.state.currentJob ?? 'villager').toLowerCase()})`).join(', ')}, all of ${d.cultName ?? 'a cult'}, have formed a mob and set out together to attack ${target.state.name}, ${this.describeBeliefs(target)}. ${event.description}`,
      members[0].state.id,
      event.id
    )
  }

  private describeBeliefs(a: Agent): string {
    const stance = a.state.beliefSystem.religiousStance
    return stance === 'atheist' ? 'who professes no god and says so' : stance === 'nonbeliever' ? 'who will not take up any religion' : 'a villager of no particular faith'
  }

  /** Deaths seen but not yet written up (the village's end waits for the last of them). */
  /** Killings the Gazette has printed with the killer named, which it only does on the word of witnesses. */
  public publicKillings(): { victimId: string; victimName: string; killerId: string; killerName: string }[] {
    const out: { victimId: string; victimName: string; killerId: string; killerName: string }[] = []
    for (const [victimId, k] of this.killings) {
      if (!this.obituaried.has(victimId) || k.sacrifice || !k.named) continue
      const killer = this.agent(k.killerId)
      const victim = this.agent(victimId)
      if (!killer || !victim || killer.state.demon || killer.state.outsider) continue
      out.push({ victimId, victimName: victim.state.name, killerId: k.killerId, killerName: killer.state.name })
    }
    return out
  }

  public hasPendingDeaths(): boolean { return this.pendingDeaths.some((p) => this.isFound(p.event.agentId)) }

  /** Reports the deaths that were seen last tick, by which time the killing (if there was one) is on record. */
  private flushDeaths(): void {
    if (this.pendingDeaths.length === 0) return
    const now = this.deps.getAbsoluteMinute()
    // a body not yet found is not yet news: after half a day the village only notices that someone is missing
    for (const p of this.pendingDeaths) {
      const gone = this.agent(p.event.agentId)
      if (gone && !this.isFound(gone.state.id) && now - p.minute >= 12 * 60 && !this.missing.has(gone.state.id)) {
        this.missing.add(gone.state.id)
        this.note(`${gone.state.name} has not been seen since ${this.timeOfDay(p.minute)} yesterday, and nobody can say where they have gone.`)
        this.deps.story.queueArticle('notices', 'news_notices', `${gone.state.name} is missing`, `${this.describe(gone)} has not been seen for half a day, and no one knows where they went. Nobody has found them, and nothing is known of what became of them. Do not say they are dead or guess a cause.`, 'narrative', gone.state.id)
      }
    }
    const ready = this.pendingDeaths.filter((p) => now > p.minute && this.isFound(p.event.agentId))
    if (ready.length === 0) return
    this.pendingDeaths = this.pendingDeaths.filter((p) => !ready.includes(p))
    for (const { event } of ready) this.death(event)
  }

  private death(event: SimulationEvent): void {
    const deceased = this.agent(event.agentId)
    if (!deceased || this.obituaried.has(deceased.state.id)) return
    if (deceased.state.demon || deceased.state.outsider) return
    this.obituaried.add(deceased.state.id)
    const killing = this.killings.get(deceased.state.id)
    const killer = killing ? this.agent(killing.killerId) : undefined
    const mob = this.mobs.get(deceased.state.id)
    const mobKill = Boolean(mob && killer && mob.members.includes(killer.state.id))
    const suicide = Boolean((event.worldStateDelta as { suicide?: boolean } | undefined)?.suicide)
    const byEntity = Boolean(killer?.state.demon)
    // the paper names a killer only if someone saw it done
    const seen = Boolean(killer) && this.witnessLine(deceased, killer!.state.id).names.length > 0
    if (killing && seen && !byEntity && !killing.sacrifice && !suicide) killing.named = true
    let cause: string
    if (byEntity) cause = 'was found dead, killed by something that nobody in the village can name'
    else if (killing?.sacrifice) cause = 'was found dead, and the village could not say how'
    else if (suicide) cause = 'died by their own hand, in a dark hour'
    else if (killer && !seen) cause = 'was killed, and nobody saw by whom'
    else if (killer) {
      const others = mobKill ? mob!.members.filter((id) => id !== killer.state.id).map((id) => this.agent(id)?.state.name).filter(Boolean) : []
      cause = mobKill
        ? `was set upon and killed by a mob, which had gone looking for ${deceased.state.gender === 'female' ? 'her' : 'him'}: ${killer.state.name}${others.length ? ` with ${others.join(' and ')}` : ''}, all followers of ${mob!.cultName}, for ${deceased.state.name} would take up no religion`
        : `was killed by ${killer.state.name}, ${(killer.state.currentJob ?? 'villager').toLowerCase()} of the village`
    } else cause = event.description.replace(/agent_\d+/g, (id) => this.agent(id)?.state.name ?? 'someone').replace(/^.*? has (been killed by|died, killed by)/, 'was killed by')
    this.note(`${deceased.state.name}, the village's ${(deceased.state.currentJob ?? 'villager').toLowerCase()}, is dead. As the village has it, ${deceased.state.name} ${cause}.`)
    this.deps.story.queueArticle(
      'obituary',
      'news_obituary',
      `Obituary: ${deceased.state.name}`,
      `The deceased: ${this.describe(deceased)}, ${this.standing(deceased)}.\nWhat is publicly known of the death: ${deceased.state.name} ${cause}.\n${byEntity ? this.entityFacts(deceased, killer!, killing!) : `Found ${this.placeOf(deceased)}, ${this.timeOfDay(this.deps.getAbsoluteMinute())}.`}\nNOTE: nothing is known of their family beyond what is stated here; name no relatives.`,
      deceased.state.id,
      event.id
    )
    if (killer && !killing!.sacrifice) {
      // a killing is the day's news in its own right, and a story for the chronicle
      this.deps.story.queueArticle(
        'news',
        'news_killing',
        `${deceased.state.name} slain`,
        byEntity
          ? this.entityFacts(deceased, killer, killing!)
          : [
              `${this.describe(deceased)}, ${cause}.`,
              `Found ${this.placeOf(deceased)}, ${this.timeOfDay(this.deps.getAbsoluteMinute())}. ${this.witnessLine(deceased, killer.state.id).line}`,
              !seen ? 'Who did it is not known.' : mobKill ? 'It was the work of several villagers acting together, and no court or constable had any hand in it.' : this.tried.has(killer.state.id) ? `The village court has sat on ${killer.state.name}.` : `Nobody has been charged, and no court has yet sat on it.`,
              seen ? `The killer: ${this.describe(killer)}, ${this.standing(killer)}.` : 'The killer is not known. Name no one and suggest no one.',
              'NOTE: not known: the motive and the method, unless stated above. Say plainly that they are not known. Name no official, and quote no one.',
            ].join('\n'),
        seen ? killer.state.id : deceased.state.id,
        event.id
      )
      const grudge = deceased.state.relationships.find((r) => r.agentId === killer.state.id)
      this.deps.story.queueStoryMoment(
        mobKill ? 'mob_killing' : 'murder',
        mobKill ? `The mob that killed ${deceased.state.name}` : `${killer.state.name} kills ${deceased.state.name}`,
        mobKill
          ? `${[killer.state.name, ...mob!.members.filter((id) => id !== killer.state.id).map((id) => this.agent(id)?.state.name).filter(Boolean)].join(', ')}, followers of ${mob!.cultName}, hunted down and killed ${deceased.state.name}, ${this.describe(deceased)}, who ${this.describeBeliefs(deceased).replace(/^who /, '')}. ${event.description.replace(/agent_\d+/g, (id) => this.agent(id)?.state.name ?? 'someone')}`
          : `${killer.state.name}${killer.state.cult ? ` (of ${killer.state.cult.name})` : ''}, ${(killer.state.currentJob ?? 'villager').toLowerCase()}, killed ${deceased.state.name}, ${this.describe(deceased)}, ${this.describeBeliefs(deceased)}.${grudge ? ` Between them there had been ${grudge.strength < 40 ? 'bad blood' : 'a close acquaintance'}.` : ''}`,
        killer.state.id,
        killing!.eventId
      )
    }
  }

  private verdict(event: SimulationEvent): void {
    const accused = this.agent(event.agentId)
    const rumourId = (event.worldStateDelta as { rumourId?: string } | undefined)?.rumourId
    const rumour = rumourId ? this.deps.rumours.get(rumourId) : undefined
    this.tried.add(event.agentId)
    this.note(`The village court sat on ${accused?.state.name ?? 'a villager'} (${event.outcome}): ${event.description.replace(/agent_\d+/g, (id) => this.agent(id)?.state.name ?? 'someone')}`)
    this.deps.story.queueArticle(
      'news',
      'news_verdict',
      `The village court: ${accused?.state.name ?? 'a villager'}`,
      `The accused: ${accused ? this.describe(accused) : 'a villager'}.\nThe matter before the court: ${rumour?.text ?? 'a charge laid by the village'}\nThe court's decision (${event.outcome}): ${event.description}`,
      event.agentId,
      event.id
    )
  }

  private caseNews(event: SimulationEvent): void {
    const text = event.description.replace(/agent_\d+/g, (id) => this.agent(id)?.state.name ?? 'someone')
    this.note(text)
    this.deps.story.queueArticle('news', 'news_verdict', event.type === 'court_cancelled' ? 'A case falls through' : 'A witness is spoken against',
      `What the village is saying: ${text}\nReport only what is said and believed in the village, not what truly happened.`, event.agentId, event.id)
  }

  private council(event: SimulationEvent): void {
    const ballot = (event.worldStateDelta as { ballot?: string } | undefined)?.ballot
    this.note(`The assembly met and decided (${event.outcome}): ${event.description}`)
    this.deps.story.queueArticle(
      'news',
      'news_council',
      'The village assembly',
      `The assembly met and decided (${event.outcome}): ${event.description}` +
        (ballot ? `\n${ballot}\nQuote the speakers above, for and against, by name and exactly as given, and report the count.` : ''),
      event.agentId,
      event.id
    )
  }

  private eventEnded(event: SimulationEvent): void {
    const kind = event.outcome!.replace(/_ended$/, '')
    const facts = this.getNarrativeFacts(kind)
    if (!facts) return
    this.note(`A trouble that had troubled the village has passed: ${kind}.`)
    this.deps.story.queueArticle('news', 'news_event', 'A trouble has passed', facts, 'narrative', event.id)
  }

  public outsiderArrived(outsider: Agent, caller?: Agent): void {
    // nobody knows an Investigator yet: the village can only report a stranger
    if (outsider.state.outsider?.kind === 'investigator') {
      this.note('A stranger has arrived in the village from outside.')
      this.deps.story.queueArticle('news', 'news_arrival', 'A stranger in the village',
        'A stranger stepped off the coach in the village today. Nobody yet knows their name or their business, and they have given no account of either. Do not invent a name or a purpose for them.',
        outsider.state.id, '')
      return
    }
    this.note(`${outsider.state.name} has arrived in the village from outside${caller ? `, and ${caller.state.name} is said to have sent for ${outsider.state.gender === 'female' ? 'her' : 'him'}` : ''}.`)
    const role = "a diocesan Examiner, sent by the bishop's office"
    this.deps.story.queueArticle(
      'news',
      'news_arrival',
      `Arrival in the village: ${outsider.state.name}`,
      `${outsider.state.name}, ${role}, arrived in the village today.${caller ? ` ${caller.state.name} is said to have sent for ${outsider.state.gender === 'female' ? 'her' : 'him'}.` : ''} The reason given is a matter of public concern in the village.`,
      outsider.state.id,
      ''
    )
  }

  /** Once a minute: a rumour that has gone round almost the whole village is the talk of the town. */
  public checkRumours(minute: number): void {
    const m = Math.floor(minute)
    if (m === this.lastRumourCheck) return
    this.lastRumourCheck = m
    this.flushDeaths()
    const day = this.deps.getCurrentDay()
    for (const r of this.deps.rumours.values()) if (!this.seenRumours.has(r.id)) this.seenRumours.set(r.id, day)
    if (this.seenRumours.size > 200) for (const id of Array.from(this.seenRumours.keys()).slice(0, 50)) this.seenRumours.delete(id)
    if (day === this.lastTabloidDay) return // at most one a day
    const living = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon).length
    if (living < 4) return
    for (const r of this.deps.rumours.values()) {
      if (this.tabloidRumours.has(r.id) || r.archived || r.heardBy.length < Math.max(4, Math.ceil(living * 0.7))) continue
      this.tabloidRumours.add(r.id)
      this.lastTabloidDay = day
      const believers = r.beliefs.filter((b) => b.stance === 'believer').length
      const deniers = r.beliefs.filter((b) => b.stance === 'denier').length
      const origin = r.provenance.description ? `claimed to come from: ${r.provenance.description}` : 'of no known source'
      this.deps.story.queueArticle(
        'tabloid',
        'news_tabloid',
        'The talk of the town',
        `The rumour that has gone round the village: "${r.text}"\nIt is ${origin}.\nIt has now reached ${r.heardBy.length} of the ${living} villagers; ${believers} are said to believe it and ${deniers} to scoff.\nIts present standing: ${r.status} (nobody has proved it).`,
        r.sourceAgentId ?? 'narrative',
        r.id
      )
      return
    }
  }

  /**
   * Late each evening: a roundup of the day's talk. It is written from the village's side of the fence, so
   * every item is something that was reported or heard, never the hidden truth behind it.
   */
  public eveningDigest(day: number, hour: number): void {
    if (hour < 22 || day === this.lastDigestDay) return
    this.lastDigestDay = day
    const living = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider).length
    const items = this.dayItems.filter((i) => i.day === day).map((i) => i.text)
    // rumours that came up today, or that spread to at least two more villagers
    const live = Array.from(this.deps.rumours.values()).filter((r) => !r.archived)
    const candidates = live.filter((r) => (this.seenRumours.get(r.id) ?? 0) === day || r.heardBy.length - (this.reachAtDigest.get(r.id) ?? 0) >= 2)
    // a story that has been retold appears in both tellings, the later one marked as such
    const stirring = candidates
      .sort((a, b) => b.heardBy.length - a.heardBy.length)
      .slice(0, 5)
    const rumourLines = stirring.map((r) => {
      const believers = r.beliefs.filter((b) => b.stance === 'believer').length
      const deniers = r.beliefs.filter((b) => b.stance === 'denier').length
      const told = r.origin === 'mutated' ? ' This is a later telling, altered from the first.' : ''
      return `Rumour: "${r.text}" Said to have reached ${r.heardBy.length} of the ${living} villagers; ${believers} are said to believe it and ${deniers} to doubt it. Nobody has proved it (${r.status}).${told}`
    })
    for (const r of live) this.reachAtDigest.set(r.id, r.heardBy.length)
    this.dayItems = this.dayItems.filter((i) => i.day >= day - 1)
    if (items.length === 0 && rumourLines.length === 0) return
    const facts = [...items.slice(0, 6).map((t) => `Reported: ${t}`), ...rumourLines].join('\n')
    this.deps.story.queueArticle('digest', 'news_digest', `The Day's Talk: day ${day}`, `${facts}\nDay ${day}.`, 'narrative', '')
  }

  /** Each morning from the second day: the column of notices and advertisements. */
  public dailyNotices(day: number, hour: number): void {
    if (day < 2 || hour < 6 || day === this.lastNoticesDay) return
    this.lastNoticesDay = day
    const folk = this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
    const trades = folk.map((a) => `${a.state.name}, ${(a.state.currentJob ?? 'villager').toLowerCase()}`).join('; ')
    const places = Array.from(this.deps.world.buildings.values()).map((b) => b.name).slice(0, 10).join('; ')
    const weather = this.deps.simManager.getWeather().condition
    this.deps.story.queueArticle(
      'notices',
      'news_notices',
      'Notices and Advertisements',
      `The villagers and their trades: ${trades}.\nPlaces in the village: ${places}.\nThe weather today: ${weather}.\nDay ${day}.`,
      'narrative',
      ''
    )
  }
}
