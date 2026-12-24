import { tracer } from '@/ai/Tracing'
import { routineByRules } from '@/utils/Routine'
import { Agent } from '@/agent/Agent'
import { AgentManager } from '@/agent/AgentManager'
import { LMStudioProvider } from '@/ai/AIProvider'
import { EventBus } from '@/interaction/EventBus'
import { GameMode, setMode } from '@/modes/GameMode'
import { SimulationManager } from '@/simulation/SimulationManager'
import { advanceDayNight, advanceWeather, weatherEvent } from '@/simulation/clock'
import { AgentState, DayNightCycle, SimulationConfig, SimulationEvent, StoryMoment, WeatherCondition, WeatherState } from '@/types'
import { World } from '@/world/World'
import { llmLog } from '@/monitor/llmLog'

export interface HeadlessOptions {
  seed: number
  endpoint: string
  model: string
  mode: GameMode
  days: number
  maxMinutes: number // real time
  whispers: string[] // "DAY|WHO|TEXT" or "DAY|WHO|TEXT|VOICE[|HOUR]" (HOUR defaults to 8): WHO is priest, leader (whoever leads a cult now), holdout (someone not yet in a cosmic cult), random or a job; VOICE names who is speaking (a god's name makes it a divine whisper, without one it is gossip); a bare text goes out on the next free morning
  investigatorDay: number // 0: only if the village's own troubles bring one
  entityPlayer: boolean // Entity mode: stand in for the player
  log: (line: string) => void
  write: (file: string, text: string) => void
}

const STEP_MS = 500 // simulated time per step: five game seconds, small enough that nobody skips a tile
const INQUIRY = new Set(['investigation', 'interrogation', 'court', 'court_statement', 'court_resolution', 'court_cancelled', 'investigator_suspicion', 'investigator_party', 'investigator_left', 'clue_found', 'death', 'belief'])
const NOTABLE = new Set(['belief', 'cult_ability', 'private_talk', 'sermon', 'sermon_urged', 'cult_formed', 'cult_recruitment', 'cult_dissolved', 'investigation', 'interrogation', 'court', 'investigator_party', 'investigator_left', 'death', 'attack', 'theft', 'destroy_building', 'cult_mob', 'cult_alliance', 'cult_war', 'clue_found', 'sign_seen', 'world_event', 'court_resolution', 'court_cancelled', 'court_witness_discredited', 'court_discredit_failed', 'court_witness_killed', 'policy_resolution', 'wedding', 'sanity_shaken', 'llm_watchdog'])
const STAGES = ['', 'unease', 'signs', 'discovery', 'revelation', 'catastrophe']

