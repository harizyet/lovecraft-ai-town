import { Agent } from '@/agent/Agent'
import { Rumour, StoryMomentKind } from '@/types'
import { isCosmicCult } from './Endings'

// The chronicle is a witness, not a god. It sets down only what somebody saw or heard. What was done in
// secret is kept sealed until the village ends, and a name from outside the world is not written down until
// somebody outside its circle has heard it.

export const SEALED_KINDS = new Set<StoryMomentKind>([
  'cult_formed', 'cult_leader_corrupted', 'priest_corrupted', 'church_corrupted', 'flock_corrupted',
  'first_cultist_recruited', 'believer_poached', 'cult_obsession', 'faction_plot',
  'cult_leader_sole_survivor', 'only_cultists_survive',
  'belief_formed', 'belief_deepened', 'belief_joined', 'belief_abandoned',
])

// What an outsider to the secret might have noticed at the time.
export const OUTWARD_SIGN: Partial<Record<StoryMomentKind, (name: string) => string>> = {
  priest_corrupted: (name) => `Those who passed the church after dark say a lamp burned there into the small hours. ${name} would not say why.`,
  cult_leader_corrupted: (name) => `${name} has been seen out late, and has lately been short with old acquaintances.`,
  belief_formed: (name) => `${name} has been quieter than usual, and was seen to stop on the road and look a long while at nothing anyone else could find.`,
  belief_deepened: (name) => `${name} has lately spoken of something being owed, and would not say to whom.`,
  belief_joined: (name) => `${name} has been seen talking low with a neighbour, the pair of them breaking off when anyone came near.`,
  belief_abandoned: (name) => `${name} has been at home of an evening again, and seems to sleep.`,
  cult_formed: (name) => `Lamps have been seen where ${name} is, at hours when there is no work to do.`,
}

const OLD_NAMES = ['Cthulhu', 'Nyarlathotep', 'Yog-Sothoth', 'Shub-Niggurath', 'Azathoth', 'Dagon', 'Hastur', 'Yith', 'The Watcher', 'The Lantern', 'The River Spirit', 'The Quiet Voice', 'The Sky Keeper']
const CHURCH_GOD = /^(the )?(god|lord|christ|jesus|holy)\b/i
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const wholeName = (name: string) => new RegExp(`(?<![\\w-])${escape(name.replace(/^the /i, ''))}(?![\\w-])`, 'i')

export interface Secrets { deities: string[]; cults: string[] }

// The names that nobody outside a secret circle has heard yet.
export function unlearnedNames(agents: Agent[], rumours: Iterable<Rumour>): Secrets {
  const deities = new Set(OLD_NAMES)
  const cults = new Set<string>()
  for (const a of agents) {
    for (const d of a.state.beliefSystem.deities) if (!CHURCH_GOD.test(d.name)) deities.add(d.name)
    if (isCosmicCult(a.state.cult)) cults.add(a.state.cult!.name)
  }
  // what has reached somebody who belongs to no such circle
  const outside = new Set(agents.filter((a) => !a.state.demon && !isCosmicCult(a.state.cult)).map((a) => a.state.id))
  const heard: string[] = []
  for (const r of rumours) if (r.heardBy.some((id) => outside.has(id))) heard.push(r.text)
  for (const a of agents) if (outside.has(a.state.id)) heard.push(...a.state.beliefSystem.deities.map((d) => d.name))
  const text = heard.join('\n')
  const unknown = (name: string) => name.trim().length > 2 && !wholeName(name).test(text)
  return { deities: [...deities].filter(unknown), cults: [...cults].filter(unknown) }
}

export function redact(text: string, secrets: Secrets): string {
  let out = text
  // cult names first: they often contain a god's name
  for (const [names, stand] of [[secrets.cults, 'a private circle'], [secrets.deities, 'something unnamed']] as const) {
    for (const name of [...names].sort((a, b) => b.length - a.length)) {
      const bare = escape(name.replace(/^the /i, ''))
      out = out.replace(new RegExp(`(?<![\\w-])(?:["“]?(?:the )?)${bare}(?:["”])?(?![\\w-])`, 'gi'), stand)
    }
  }
  return out.replace(/(^|[.!?]\s+)([a-z])/g, (_, lead, ch) => lead + ch.toUpperCase())
}

// so that the writer need not guess who is a man and who a woman
export function peopleLine(text: string, agents: Agent[]): string {
  const named = agents.filter((a) => !a.state.demon && text.includes(a.state.name))
  if (named.length === 0) return ''
  return `People named: ${named.map((a) => `${a.state.name} is ${a.state.gender === 'female' ? 'a woman (she)' : 'a man (he)'}, ${(a.state.currentJob ?? 'villager').toLowerCase()}`).join('; ')}.`
}
