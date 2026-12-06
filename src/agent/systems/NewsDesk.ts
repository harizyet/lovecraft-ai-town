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

  constructor(private deps: SystemDeps, private getNarrativeFacts: (kind: string) => string | null) {}

  public onEvent(event: SimulationEvent): void {
    switch (event.type) {
      case 'death': this.death(event); break
      case 'court_resolution': this.verdict(event); break
      case 'policy_resolution': this.council(event); break
      case 'world_event': if (event.outcome?.endsWith('_ended')) this.eventEnded(event); break
      default: break
    }
  }

  private agent(id: string | undefined): Agent | undefined {
    return id ? this.deps.getAgents().find((a) => a.state.id === id) : undefined
  }

  private describe(a: Agent): string {
    const s = a.state
    const friends = s.relationships.filter((r) => r.strength >= 60).sort((x, y) => y.strength - x.strength).slice(0, 3)
      .map((r) => this.agent(r.agentId)?.state.name).filter(Boolean)
    return `${s.name}, the village's ${(s.currentJob ?? 'villager').toLowerCase()}${friends.length ? `, a friend of ${friends.join(' and ')}` : ''}`
  }

  private death(event: SimulationEvent): void {
    const deceased = this.agent(event.agentId)
    if (!deceased || this.obituaried.has(deceased.state.id)) return
    if (deceased.state.demon || deceased.state.outsider) return
    this.obituaried.add(deceased.state.id)
    const cause = event.description
    this.deps.story.queueArticle(
      'obituary',
      'news_obituary',
      `Obituary: ${deceased.state.name}`,
      `The deceased: ${this.describe(deceased)}.\nWhat is publicly known of the death: ${cause}\nTheir standing in the village: reputation ${Math.round(deceased.state.reputation)} out of 100.`,
      deceased.state.id,
      event.id
    )
  }

  private verdict(event: SimulationEvent): void {
    const accused = this.agent(event.agentId)
    const rumourId = (event.worldStateDelta as { rumourId?: string } | undefined)?.rumourId
    const rumour = rumourId ? this.deps.rumours.get(rumourId) : undefined
    this.deps.story.queueArticle(
      'news',
      'news_verdict',
      `The village court: ${accused?.state.name ?? 'a villager'}`,
      `The accused: ${accused ? this.describe(accused) : 'a villager'}.\nThe matter before the court: ${rumour?.text ?? 'a charge laid by the village'}\nThe court's decision (${event.outcome}): ${event.description}`,
      event.agentId,
      event.id
    )
  }

  private council(event: SimulationEvent): void {
    const ballot = (event.worldStateDelta as { ballot?: string } | undefined)?.ballot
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
    this.deps.story.queueArticle('news', 'news_event', 'A trouble has passed', facts, 'narrative', event.id)
  }

  public outsiderArrived(outsider: Agent, caller?: Agent): void {
    const role = outsider.state.outsider?.kind === 'examiner' ? "a diocesan Examiner, sent by the bishop's office" : 'a police Inspector, come from the county'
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
    const day = this.deps.getCurrentDay()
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