// The village without a screen: the same people and systems as the game, with the clock running as fast as the
// model can keep up with what happens.
export async function runHeadless(options: HeadlessOptions): Promise<void> {
  const config: SimulationConfig = {
    tickRate: 16, mapWidth: 60, mapHeight: 40, tileSize: 32, agentCount: 10,
    llmEndpoint: options.endpoint, llmModel: options.model, conversationChanceMultiplier: 2,
    rumourPropagationMultiplier: 2, inventedRumourProbability: 0.01, rumourExtremeBeliefProbability: 0.2, memoryBufferSize: 25,
  }
  setMode(options.mode)

  const world = new World(config.mapWidth, config.mapHeight)
  const eventBus = new EventBus()
  const states = new Map<string, AgentState>()
  const events: SimulationEvent[] = []
  const dayNight: DayNightCycle = { hour: 6, minute: 0, day: 1, isDaytime: true, brightness: 1 }
  let weather: WeatherState = { condition: 'clear', temperatureC: 24, hazardousOutdoors: false, changedAtMinute: 360 }
  let nextWeather = 480
  let simTime = 0
  tracer.setContext(() => ({ day: dayNight.day, hour: dayNight.hour }))

  const logEvent = (event: Omit<SimulationEvent, 'id' | 'timestamp'>): string => {
    const id = `event_${events.length}`
    events.push({ ...event, id, timestamp: simTime })
    eventBus.emit(event)
    return id
  }
  // what the village's systems ask of the game around them
  const host = {
    addAgent: (a: AgentState) => { states.set(a.id, a) },
    removeAgent: (id: string) => { states.delete(id) },
    getAgent: (id: string) => states.get(id),
    getAgentsArray: () => Array.from(states.values()),
    getConfig: () => config,
    getDayNight: () => dayNight,
    getWeather: () => weather,
    getSimTime: () => simTime,
    getEvents: () => events,
    logEvent,
    setWeatherByDivineIntervention: (condition: WeatherCondition) => {
      const previous = weather.condition
      weather = { ...weather, condition, hazardousOutdoors: condition === 'rain' || condition === 'storm' }
      nextWeather = (dayNight.day - 1) * 1440 + dayNight.hour * 60 + 180
      return previous
    },
  } as unknown as SimulationManager

  const when = () => `day ${dayNight.day} ${String(dayNight.hour).padStart(2, '0')}:${String(Math.floor(dayNight.minute)).padStart(2, '0')}`
  const inquiry: string[] = []
  let deaths = 0, exiles = 0, censusDay = 0
  eventBus.on('*', (event) => {
    const line = `${when()}  [${event.type}] ${event.description}`
    if (event.type === 'death') deaths++
    if (event.type === 'court_resolution' && /was exiled/.test(event.description)) exiles++
    if (NOTABLE.has(event.type)) options.log(line)
    if (INQUIRY.has(event.type)) inquiry.push(line)
  })

  const ai = new LMStudioProvider({ endpoint: options.endpoint, model: options.model, decisionTemperature: 0.3, dialogueTemperature: 0.8, timeout: 600_000 })
  for (let i = 0; i < 100 && !ai.isAvailable(); i++) await new Promise((r) => setTimeout(r, 100))
  if (!ai.isAvailable()) throw new Error(`No model answering at ${options.endpoint}`)

  world.generate(config.agentCount + 4)
  const village = new AgentManager(world, host, ai, eventBus)
  village.setIllustrator(null)
  village.initialize(config.agentCount)

  const moments = (): StoryMoment[] => village.getStoryMoments()
  const reported = new Set<string>()
  let stage = 0
  let ending: { kind: string; title: string; outcome: string } | null = null
  // a bare text is given the next free morning
  const whispers = options.whispers.map((w, i) => (/^\d+\|/.test(w) ? w : `${i + 1}|random|${w}`))
  let alderman = 0 // set when the village names an Alderman; the run then stops once it is told
  let playerDay = 0
  let sent = false
  const internals = village as unknown as {
    outsiderSystem: { createOutsider(kind: 'investigator'): unknown }
    religionSystem: { state: { unlockedNodes: string[]; demonSummonCredits: number; influence: number; godInterventionCredits: number } }
  }
  const whisper = (text: string, who: string, voice = 'a voice in the night') => {
    const living = host.getAgentsArray().filter((a) => a.alive && !a.demon && !a.outsider)
    // "leader" is whoever leads a cult at that moment: the voice follows the one who has heard it
    const leaders = living.filter((a) => a.cult && (a.cult.role === 'leader' || a.cult.role === 'founder') && !(a.cult.id.startsWith('cult_christian_') && a.cult.name === 'The Church of Christ'))
    // "holdout" is someone not yet in a cosmic cult
    const holdouts = living.filter((a) => !a.cult || (a.cult.id.startsWith('cult_christian_') && a.cult.name === 'The Church of Christ'))
    const fits = who.toLowerCase() === 'holdout'
      ? holdouts
      : who.toLowerCase() === 'leader'
      ? (leaders.length ? leaders : living.filter((a) => (a.currentJob ?? '').toLowerCase() === 'priest'))
      : living.filter((a) => (a.currentJob ?? '').toLowerCase() === who.toLowerCase())
    const bestow = /^bestow:(\w+)$/.exec(text)
    if (bestow) {
      for (const l of leaders) options.log(`${when()}  [bestow] ${l.name}: ${village.bestowLeaderGift(l.id, bestow[1]).message} (${bestow[1]})`)
      return
    }
    const pool = fits.length ? fits : living
    const target = pool[Math.floor(Math.random() * pool.length)]
    if (!target) return
    // "sermon:recruit", "sermon:secret" or "sermon:scheme" leans on a cult leader to speak of that, instead of whispering a rumour
    const sermon = /^sermon:(recruit|secret|scheme)$/.exec(text)
    if (sermon) { options.log(`${when()}  [whisper] to ${target.name}: ${village.directSermon(target.id, sermon[1] as 'recruit' | 'secret' | 'scheme').message}`); return }
    village.whisperRumour(text, target.id, 0.75, voice)
    options.log(`${when()}  [whisper] to ${target.name}: ${text}`)
  }
  const started = Date.now()

  const entry = (m: StoryMoment) =>
    `## Day ${Math.floor(m.createdAtMinute / 1440) + 1} — ${m.headline || m.title}\n_${m.format ?? 'chronicle'} · ${m.kind}_\n\n${m.status === 'sealed' ? m.truth : m.narrative}\n`
  const save = () => {
    const all = moments()
    const head = `# Village chronicle\n\n${ending ? `Ended: ${ending.title} (day ${dayNight.day})` : `Stopped at ${when()}, stage ${stage} (${STAGES[stage]})`}\n\n`
    options.write('chronicle.md', head + all.filter((m) => m.status === 'ready' && (m.format ?? 'chronicle') === 'chronicle').map(entry).join('\n'))
    options.write('gazette.md', all.filter((m) => m.status === 'ready' && (m.format ?? 'chronicle') !== 'chronicle').map(entry).join('\n'))
    options.write('sealed.md', all.filter((m) => m.status === 'sealed').map(entry).join('\n'))
    const cases = village.getCasebook()
    const clock = (m: number) => `day ${Math.floor(m / 1440) + 1} ${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`
    const casebook = cases.map((c) => [
      `## ${c.name}${c.role ? ` — ${c.role}` : ''} (arrived ${clock(c.arrivedMinute)}, ${c.status})`,
      ...c.story.map((n) => `- ${clock(n.minute)} _${n.kind}_: ${n.text}`),
      c.suspects.length ? `\nSuspects: ${c.suspects.map((x) => `${x.name} (${x.level}${x.convinced ? ', convinced' : ''})`).join(', ')}` : '',
      c.places.length ? `Places: ${c.places.map((x) => `${x.name}${x.confirmed ? ' (confirmed)' : ''}`).join(', ')}` : '',
      c.asked.length ? `Questioned: ${c.asked.join(', ')}` : '',
    ].filter(Boolean).join('\n')).join('\n\n')
    options.write('investigation.md', `### Outside investigators\n\n${casebook || 'No investigator ever came.'}\n\n### The village's own inquiries, courts, finds and deaths\n\n${inquiry.map((l) => `- ${l}`).join('\n') || 'None.'}\n`)
    // every model call by kind (count, time, failures) and by hour: what the village asked for, and how long it took
    options.write('llm.json', JSON.stringify({ ...llmLog.export(), calls: undefined, slowest: [...llmLog.calls].sort((a, b) => b.ms - a.ms).slice(0, 40).map((c) => ({ t: c.t, agent: c.agent, kind: c.kind, ms: c.ms, outcome: c.outcome, promptChars: c.prompt?.length })) }))
    const decisionLog = (globalThis as unknown as { window?: { __decisionLog?: unknown[] } }).window?.__decisionLog
    if (decisionLog) options.write('decisions.json', JSON.stringify(decisionLog))
    options.write('village.json', JSON.stringify({
      when: when(), seed: options.seed, stage, ending, telemetry: village.getTelemetry(), llm: village.getLLMQueryStats(), realMinutes: (Date.now() - started) / 60000,
      past: (village as unknown as { pastSystem: { state: { id: string } } }).pastSystem.state.id,
      people: host.getAgentsArray().map((a) => ({ name: a.name, job: a.currentJob, alive: a.alive, sanity: Math.round(a.sanity), cult: a.cult?.name, creed: a.creed && { power: a.creed.power, belief: a.creed.belief, strength: Math.round(a.creed.strength), rites: a.creed.rites }, omens: Object.fromEntries(Object.entries(a.omens ?? {}).map(([k, v]) => [k, Math.round(v!.weight)])) })),
    }, null, 1))
  }

  // By rule, a hungry villager eats. Planned meal times get skipped when earlier tasks run over, and a village left
  // to the plan alone starves. One meal in five hours at most, so that a famine is still felt.
  const fed = new Map<string, number>()
  const feed = () => {
    if (!routineByRules()) return
    const now = dayNight.day * 1440 + dayNight.hour * 60 + dayNight.minute
    for (const a of (village as unknown as { agents: Agent[] }).agents) {
      if (!a.state.alive || a.state.demon || a.isInsane() || a.state.needs.hunger < 60) continue
      if (now - (fed.get(a.state.id) ?? -Infinity) < 300) continue
      fed.set(a.state.id, now)
      a.eat(0)
    }
  }

  let lastLook = 0
  while (!ending && !(alderman && Date.now() - alderman > 60_000) && dayNight.day <= options.days && Date.now() - started < options.maxMinutes * 60_000) {
    // The clock runs freely when nothing is being asked of the model, and crawls while the model is busy, so
    // that what is decided still fits the moment it was asked about.
    const engine = (village as unknown as { decisionEngine: { state: { pendingDecisions: Map<string, unknown>; sharedLLMRequests: number; llmRequestInFlight: boolean; maxSharedLLMRequests: number } } }).decisionEngine.state
    const asking = Math.max(engine.pendingDecisions.size, engine.sharedLLMRequests) + (engine.llmRequestInFlight ? engine.maxSharedLLMRequests : 0)
    const step = asking >= engine.maxSharedLLMRequests ? STEP_MS / 20 : asking > 0 ? STEP_MS / 2 : STEP_MS
    simTime += step
    advanceDayNight(dayNight, step)
    const change = advanceWeather(weather, dayNight, nextWeather)
    if (change) {
      nextWeather = change.nextChangeMinute
      if (change.weather) {
        const previous = weather.condition
        weather = change.weather
        logEvent(weatherEvent(previous, weather, host.getAgentsArray().filter((a) => a.alive).map((a) => a.id)))
      }
    }
    village.update(step, simTime)
    feed()
    await new Promise((r) => (asking > 0 ? setTimeout(r, 40) : setImmediateLike(r)))

    // once a day: how far the cults have spread, and what it has cost
    if (dayNight.hour >= 6 && censusDay !== dayNight.day) {
      censusDay = dayNight.day
      const living = host.getAgentsArray().filter((a) => a.alive && !a.demon && !a.outsider)
      const sizes = new Map<string, number>() // by cult id: villagers can found cults that share a name
      const names = new Map<string, string>()
      for (const a of living) if (a.cult && !(a.cult.id.startsWith('cult_christian_') && a.cult.name === 'The Church of Christ')) { sizes.set(a.cult.id, (sizes.get(a.cult.id) ?? 0) + 1); names.set(a.cult.id, a.cult.name) }
      const top = [...sizes.entries()].sort((x, y) => y[1] - x[1])
      const inCult = [...sizes.values()].reduce((x, y) => x + y, 0)
      options.log(`${when()}  [census] ${living.length} living, ${inCult} in a cult (${Math.round((100 * inCult) / Math.max(1, living.length))}%); largest: ${top[0] ? `${names.get(top[0][0])} ${top[0][1]}` : 'none'}; ${sizes.size} cult${sizes.size === 1 ? '' : 's'}; ${deaths} dead, ${exiles} exiled so far`)
    }

    if (dayNight.hour >= 8) {
      for (let i = 0; i < whispers.length; i++) {
        const [day, who, text, voice, hour] = whispers[i].split('|')
        if (Number(day) !== dayNight.day || dayNight.hour < Number(hour || 8)) continue
        whisper(text, who, voice || undefined)
        whispers.splice(i--, 1)
      }
      if (options.investigatorDay && dayNight.day >= options.investigatorDay && !sent) {
        sent = true
        internals.outsiderSystem.createOutsider('investigator')
        options.log(`${when()}  [arrival] someone has sent outside for help`)
      }
      if (options.entityPlayer && playerDay !== dayNight.day) {
        playerDay = dayNight.day
        const god = internals.religionSystem.state
        god.unlockedNodes = ['bless', 'heal', 'speak', 'weather', 'smite', 'manifest', 'entity']
        god.godInterventionCredits = Math.max(god.godInterventionCredits, 3) // the script is never short of power
        god.influence = Math.max(god.influence, 20)
        if (dayNight.day === 1) village.beginEntityOpening()
        else {
          const living = host.getAgentsArray().filter((a) => a.alive && !a.demon && !a.outsider)
          const target = living[Math.floor(Math.random() * living.length)]
          // the dead are called back when there are any; otherwise the powers take turns
          const dead = host.getAgentsArray().find((a) => !a.alive && !a.demon && !a.outsider && !a.exiled)
          const power = dead ? 'resurrect' : (['heal', 'manifest', 'weather', 'smite'] as const)[dayNight.day % 4]
          const result = village.performGodAbility(power, dead?.id ?? target?.id)
          options.log(`${when()}  [power] ${power}: ${result.message}`)
        }
      }
    }
    if (options.entityPlayer && internals.religionSystem.state.demonSummonCredits > 0) {
      options.log(`${when()}  [power] summon: ${village.createDemon('Walk the village').message}`)
    }

    if (Date.now() - lastLook < 2000) continue
    lastLook = Date.now()
    const now = (village as unknown as { pacing: { stage: number } }).pacing.stage
    if (now !== stage) { stage = now; options.log(`${when()}  === stage ${stage}: ${STAGES[stage]} ===`) }
    for (const m of moments()) {
      if (m.status === 'pending' || reported.has(m.id)) continue
      reported.add(m.id)
      if (m.kind === 'alderman_named') alderman = Date.now()
      options.log(`${when()}  [${m.status === 'sealed' ? 'sealed' : m.format ?? 'chronicle'}] ${m.status === 'sealed' ? m.kind : m.headline || m.title}`)
    }
    if (!village.hasPendingDeaths()) ending = village.getEnding()
    save()
  }

  if (ending) {
    options.log(`${when()}  THE END: ${ending.title}`)
    village.recordEnding(ending)
  }
  // a village stopped by the day limit still gets its secrets told
  if (!ending) (village as unknown as { storySystem: { revealAll(past: string): void }; pastSystem: { reveal(): string } }).storySystem.revealAll((village as unknown as { pastSystem: { reveal(): string } }).pastSystem.reveal())
  // let the last entries be written
  for (let i = 0; i < 600 && village.hasPendingStory(); i++) await new Promise((r) => setTimeout(r, 500))
  save()
}

// yield to the network without the delay of a timer
function setImmediateLike(resolve: (value: unknown) => void): void {
  const channel = new MessageChannel()
  channel.port1.onmessage = () => { channel.port1.close(); resolve(undefined) }
  channel.port2.postMessage(null)
}

export type { Agent }
