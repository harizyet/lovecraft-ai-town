import type { Ancestry, AgentState, Orientation, RomanceFlags, SocialAttitudes } from '@/types'

// The social fabric of a 1920s New England hill town: who loves whom, who disapproves, and who is looked
// on with suspicion for being unlike the neighbours. Prejudice is modelled as consequence, not as text: it
// shifts what people believe, how fast blame lands and what a scandal costs, and it is never voiced as a slur.

export const ANCESTRIES: { id: Ancestry; label: string; weight: number }[] = [
  { id: 'yankee', label: 'old Yankee stock', weight: 0.5 },
  { id: 'irish', label: 'Irish', weight: 0.13 },
  { id: 'french_canadian', label: 'French-Canadian', weight: 0.11 },
  { id: 'italian', label: 'Italian', weight: 0.08 },
  { id: 'black', label: 'Black', weight: 0.07 },
  { id: 'jewish', label: 'Jewish', weight: 0.06 },
  { id: 'native', label: 'Native', weight: 0.05 },
]

export const ancestryLabel = (a: Ancestry | undefined): string => ANCESTRIES.find((x) => x.id === a)?.label ?? 'of the village'

export function rollAncestry(): Ancestry {
  let r = Math.random()
  for (const a of ANCESTRIES) {
    r -= a.weight
    if (r <= 0) return a.id
  }
  return 'yankee'
}

export function rollOrientation(): Orientation {
  const r = Math.random()
  return r < 0.87 ? 'straight' : r < 0.95 ? 'same_sex' : 'both'
}

const between = (lo: number, hi: number): number => lo + Math.random() * (hi - lo)

export function rollAttitudes(ancestry: Ancestry): SocialAttitudes {
  // the established majority holds the town's mind on such things; newcomers' groups range more widely
  return ancestry === 'yankee'
    ? { propriety: between(0.25, 1), prejudice: between(0.15, 1) }
    : { propriety: between(0.15, 0.95), prejudice: between(0.05, 0.75) }
}

type Gendered = Pick<AgentState, 'gender' | 'orientation'>

// Whether `a` could be drawn to `b`.
export function isDrawnTo(a: Gendered, b: Pick<AgentState, 'gender'>): boolean {
  const same = (a.gender ?? 'male') === (b.gender ?? 'male')
  const o = a.orientation ?? 'straight'
  return o === 'both' || (o === 'same_sex' ? same : !same)
}

// The share of living villagers of this ancestry: the fewer there are, the more exposed they are.
export function exposureOf(ancestry: Ancestry | undefined, villagers: Pick<AgentState, 'ancestry'>[]): number {
  if (villagers.length === 0) return 0.5
  const share = villagers.filter((v) => (v.ancestry ?? 'yankee') === (ancestry ?? 'yankee')).length / villagers.length
  return Math.max(0, Math.min(1, 1 - share))
}

type Judge = Pick<AgentState, 'attitudes' | 'beliefSystem'>

export const proprietyOf = (j: Judge): number => {
  const base = j.attitudes?.propriety ?? 0.5
  const faith = j.beliefSystem?.religiousStance === 'believer' ? 0.15 : j.beliefSystem?.religiousStance === 'atheist' ? -0.15 : 0
  return Math.max(0, Math.min(1, base + faith))
}

export const prejudiceOf = (j: Judge): number => j.attitudes?.prejudice ?? 0.4

// How hard this villager judges a couple: 0 is indifferent or kind, 1 is scandalised.
export function condemnation(judge: Judge, flags: RomanceFlags, exposure: number): { level: number; reasons: string[] } {
  const reasons: string[] = []
  let level = 0
  if (flags.adultery) {
    level += 0.1 + 0.55 * proprietyOf(judge)
    reasons.push('a married person straying is a disgrace')
  }
  if (flags.sameSex) {
    level += 0.5 * proprietyOf(judge)
    reasons.push('you hold that two of one sex keeping company that way is improper')
  }
  if (flags.crossAncestry) {
    level += 0.5 * prejudiceOf(judge) * (0.6 + 0.4 * exposure)
    reasons.push('you disapprove of the match across the lines the town keeps')
  }
  return { level: Math.max(0, Math.min(1.2, level)), reasons }
}

// ---- how the town's morals and prejudices reach the court, the rumour mill and the cults ------------------

type Rumourish = { archived?: boolean; romance?: { aId: string; bId: string } & RomanceFlags; heardBy: string[]; beliefs: { agentId: string; stance: string; confidence?: number }[] }

