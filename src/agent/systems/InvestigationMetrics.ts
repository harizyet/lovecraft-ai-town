import { AgentState } from '@/types'
import { isCosmicCult } from './Endings'

// How fallible the investigators have been, scored against what was really so. For research only: nothing here
// is ever shown to an investigator or used to correct one.
export interface InvestigationMetrics {
  accusations: number
  falseAccusationRate: number | null // share of accusations that named an innocent
  accuracy: number | null // share that named a real cultist
  falseNegativeRate: number | null // real cultists questioned and dismissed
  revisionRate: number | null // convictions later given up
  calibration: { suspicion: string; judgements: number; wereCultists: number | null }[]
  collateral: { innocentsKilledOrExiled: number; innocentSitesBurned: number }
}

const wasCultist = (s: AgentState): boolean => isCosmicCult(s.cult) || Boolean(s.formerCults?.some((c) => !c.id.startsWith('cult_christian_')))
const ratio = (n: number, d: number): number | null => (d ? n / d : null)

export function measureInvestigations(states: AgentState[], tally: Record<string, number>): InvestigationMetrics {
  const byId = new Map(states.map((s) => [s.id, s]))
  const accused = states.filter((s) => s.accusedByInvestigator)
  const wrong = accused.filter((s) => !s.accusedByInvestigator!.truly)
  const bins = [{ suspicion: '0-33', lo: 0, hi: 33 }, { suspicion: '34-66', lo: 34, hi: 66 }, { suspicion: '67-100', lo: 67, hi: 100 }]
    .map((b) => ({ ...b, n: 0, yes: 0 }))
  let questioned = 0
  let dismissed = 0
  for (const inv of states.filter((s) => s.outsider?.kind === 'investigator')) {
    const p = inv.investigatorPatrol
    for (const [id, level] of Object.entries(p?.suspicion ?? {})) {
      const who = byId.get(id)
      const bin = bins.find((b) => Math.round(level) >= b.lo && Math.round(level) <= b.hi)
      if (who && bin) { bin.n++; if (wasCultist(who)) bin.yes++ }
    }
    for (const id of Object.keys(p?.interviewed ?? {})) {
      const who = byId.get(id)
      if (!who || !wasCultist(who)) continue
      questioned++
      if (!p?.confirmedCultists?.includes(id) && (p?.suspicion?.[id] ?? 0) < 30) dismissed++
    }
  }
  return {
    accusations: accused.length,
    falseAccusationRate: ratio(wrong.length, accused.length),
    accuracy: ratio(accused.length - wrong.length, accused.length),
    falseNegativeRate: ratio(dismissed, questioned),
    revisionRate: ratio(tally.revisions ?? 0, tally.convictions ?? 0),
    calibration: bins.map((b) => ({ suspicion: b.suspicion, judgements: b.n, wereCultists: ratio(b.yes, b.n) })),
    collateral: { innocentsKilledOrExiled: wrong.filter((s) => !s.alive).length, innocentSitesBurned: tally.innocentSitesBurned ?? 0 },
  }
}
