import type { Rumour } from '@/types'

// The monitor's own record of each story: who heard it from whom, what it grew out of, and how belief in it
// moved. The simulation keeps only its 50 latest rumours, so a long experiment needs a ledger of its own.

export type Stance = 'b' | 'd' | 'u' // believes, denies, unsure
export type Hop = [to: string, from: string | null, minute: number]
export type Point = [minute: number, heard: number, believers: number, deniers: number]

export interface Trace {
  id: string
  text: string
  origin: Rumour['origin']
  parentId?: string
  alsoFrom?: string // the second story, when two were joined into one
  by?: string // who started it, or made this version of it
  how: string
  mode?: 'escalate' | 'soften'
  born: number // absolute game minute
  status: Rumour['status']
  credibility: number
  hops: Hop[]
  stances: Record<string, Stance>
  track: Point[]
  gone?: boolean // the village no longer holds it
}

// beliefs are stamped in simulation milliseconds, of which this many make a game minute
const SIM_MS_PER_MINUTE = 6000
const MAX_TRACES = 200
const MAX_POINTS = 80

export class RumourLedger {
  private traces = new Map<string, Trace>()

  all(): Trace[] { return [...this.traces.values()] }
  get(id: string): Trace | undefined { return this.traces.get(id) }

  // the earliest version this one descends from
  root(t: Trace): Trace {
    const seen = new Set<string>()
    while (t.parentId && !seen.has(t.id)) {
      seen.add(t.id)
      const parent = this.traces.get(t.parentId)
      if (!parent) break
      t = parent
    }
    return t
  }

  record(rumours: Rumour[], minute: number, simTime: number): void {
    const toMinute = (ms: number): number => Math.round(minute - (simTime - ms) / SIM_MS_PER_MINUTE)
    const held = new Set<string>()
    for (const r of rumours) {
      held.add(r.id)
      let t = this.traces.get(r.id)
      if (!t) {
        t = {
          id: r.id, text: r.text, origin: r.origin, parentId: r.parentRumourId, by: r.sourceAgentId,
          how: r.spin ? `bent out of ${r.spin.motive}` : r.provenance.description,
          mode: r.spin?.mode ?? (!r.parentRumourId ? undefined : /worse|intensified/.test(r.provenance.description) ? 'escalate' : /less severe|softened/.test(r.provenance.description) ? 'soften' : undefined),
          born: Math.round(r.createdAt) + 1440, status: r.status, credibility: r.credibility, hops: [], stances: {}, track: [],
        }
        // a joined story quotes the second one inside its own text
        if (r.parentRumourId) {
          t.alsoFrom = rumours.find((o) => o.id !== r.id && o.id !== r.parentRumourId && r.relatedRumourIds.includes(o.id) &&
            r.text.toLowerCase().includes(o.text.toLowerCase().replace(/[.!?]+$/, '')))?.id
        }
        this.traces.set(r.id, t)
      }
      t.status = r.status
      t.credibility = r.credibility
      t.gone = Boolean(r.archived)
      const known = new Set(t.hops.map((h) => h[0]))
      for (const id of r.heardBy) {
        if (known.has(id)) continue
        const belief = r.beliefs.find((b) => b.agentId === id)
        const at = belief ? toMinute(belief.formedAt) : Math.round(minute)
        let from = belief?.heardFromAgentId ?? null
        // those who saw an incident are recorded as hearing of it from whoever did it
        if (from === id || (r.origin === 'natural' && from === r.sourceAgentId && at - t.born <= 1)) from = null
        t.hops.push([id, from, at])
      }
      const stances: Record<string, Stance> = {}
      for (const b of r.beliefs) if (r.heardBy.includes(b.agentId)) stances[b.agentId] = b.stance === 'believer' ? 'b' : b.stance === 'denier' ? 'd' : 'u'
      t.stances = stances
      const values = Object.values(stances)
      const point: Point = [Math.round(minute), r.heardBy.length, values.filter((s) => s === 'b').length, values.filter((s) => s === 'd').length]
      const last = t.track[t.track.length - 1]
      if (!last || last[1] !== point[1] || last[2] !== point[2] || last[3] !== point[3]) t.track.push(point)
      if (t.track.length > MAX_POINTS) t.track = t.track.filter((_, i) => i % 2 === 0 || i === t!.track.length - 1)
    }
    for (const t of this.traces.values()) if (!held.has(t.id)) t.gone = true
    if (this.traces.size > MAX_TRACES) {
      const oldest = this.all().filter((t) => t.gone).sort((a, b) => a.born - b.born)
      for (const t of oldest.slice(0, this.traces.size - MAX_TRACES)) this.traces.delete(t.id)
    }
  }

  export(): Trace[] { return this.all() }

  restore(saved: Trace[] | undefined): void {
    this.traces = new Map((saved ?? []).map((t) => [t.id, t]))
  }
}
