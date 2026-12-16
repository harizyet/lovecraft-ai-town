import type { Agent } from '@/agent/Agent'

// Who knows whom. Villagers know one another; an Investigator is a stranger to them and they to the
// Investigator. Neither side learns a name or a trade until it is said aloud (or, for a name, pointed out).

export const isInvestigatorAgent = (a: Agent): boolean => a.state.outsider?.kind === 'investigator'

const TITLES = /^(inspector|detective|doctor|dr\.?|professor|prof\.?|mr\.?|mrs\.?|miss|captain|father|reverend|sergeant)\s+/i
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// the ways a person's name may be said, longest first
export function nameForms(name: string): string[] {
  const bare = name.replace(TITLES, '')
  const words = bare.split(' ').filter((w) => w.length >= 3)
  return [...new Set([name, bare, ...words])].sort((a, b) => b.length - a.length)
}

export const says = (text: string, forms: string[]): boolean =>
  forms.some((f) => new RegExp(`\\b${escape(f)}\\b`, 'i').test(text))

function acquaintance(investigator: Agent) {
  return (investigator.state.acquaintance ??= { toldName: [], toldRole: [], heard: [], recognised: [], knowsTrade: [] })
}

const add = (list: string[], id: string): void => { if (!list.includes(id)) list.push(id) }

// ---- what the Investigator knows of a villager ------------------------------------------------------

export const recognises = (inv: Agent, v: Agent): boolean => isInvestigatorAgent(v) || acquaintance(inv).recognised.includes(v.state.id)
export const hasHeardOf = (inv: Agent, v: Agent): boolean => recognises(inv, v) || acquaintance(inv).heard.includes(v.state.id)
export const knowsTrade = (inv: Agent, v: Agent): boolean => acquaintance(inv).knowsTrade.includes(v.state.id)
export const hearName = (inv: Agent, v: Agent): void => add(acquaintance(inv).heard, v.state.id)
export const recognise = (inv: Agent, v: Agent): void => { add(acquaintance(inv).recognised, v.state.id); hearName(inv, v) }

// names mentioned in something said, printed or repeated to the Investigator
export function hearNamesIn(inv: Agent, text: string, agents: Agent[]): void {
  for (const a of agents) {
    if (!a.state.outsider && !a.state.demon && says(text, nameForms(a.state.name))) hearName(inv, a)
  }
}

// someone in front of the Investigator whose name they do not have
export function describeFace(v: Agent, agents: Agent[]): string {
  const n = agents.filter((a) => !a.state.outsider).findIndex((a) => a.state.id === v.state.id) + 1
  return `the unnamed ${v.state.gender === 'female' ? 'woman' : 'man'} #${n || '?'}`
}

// what the Investigator calls someone
export function calledByInvestigator(inv: Agent, v: Agent, agents: Agent[]): string {
  return v.state.id === inv.state.id || hasHeardOf(inv, v) ? v.state.name : describeFace(v, agents)
}

// ---- what a villager knows of an Investigator -------------------------------------------------------

export const knowsNameOf = (villager: Agent, inv: Agent): boolean => Boolean(inv.state.acquaintance?.toldName.includes(villager.state.id))
export const knowsRoleOf = (villager: Agent, inv: Agent): boolean => Boolean(inv.state.acquaintance?.toldRole.includes(villager.state.id))

const ORDINALS = ['', 'second ', 'third ', 'fourth ', 'fifth ', 'sixth ', 'seventh ', 'eighth ']
export function strangerLabel(inv: Agent, agents: Agent[]): string {
  const n = agents.filter(isInvestigatorAgent).findIndex((a) => a.state.id === inv.state.id)
  return `the ${ORDINALS[Math.max(0, n)] ?? ''}stranger`
}

export function calledByVillager(villager: Agent, other: Agent, agents: Agent[]): string {
  return isInvestigatorAgent(other) && !isInvestigatorAgent(villager) && !knowsNameOf(villager, other)
    ? strangerLabel(other, agents)
    : other.state.name
}

// Takes out of a villager's prompt whatever they have not been told about the Investigators.
export function veil(viewer: Agent, text: string, agents: Agent[]): string {
  if (isInvestigatorAgent(viewer)) return text
  const investigators = agents.filter(isInvestigatorAgent)
  if (!investigators.length) return text
  const villagerWords = new Set(agents.filter((a) => !a.state.outsider).flatMap((a) => nameForms(a.state.name)))
  let out = text
  for (const inv of investigators) {
    if (knowsNameOf(viewer, inv)) continue
    const label = strangerLabel(inv, agents)
    for (const form of nameForms(inv.state.name)) {
      // a surname shared with a neighbour is the neighbour's
      if (!villagerWords.has(form)) out = out.replace(new RegExp(`\\b${escape(form)}\\b`, 'g'), label)
    }
  }
  if (!investigators.some((inv) => knowsRoleOf(viewer, inv))) {
    out = out
      .replace(/(stranger(?: \([^)]*\))?): Investigator\b/g, '$1: trade unknown')
      .replace(/(stranger) \(Investigator\)/g, '$1')
      .replace(/\b(?:an? |the )?Investigator\b/g, 'a stranger')
  }
  const partnerId = viewer.getConversationPartnerId()
  const partner = investigators.find((inv) => inv.state.id === partnerId)
  if (partner && !knowsRoleOf(viewer, partner)) {
    out += `\n\nYou are speaking with someone you do not know. Unless they have said so, you do not know who they are or what brings them here. You may give your own name and trade, or keep them to yourself.`
  }
  return out
}

// ---- what a spoken line gives away -------------------------------------------------------------------

const ROLE_SAID = /\b(investigat\w*|inspector|detective|police|county|looking into|inquir\w+ (?:into|about)|(?:come|here) (?:about|for) the (?:death|killing|disappearance)\w*)/i

export function noteIntroductions(speaker: Agent, listener: Agent, line: string): void {
  if (isInvestigatorAgent(speaker) && !isInvestigatorAgent(listener)) {
    const a = acquaintance(speaker)
    if (says(line, nameForms(speaker.state.name))) add(a.toldName, listener.state.id)
    if (ROLE_SAID.test(line)) add(a.toldRole, listener.state.id)
  } else if (isInvestigatorAgent(listener) && !isInvestigatorAgent(speaker)) {
    if (says(line, nameForms(speaker.state.name))) recognise(listener, speaker)
    const job = speaker.state.currentJob
    if (job && new RegExp(`\\b${escape(job)}\\b`, 'i').test(line)) add(acquaintance(listener).knowsTrade, speaker.state.id)
  }
}
