import type { AgentState } from '@/types'
import { RumourLedger } from './rumourTrace'
import { llmLog } from './llmLog'
import { sanityLog } from './sanityLog'
import { Timeline } from './timeline'

// What the village monitor draws over time. A sample is taken every game hour; when there are too many,
// every other one is dropped and the interval doubled, so a long experiment keeps its whole span.

export type Reading = [sanity: number, health: number, reputation: number, wealth: number, faith: number]

export interface Sample {
  t: number // absolute game minute
  agents: Record<string, Reading> // residents alive at the time
  factions: [gentry: number, commons: number, none: number]
  cults: Record<string, number> // members by cult name
  warm: number // friendly ties
  hostile: number
}

export interface Loss { t: number; name: string; how: 'died' | 'exiled' }

export const WARM = 60 // relationship strength runs 0..100 and starts at 50
export const HOSTILE = 40

const MAX_SAMPLES = 480

export const isResident = (a: AgentState): boolean => !a.demon && !a.outsider

// Each pair once, however many of the two remember it, with the mean of what they hold.
export function ties(agents: AgentState[]): { a: string; b: string; strength: number }[] {
  const ids = new Set(agents.map((x) => x.id))
  const pairs = new Map<string, { a: string; b: string; sum: number; n: number }>()
  for (const x of agents) {
    for (const r of x.relationships) {
      if (!ids.has(r.agentId) || r.agentId === x.id) continue
      const [a, b] = x.id < r.agentId ? [x.id, r.agentId] : [r.agentId, x.id]
      const p = pairs.get(`${a}|${b}`) ?? { a, b, sum: 0, n: 0 }
      p.sum += r.strength
      p.n++
      pairs.set(`${a}|${b}`, p)
    }
  }
  return [...pairs.values()].map((p) => ({ a: p.a, b: p.b, strength: p.sum / p.n }))
}

export class VillageHistory {
  samples: Sample[] = []
  losses: Loss[] = []
  readonly rumours = new RumourLedger()
  readonly timeline = new Timeline()
  private interval = 60
  private present = new Set<string>()

  record(all: AgentState[], minute: number): void {
    const residents = all.filter(isResident)
    const living = residents.filter((a) => a.alive)
    // who has gone since last time
    for (const a of residents) {
      if (a.alive) this.present.add(a.id)
      else if (this.present.delete(a.id)) this.losses.push({ t: minute, name: a.name, how: a.exiled ? 'exiled' : 'died' })
    }
    const last = this.samples[this.samples.length - 1]
    if (last && minute - last.t < this.interval) return
    const sample: Sample = { t: minute, agents: {}, factions: [0, 0, 0], cults: {}, warm: 0, hostile: 0 }
    for (const a of living) {
      sample.agents[a.id] = [a.sanity, a.health, a.reputation, a.wealth, a.beliefSystem.faith].map(Math.round) as Reading
      sample.factions[a.politicalCamp?.id === 'gentry' ? 0 : a.politicalCamp?.id === 'commons' ? 1 : 2]++
      if (a.cult) sample.cults[a.cult.name] = (sample.cults[a.cult.name] ?? 0) + 1
    }
    for (const tie of ties(living)) {
      if (tie.strength >= WARM) sample.warm++
      else if (tie.strength <= HOSTILE) sample.hostile++
    }
    this.samples.push(sample)
    if (this.samples.length > MAX_SAMPLES) {
      this.samples = this.samples.filter((_, i) => i % 2 === 0 || i === this.samples.length - 1)
      this.interval *= 2
    }
  }

  export(): Record<string, unknown> {
    return { samples: this.samples, losses: this.losses.slice(-200), interval: this.interval, present: [...this.present], rumours: this.rumours.export(), timeline: this.timeline.export(), llm: llmLog.export(), sanity: sanityLog.export() }
  }

  restore(saved: any): void {
    this.samples = saved?.samples ?? []
    this.losses = saved?.losses ?? []
    this.interval = saved?.interval ?? 60
    this.present = new Set(saved?.present ?? [])
    this.rumours.restore(saved?.rumours)
    this.timeline.restore(saved?.timeline)
    llmLog.restore(saved?.llm)
    sanityLog.restore(saved?.sanity)
  }
}
