import type { SimulationEvent } from '@/types'

// The storylines of the village, kept like a git history: each notable event is a commit, and each thing that
// runs its own course (a cult, a relic, a rumour, a case, a vote...) is a branch that opens, moves and ends.

export type ThreadKind = 'cult' | 'voice' | 'relic' | 'rumour' | 'court' | 'world' | 'romance' | 'village'

export interface Point {
  id: string // the simulation event's id, which chronicles and articles also point back to
  t: number // absolute game minute
  thread: string
  text: string
  type: string
  who?: string[] // villagers it concerns
  cause?: string // the point that led to this one
  from?: string // for the first step of a branch: the point of the branch it grew out of
}

// What the recorder needs to know about the village as an event happens.
export interface Village {
  nameOf: (agentId: string) => string | undefined
  cultOf: (agentId: string) => string | undefined
  relic: (relicId: string) => { title: string; authorId: string; cultId?: string } | undefined
  rumour: (rumourId: string) => string | undefined
}

export interface Thread { key: string; kind: ThreadKind; label: string; ended?: number }

const MAX_POINTS = 1200

// Everyday traffic (talk, walking, work, hearing a rumour again) is left out.
const NOTABLE = new Set([
  'attack', 'death', 'theft', 'destroy_building', 'cult_formed', 'cult_recruitment', 'cult_bribery', 'cult_defection', 'cult_dissolved',
  'cult_leadership', 'cult_mob', 'cult_alliance', 'cult_war', 'cult_shrine_built', 'cult_request', 'cult_forsaken', 'cult_scheme_proposed', 'cult_scheme_witnessed', 'cult_devotion', 'estrangement', 'cult_blood_call',
  'obsession', 'relic_created', 'relic_discovered', 'relic_blessed', 'relic_blessing', 'relic_resolve', 'sanity_check', 'rumour',
  'rumour_corroboration', 'investigation', 'forbidden_knowledge', 'rumour_resolution', 'court', 'court_statement', 'court_resolution',
  'court_cancelled', 'court_witness_discredited', 'court_discredit_failed', 'court_witness_killed', 'policy_vote_convened', 'policy_resolution', 'world_event', 'faction_plot', 'god_intervention', 'dream_planted',
  'outsider_arrival', 'village_ended', 'entity_upgrade', 'earthquake', 'entity_weakened', 'entity_withdrawn', 'investigator_suspicion', 'cult_hunt', 'demon_created', 'demon_witnessed', 'resurrection_witnessed', 'prophet_appointed', 'daily_prophecy',
  'religious_conversion', 'belief', 'romance', 'romance_ended', 'wedding',
])

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const quoted = (s: string): string | undefined => /"([^"]+)"/.exec(s)?.[1]

export class Timeline {
  points: Point[] = []
  threads = new Map<string, Thread>()

  note(event: SimulationEvent, t: number, village: Village): void {
    if (!NOTABLE.has(event.type)) return
    // the first rite opens a belief's story; the nightly ones after it would bury the rest
    if (event.type === 'belief' && event.outcome === 'rite' && this.points.some((p) => p.thread === `creed:${event.agentId}` && p.text.includes('to appease'))) return
    if (event.type === 'attack' && event.outcome !== 'death') return
    const d = event.worldStateDelta as Record<string, unknown>
    const str = (k: string): string | undefined => (typeof d[k] === 'string' ? (d[k] as string) : undefined)
    const who = village.nameOf(event.agentId) ?? 'Someone'
    const cause = [...event.causationIds].reverse().find((id) => this.points.some((p) => p.id === id))
    const { key, kind, label, ends } = this.place(event, str, who, village, cause)

    // a rumour is heard many times over; only its arrival is a step in its story
    if (event.type === 'rumour' && this.threads.has(key)) return
    const thread = this.threads.get(key) ?? { key, kind, label }
    thread.ended = ends ? t : undefined
    const from = this.threads.has(key) ? undefined : this.parent(event, kind, str, village, cause)
    this.threads.set(key, thread)
    this.points.push({ id: event.id, t, thread: key, text: clip(event.description, 400), type: event.type, cause, from, who: [event.agentId, event.targetId].filter((x): x is string => Boolean(x)) })

    // a death also closes what the dead were living through alone
    const dead = event.type === 'attack' ? event.targetId : event.type === 'death' ? event.agentId : undefined
    if (dead) {
      const voice = this.threads.get(`voice:${dead}`)
      if (voice) voice.ended = t
    }
    if (this.points.length > MAX_POINTS) {
      this.points = this.points.slice(-MAX_POINTS)
      const kept = new Set(this.points.map((p) => p.thread))
      for (const k of this.threads.keys()) if (!kept.has(k)) this.threads.delete(k)
    }
  }

