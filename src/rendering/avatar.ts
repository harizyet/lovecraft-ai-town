import { AgentState } from '@/types'
import { hashString } from '@/rendering3d/util'
import { COAT_COLORS, EMOTION_COLORS, HAIR, JOB_OUTFITS, Outfit, adaptOutfit, civilianOutfit, skinFor } from '@/rendering3d/Agents'
import { genderOf } from '@/utils/Gender'

// A small bust portrait of a villager, drawn as inline SVG from the same palette and
// outfit table the 3D figures use, so the list and the map show the same person.

const hex = (n: number): string => `#${n.toString(16).padStart(6, '0')}`
const shade = (n: number, k: number): string => {
  const r = Math.round(((n >> 16) & 255) * k)
  const g = Math.round(((n >> 8) & 255) * k)
  const b = Math.round((n & 255) * k)
  return `#${((1 << 24) | (Math.min(255, r) << 16) | (Math.min(255, g) << 8) | Math.min(255, b)).toString(16).slice(1)}`
}

function hat(o: Outfit): string {
  const c = o.hatColor ?? 0x2a2a2a
  const base = hex(c)
  const dark = shade(c, 0.7)
  switch (o.hat) {
    case 'fedora':
      return `<ellipse cx="20" cy="13.5" rx="11.5" ry="2.6" fill="${dark}"/><path d="M11.5 13.5 Q12 5.5 20 5.5 Q28 5.5 28.5 13.5Z" fill="${base}"/><rect x="11.8" y="11" width="16.4" height="2" fill="${dark}"/>`
    case 'bowler':
      return `<ellipse cx="20" cy="13.2" rx="9.5" ry="1.8" fill="${dark}"/><path d="M12 13.2 Q12 5 20 5 Q28 5 28 13.2Z" fill="${base}"/>`
    case 'flatcap':
      return `<path d="M11 13.5 Q12 7 21 7 Q29 7.5 29.5 13.5 L24 12.3 Q16 12 11 13.5Z" fill="${base}"/><path d="M22 12.4 L31 13.8 L22 14Z" fill="${dark}"/>`
    case 'cloche':
      return `<path d="M10.5 18 Q9.5 5.5 20 5.5 Q30.5 5.5 29.5 18 L27 14 Q20 11.5 13 14Z" fill="${base}"/>`
    case 'straw':
      return `<ellipse cx="20" cy="12.5" rx="14" ry="3" fill="#d8c27a"/><path d="M12.5 12.5 Q13 6 20 6 Q27 6 27.5 12.5Z" fill="#e6d28a"/><rect x="12.6" y="10.5" width="14.8" height="1.6" fill="#8a6a3a"/>`
    case 'constable':
      return `<path d="M12 13.5 Q12 3.5 20 3 Q28 3.5 28 13.5Z" fill="#232c4a"/><rect x="11" y="12.5" width="18" height="2" fill="#151b30"/><circle cx="20" cy="9" r="1.5" fill="#c9a84a"/>`
    case 'hood':
      return `<path d="M9 22 Q8 4 20 4 Q32 4 31 22 L27 14 Q20 9.5 13 14Z" fill="${base}"/>`
    case 'broad':
      return `<ellipse cx="20" cy="13" rx="14" ry="2.8" fill="${dark}"/><path d="M12.5 13 Q13 6 20 6 Q27 6 27.5 13Z" fill="${base}"/>`
    case 'kerchief':
      return `<path d="M11.5 14 Q12 6.5 20 6.5 Q28 6.5 28.5 14 Q20 11 11.5 14Z" fill="#a8564a"/><circle cx="29" cy="14.5" r="2" fill="#a8564a"/>`
    default:
      return ''
  }
}

export function renderAvatar(agent: AgentState, size = 38): string {
  const h = hashString(agent.name)
  const kind = agent.outsider?.kind
  const job = agent.currentJob ?? (kind === 'investigator' ? 'Investigator' : kind === 'examiner' ? 'Examiner' : undefined)
  const female = genderOf(agent) === 'female'
  const outfit: Outfit = adaptOutfit((job && JOB_OUTFITS[job]) || civilianOutfit(h), female, h)
  const coat = outfit.coat ?? COAT_COLORS[h % COAT_COLORS.length]
  const demon = !!agent.demon
  const skin = demon ? 0x9c2f2a : skinFor(agent.ancestry, h >>> 3)
  const hair = HAIR[(h >>> 5) % HAIR.length]
  const ring = hex(EMOTION_COLORS[agent.emotionalState] ?? 0x999999)
  const dead = !agent.alive
  const hasHair = outfit.hat !== 'hood' && !demon
  const eyes = demon || outfit.glowEyes ? '#ffd600' : '#1a1410'
  const fem = female && outfit.hat !== 'constable'
  const body = `
    <path d="M4 40 Q5 28.5 20 27 Q35 28.5 36 40Z" fill="${hex(coat)}"/>
    ${outfit.apron ? `<path d="M14 29 L26 29 L28 40 L12 40Z" fill="${hex(outfit.apron)}"/>` : ''}
    <path d="M15.5 27.4 L20 33 L24.5 27.4Z" fill="${outfit.collar ? '#ecebe4' : shade(coat, 0.6)}"/>
    <rect x="17.2" y="23.5" width="5.6" height="5" rx="1.5" fill="${shade(skin, 0.88)}"/>`
  const head = `
    ${hasHair && fem ? `<path d="M11 16 Q10 30 15 31 L25 31 Q30 30 29 16Z" fill="${hex(hair)}"/>` : ''}
    <ellipse cx="20" cy="17.5" rx="7.2" ry="8" fill="${hex(skin)}"/>
    ${hasHair ? `<path d="M12.6 16.5 Q12 8.5 20 8.5 Q28 8.5 27.4 16.5 Q24 12.5 20 12.7 Q16 12.5 12.6 16.5Z" fill="${hex(hair)}"/>` : ''}
    <circle cx="17.2" cy="18" r="1" fill="${eyes}"/><circle cx="22.8" cy="18" r="1" fill="${eyes}"/>
    <path d="M18 22.2 Q20 23.4 22 22.2" stroke="${shade(skin, 0.6)}" stroke-width="0.8" fill="none" stroke-linecap="round"/>
    ${demon ? `<path d="M13.5 11 L11 4.5 L16 9Z M26.5 11 L29 4.5 L24 9Z" fill="#2a1612"/>` : hat(outfit)}`
  return `<svg class="avatar${dead ? ' avatar-dead' : ''}" width="${size}" height="${size}" viewBox="0 0 40 40" role="img" aria-label="${agent.name}" style="border-color:${ring}"><g>${body}${head}</g></svg>`
}