// The scandals attached to a villager: gossip about their private life, optionally only what `hearerId` has
// heard and does not dismiss.
export function scandalsAbout(rumours: Iterable<Rumourish>, subjectId: string, hearerId?: string): RomanceFlags[] {
  const found: RomanceFlags[] = []
  for (const r of rumours) {
    if (r.archived || !r.romance || (r.romance.aId !== subjectId && r.romance.bId !== subjectId)) continue
    if (hearerId) {
      if (!r.heardBy.includes(hearerId)) continue
      const b = r.beliefs.find((x) => x.agentId === hearerId)
      if (b?.stance === 'denier' || (b?.confidence ?? 0.5) < 0.4) continue
    }
    found.push({ adultery: r.romance.adultery, sameSex: r.romance.sameSex, crossAncestry: r.romance.crossAncestry })
  }
  return found
}

type Believed = { stance: 'uncertain' | 'believer' | 'denier'; confidence?: number; extreme?: boolean; seeded?: boolean }

// A belief as the believer's leanings bend it: a lean of +0.1 makes an unsure villager readier to convict,
// and a lean of -0.1 makes a shaky believer readier to doubt. Fixed beliefs are not bent.
export function effectiveStance(belief: Believed | undefined, lean: number): Believed['stance'] {
  if (!belief) return 'uncertain'
  if (belief.extreme || belief.seeded || Math.abs(lean) < 0.02) return belief.stance
  const base = belief.confidence ?? (belief.stance === 'believer' ? 0.8 : belief.stance === 'denier' ? 0.2 : 0.5)
  const c = base + lean
  return c >= 0.55 ? 'believer' : c <= 0.3 ? 'denier' : 'uncertain'
}

type Person = Pick<AgentState, 'ancestry' | 'attitudes' | 'beliefSystem' | 'reputation'>

// How far a juror's leanings tilt them against (+) or for (-) the accused, beyond the evidence: prejudice
// against someone of another background (more so where few share it), disapproval of a known scandal, a
// friend's loyalty, and the accused's standing in the village. Capped at ±0.3.
export function courtLean(
  juror: Person,
  accused: Person,
  ctx: { regard: number; scandals: RomanceFlags[]; exposure: number; witnesses?: number }
): { lean: number; notes: string[] } {
  let lean = 0
  const notes: string[] = []
  if (accused.ancestry && juror.ancestry && accused.ancestry !== juror.ancestry) {
    const p = prejudiceOf(juror)
    if (p > 0.35) {
      lean += (p - 0.35) * 0.3 * (0.6 + 0.4 * ctx.exposure)
      notes.push('you are inclined to think the worst of someone not of your own sort')
    } else if (p < 0.2) {
      lean -= 0.03
      notes.push('you take care not to judge them by who they are')
    }
  }
  let disapproval = 0
  for (const s of ctx.scandals) disapproval = Math.max(disapproval, condemnation(juror, s, ctx.exposure).level)
  if (disapproval > 0.45) {
    lean += disapproval * 0.15
    notes.push('you think poorly of them over the talk about their private life')
  }
  if (ctx.regard > 50) {
    lean -= Math.min(0.14, ((ctx.regard - 50) / 50) * 0.14)
    if (ctx.regard >= 60) notes.push('you count them a friend')
  }
  // what was actually seen: one witness is thin, several are hard to wave away
  if (ctx.witnesses !== undefined) {
    if (ctx.witnesses <= 1) { lean -= 0.1; notes.push('only one person says they saw it, and one word is not much to go on') }
    else if (ctx.witnesses >= 3) { lean += 0.08; notes.push('several people saw it for themselves') }
  }
  lean += ((50 - (accused.reputation ?? 50)) / 50) * 0.06
  return { lean: Math.max(-0.3, Math.min(0.3, lean)), notes }
}

// How the town's treatment of a villager, and their own prejudices, tilt their chance of being drawn into a
// cult by `preacher`. Positive: more open (ostracised, with a life to hide); negative: more resistant (a
// moralist, or one who distrusts the preacher's kind, or who disapproves of the preacher). Capped at ±0.2.
export function conversionLean(
  target: Person & Pick<AgentState, 'lover'>,
  preacher: Person,
  ctx: { targetScandals: number; preacherScandals: RomanceFlags[]; exposure: number }
): number {
  let lean = 0
  lean += Math.max(0, Math.min(1, (50 - (target.reputation ?? 50)) / 50)) * 0.08 // shunned
  if (ctx.targetScandals > 0) lean += 0.05 // the talk has cost them their place
  if (target.lover?.secret) lean += 0.05 // a hidden life makes a hidden fellowship appealing
  if (target.ancestry && preacher.ancestry && target.ancestry !== preacher.ancestry) {
    const p = prejudiceOf(target)
    if (p > 0.35) lean -= (p - 0.35) * 0.25 * (0.6 + 0.4 * ctx.exposure)
  }
  const strict = proprietyOf(target)
  if (strict > 0.7) lean -= (strict - 0.7) * 0.2
  let disapproval = 0
  for (const s of ctx.preacherScandals) disapproval = Math.max(disapproval, condemnation(target, s, ctx.exposure).level)
  if (disapproval > 0.45) lean -= disapproval * 0.08
  return Math.max(-0.2, Math.min(0.2, lean))
}