  // Where a new branch comes off: what caused it, else the cult or the person it sprang from.
  private parent(event: SimulationEvent, kind: ThreadKind, str: (k: string) => string | undefined, village: Village, cause?: string): string | undefined {
    if (cause) return cause
    const last = (key: string): string | undefined => [...this.points].reverse().find((p) => p.thread === key)?.id
    const relic = str('relicId') ? village.relic(str('relicId')!) : undefined
    const maker = relic?.authorId ?? event.agentId
    const cult = relic?.cultId ?? village.cultOf(maker)
    const keys = kind === 'relic' ? [`voice:${maker}`, `cult:${cult}`] : kind === 'voice' ? [`cult:${cult}`] : kind === 'cult' ? [`voice:${event.agentId}`] : []
    return keys.map(last).find(Boolean)
  }

  // Which branch an event belongs to, and whether it closes it.
  private place(event: SimulationEvent, str: (k: string) => string | undefined, who: string, village: Village, cause?: string):
    { key: string; kind: ThreadKind; label: string; ends?: boolean } {
    const type = event.type
    const relicId = str('relicId')
    if (relicId) return { key: `relic:${relicId}`, kind: 'relic', label: this.threads.get(`relic:${relicId}`)?.label ?? village.relic(relicId)?.title ?? `A relic of ${who}` }
    // the Entity has a branch of its own: its arrival, those who saw it, those it killed, the village's end
    if (type === 'demon_created' || type === 'earthquake' || type === 'demon_witnessed' || type === 'entity_upgrade' || (type === 'village_ended' && str('demonId')) || (type === 'death' && event.targetId?.startsWith('demon_'))) {
      return { key: 'entity', kind: 'world', label: 'The Entity', ends: type === 'village_ended' }
    }
    if (type === 'belief') return { key: `creed:${event.agentId}`, kind: 'voice', label: `What ${who} believes`, ends: event.outcome === 'abandoned' }
    if (type === 'obsession') return { key: `voice:${event.agentId}`, kind: 'voice', label: `${who} and the voice` }
    if (type.startsWith('policy_')) return { key: `vote:${str('policySessionId')}`, kind: 'court', label: `A vote of the village`, ends: type === 'policy_resolution' }
    if (type.startsWith('court')) return { key: `court:${str('courtSessionId')}`, kind: 'court', label: 'A court case', ends: type === 'court_resolution' || type === 'court_cancelled' }
    if (type === 'world_event' && str('kind')) return { key: `world:${str('kind')}`, kind: 'world', label: clip(str('kind')!.replace(/_/g, ' '), 40), ends: event.outcome.endsWith('_ended') }
    if (type.startsWith('cult_')) {
      // not every cult event names its cult: take it from the words, or from whoever did it
      const cults = [...this.threads.values()].filter((x) => x.kind === 'cult')
      const name = str('cultName') ?? cults.find((x) => event.description.includes(x.label))?.label
      // a dissolution names the cult but not its id
      const open = name ? cults.find((x) => x.label === name && x.ended === undefined) : undefined
      const own = village.cultOf(event.agentId)
      const id = str('cultId') ? `cult:${str('cultId')}` : open?.key ?? (own ? `cult:${own}` : undefined)
      if (id) return { key: id, kind: 'cult', label: name ?? this.threads.get(id)?.label ?? 'A cult', ends: type === 'cult_dissolved' }
    }
    if (str('rumourId')) {
      // the same words told to several people are one story
      const said = village.rumour(str('rumourId')!) ?? quoted(event.description)
      const key = `rumour:${said ?? str('rumourId')}`
      return { key, kind: 'rumour', label: this.threads.get(key)?.label ?? clip(`Rumour: ${said ?? event.description}`, 60), ends: type === 'rumour_resolution' }
    }
    const a = str('aId') ?? (type.startsWith('romance') ? event.agentId : undefined)
    const b = str('bId') ?? (type.startsWith('romance') ? event.targetId : undefined)
    if (a && b) {
      const [x, y] = [a, b].sort()
      return { key: `love:${x}|${y}`, kind: 'romance', label: `${village.nameOf(x) ?? '?'} and ${village.nameOf(y) ?? '?'}`, ends: type === 'romance_ended' || type === 'wedding' }
    }
    // a death or the like belongs to whatever brought it about
    const from = cause ? this.threads.get(this.points.find((p) => p.id === cause)!.thread) : undefined
    if (from) return { key: from.key, kind: from.kind, label: from.label, ends: from.ended !== undefined }
    return { key: 'village', kind: 'village', label: 'The village' }
  }

  export(): Record<string, unknown> { return { points: this.points, threads: [...this.threads.values()] } }

  restore(saved: any): void {
    this.points = saved?.points ?? []
    this.threads = new Map((saved?.threads ?? []).map((x: Thread) => [x.key, x]))
  }
}
