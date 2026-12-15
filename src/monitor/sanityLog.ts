import type { AgentState } from '@/types'

// Why each villager's sanity is what it is. Every change in the game goes through `set`, which makes the
// change and keeps what caused it, for the village monitor.

export type SanityCause = 'revelation' | 'voice' | 'relic' | 'nightmare' | 'entity' | 'world' | 'hardship' | 'rite'

export const CAUSES: Record<SanityCause, string> = {
  revelation: 'Forbidden knowledge', voice: 'The voice of a god', relic: 'Relics', nightmare: 'Dreams and nightmares',
  entity: 'Sight of the Entity', world: 'World events', hardship: 'Hardship', rite: 'Cult rites',
}

export interface SanityChange {
  t: number // game minute it began
  last: number // and when it last added to itself (slow drains are one entry, not thousands)
  agentId: string
  cause: SanityCause
  detail: string
  delta: number
  to: number
}

export interface Tally { lost: number; gained: number; times: number }

const MAX_CHANGES = 3000

class SanityLog {
  minute: () => number = () => 0
  changes: SanityChange[] = []
  // kept whole even when old entries are dropped: villager -> cause -> tally
  totals: Record<string, Partial<Record<SanityCause, Tally>>> = {}

  set(state: AgentState, value: number, cause: SanityCause, detail: string): void {
    const delta = value - state.sanity
    state.sanity = value
    if (!delta) return
    const t = this.minute()
    const tally = ((this.totals[state.id] ??= {})[cause] ??= { lost: 0, gained: 0, times: 0 })
    tally[delta < 0 ? 'lost' : 'gained'] += Math.abs(delta)

    for (let i = this.changes.length - 1; i >= 0 && t - this.changes[i].last <= 60; i--) {
      const c = this.changes[i]
      if (c.agentId !== state.id || c.cause !== cause || c.detail !== detail) continue
      c.delta += delta
      c.to = value
      c.last = t
      return
    }
    tally.times++
    this.changes.push({ t, last: t, agentId: state.id, cause, detail, delta, to: value })
    if (this.changes.length > MAX_CHANGES) this.changes.splice(0, this.changes.length - MAX_CHANGES)
  }

  export(): Record<string, unknown> { return { changes: this.changes, totals: this.totals } }

  restore(saved: any): void {
    this.changes = saved?.changes ?? []
    this.totals = saved?.totals ?? {}
  }
}

export const sanityLog = new SanityLog()
