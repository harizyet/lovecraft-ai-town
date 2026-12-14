import type { AgentState } from '@/types'
import { bars, esc, legend, lineChart, when } from './charts'
import type { RumourLedger, Stance, Trace } from './rumourTrace'

// The monitor's Rumours tab: every story, the versions one of them has gone through, and how it travelled.

const STANCE: Record<Stance, [label: string, color: string]> = { b: ['Believes', 'var(--warm)'], d: ['Denies', 'var(--cold)'], u: ['Unsure', 'var(--other)'] }
const STANCE_LEGEND = Object.values(STANCE).map(([label, color]): [string, string] => [label, color])

const count = (t: Trace, s: Stance): number => Object.values(t.stances).filter((v) => v === s).length
const short = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// The words of `text`, with those not carried over from `from` marked, and those dropped struck through.
function changes(from: string, text: string): string {
  const a = from.split(/\s+/)
  const b = text.split(/\s+/)
  const same = (x: string, y: string): boolean => x.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '') === y.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')
  // longest common subsequence of the two word lists
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = same(a[i], b[j]) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const out: [kind: '' | 'ins' | 'del', word: string][] = []
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && same(a[i], b[j])) { out.push(['', b[j]]); i++; j++ }
    else if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j])) out.push(['ins', b[j++]])
    else out.push(['del', a[i++]])
  }
  let html = ''
  for (let i = 0; i < out.length;) {
    const kind = out[i][0]
    const words: string[] = []
    while (i < out.length && out[i][0] === kind) words.push(esc(out[i++][1]))
    html += `${kind ? `<${kind}>${words.join(' ')}</${kind}>` : words.join(' ')} `
  }
  return html.trim()
}

export interface RumourSelection { story: string | null; filter: 'all' | 'live' | 'changed' }

export function rumourView(ledger: RumourLedger, agents: AgentState[], minute: number, sel: RumourSelection): string {
  const all = ledger.all().sort((a, b) => b.born - a.born)
  if (!all.length) return '<section class="wide"><h4>Rumours</h4><p class="note">No story is going round yet. You can plant one from the rumour tracker.</p></section>'
  const person = new Map(agents.map((a) => [a.id, a.name]))
  const name = (id: string | undefined | null): string => (id ? person.get(id) ?? 'someone gone' : 'no one')

  // a family is an original and every version grown out of it
  const families = new Map<string, Trace[]>()
  for (const t of all) {
    const key = ledger.root(t).id
    families.set(key, [...(families.get(key) ?? []), t])
  }
  const reach = (list: Trace[]): number => new Set(list.flatMap((t) => t.hops.map((h) => h[0]))).size
  const live = (t: Trace): boolean => !t.gone && t.status !== 'resolved'
  const picked = (sel.story ? ledger.get(sel.story) : undefined) ?? [...families.values()].sort((a, b) => b.length - a.length || reach(b) - reach(a))[0][0]
  const rootId = ledger.root(picked).id
  const family = families.get(rootId)!

  const shown = [...families].filter(([, list]) => sel.filter === 'all' || (sel.filter === 'live' ? list.some(live) : list.length > 1))
  const listing = `<section class="wide"><h4>Stories</h4><div class="row">${([['all', 'All'], ['live', 'Still going round'], ['changed', 'Has mutated']] as const).map(([id, label]) => `<button data-filter="${id}" aria-pressed="${sel.filter === id}">${label}</button>`).join('')}</div>
    <div class="scroll list"><table><tr><th>Began</th><th>Story</th><th>Origin</th><th>Versions</th><th>Reached</th><th>Believe</th><th>Deny</th><th>Status</th></tr>${shown.map(([id, list]) => {
      const root = ledger.get(id)!
      const believers = new Set(list.flatMap((t) => Object.entries(t.stances).filter(([, s]) => s === 'b').map(([a]) => a))).size
      const deniers = new Set(list.flatMap((t) => Object.entries(t.stances).filter(([, s]) => s === 'd').map(([a]) => a))).size
      return `<tr data-story="${esc(id)}" class="${id === rootId ? 'on' : ''}"><td>${when(root.born)}</td><td title="${esc(root.text)}">${esc(short(root.text, 90))}</td><td>${root.origin}</td><td>${list.length}</td><td>${reach(list)}</td><td>${believers}</td><td>${deniers}</td><td>${root.gone ? 'forgotten' : root.status}</td></tr>`
    }).join('')}</table></div></section>`

  // ---- the versions, as a tree ----
  const card = (t: Trace, depth: number): string => {
    const parent = t.parentId ? ledger.get(t.parentId) : undefined
    const other = t.alsoFrom ? ledger.get(t.alsoFrom) : undefined
    const shift = parent ? Math.round((t.credibility - parent.credibility) * 100) : 0
    const kind = !parent ? `${t.origin === 'whisper' ? 'Whispered' : t.origin === 'natural' ? 'Witnessed' : 'Started'}` : other ? 'Two stories joined' : t.mode === 'escalate' ? '▲ Made worse' : t.mode === 'soften' ? '▼ Toned down' : 'Changed'
    const children = family.filter((c) => c.parentId === t.id).sort((a, b) => a.born - b.born)
    return `<button class="version" data-story="${esc(t.id)}" aria-pressed="${t.id === picked.id}" style="margin-left:${depth * 26}px;width:calc(100% - ${depth * 26}px);">
      <span class="note">${depth ? '↳ ' : ''}<b>${kind}</b> · ${when(t.born)}${t.by && person.has(t.by) && !t.how.includes(name(t.by)) ? ` · by ${esc(name(t.by))}` : ''} · ${esc(t.how)}</span>
      <span class="claim">${parent ? changes(parent.text, t.text) : esc(t.text)}</span>
      <span class="note">credibility ${Math.round(t.credibility * 100)}%${parent && shift ? ` (${shift > 0 ? '+' : ''}${shift} against the version before)` : ''} · reached ${t.hops.length} · ${count(t, 'b')} believe · ${count(t, 'd')} deny · ${t.gone ? 'forgotten' : t.status}</span></button>${children.map((c) => card(c, depth + 1)).join('')}`
  }
  const versions = `<section class="wide"><h4>How the story changed</h4>${card(ledger.get(rootId)!, 0)}${family.length === 1 ? '<p class="note">No one has altered this one yet.</p>' : '<p class="note">Highlighted words are new in that version; struck words were dropped. Choose a version to follow it below.</p>'}</section>`

  // ---- who told whom ----
  const nodes = [...picked.hops].sort((a, b) => a[2] - b[2])
  const at = new Map(nodes.map((h) => [h[0], h]))
  const kids = new Map<string, string[]>()
  const tops: string[] = []
  for (const [to, from] of nodes) {
    if (from && at.has(from)) kids.set(from, [...(kids.get(from) ?? []), to])
    else tops.push(to)
  }
  const place = new Map<string, { x: number; y: number }>()
  let rows = 0
  let deepest = 0
  const lay = (id: string, depth: number): number => {
    if (place.has(id)) return place.get(id)!.y
    deepest = Math.max(deepest, depth)
    const p = { x: 70 + depth * 170, y: 0 }
    place.set(id, p)
    const ys = (kids.get(id) ?? []).filter((c) => !place.has(c)).map((c) => lay(c, depth + 1))
    p.y = ys.length ? (ys[0] + ys[ys.length - 1]) / 2 : 18 + rows++ * 50
    return p.y
  }
  for (const id of tops) lay(id, 0)
  for (const [id] of nodes) if (!place.has(id)) lay(id, 0)
  const edges = nodes.map(([to, from]) => {
    if (!from || !place.has(from)) return ''
    const a = place.get(from)!
    const b = place.get(to)!
    return `<path d="M${a.x + 9} ${a.y}C${a.x + 90} ${a.y} ${b.x - 90} ${b.y} ${b.x - 9} ${b.y}" fill="none" stroke="var(--axis)" stroke-width="1.5"/>`
  }).join('')
  const dots = nodes.map(([to, from, t]) => {
    const p = place.get(to)!
    const stance = picked.stances[to] ?? 'u'
    const teller = from && person.has(from) ? from : null
    const origin = teller ? `heard from ${name(teller)}` : picked.origin === 'whisper' ? 'was whispered to' : to === picked.by ? 'started it' : picked.origin === 'natural' ? 'saw it happen' : 'no teller recorded'
    return `<g data-tip="${esc(`${name(to)}: ${STANCE[stance][0].toLowerCase()}\n${origin}\n${when(t)}`)}"><circle cx="${p.x}" cy="${p.y}" r="7" fill="${STANCE[stance][1]}" stroke="var(--surface)" stroke-width="2"/>
      <text x="${p.x}" y="${p.y + 19}" text-anchor="middle" style="fill:var(--ink)">${esc(name(to))}</text><text x="${p.x}" y="${p.y + 30}" text-anchor="middle">${when(t)}</text></g>`
  }).join('')
  const width = 140 + deepest * 170
  const height = Math.max(1, rows) * 50 + 4
  const travel = `<section class="wide"><h4>Who told whom</h4>${legend(STANCE_LEGEND)}<p class="note">“${esc(short(picked.text, 160))}” — read left to right; colour is what each thinks of it now.</p>
    <div class="scroll"><svg viewBox="0 0 ${width} ${height}" width="${width}">${edges}${dots}</svg></div></section>`

  // ---- over time ----
  const end = picked.gone ? picked.track[picked.track.length - 1]?.[0] ?? minute : Math.round(minute)
  // counts change in steps, so hold each value until the next change
  const steps: number[][] = []
  for (const p of picked.track) {
    const last = steps[steps.length - 1]
    if (last) steps.push([p[0], last[1], last[2], last[3]])
    steps.push(p)
  }
  const last = steps[steps.length - 1]
  if (last && end > last[0]) steps.push([end, last[1], last[2], last[3]])
  const series = [{ name: 'Heard it', color: 'var(--ink)', values: steps.map((p) => p[1]) }, { name: 'Believe', color: 'var(--warm)', values: steps.map((p) => p[2]) }, { name: 'Deny', color: 'var(--cold)', values: steps.map((p) => p[3]) }]
  const course = `<section class="wide"><h4>Belief over time</h4>${legend(series.map((s) => [s.name, s.color]))}${lineChart(steps.map((p) => p[0]), series, { width: 1100, height: 200 })}</section>`

  // ---- who carries stories ----
  const told = new Map<string, number>()
  const bent = new Map<string, number>()
  for (const t of all) {
    for (const [, from] of t.hops) if (from && person.has(from)) told.set(from, (told.get(from) ?? 0) + 1)
    if (t.parentId && t.by && person.has(t.by)) bent.set(t.by, (bent.get(t.by) ?? 0) + 1)
  }
  const ranking = (title: string, m: Map<string, number>, unit: string, none: string): string => {
    const list = [...m].sort((a, b) => b[1] - a[1]).slice(0, 10)
    return `<section><h4>${title}</h4>${list.length ? bars(list.map(([id, n]) => ({ label: name(id), value: n, tip: `${name(id)}: ${n} ${unit}` })), list[0][1]) : `<p class="note">${none}</p>`}</section>`
  }

  // ---- who believes what ----
  const living = agents.filter((a) => a.alive)
  const recent = all.slice(0, 15)
  const left = 320
  const cell = 24
  const top = 120
  const label = (t: Trace): string => {
    const before = t.parentId ? ledger.get(t.parentId)?.text.replace(/[.!?]+$/, '') : undefined
    return before && t.text.startsWith(before) ? `↳ …${short(t.text.slice(before.length).replace(/^[.!?,;\s]+/, ''), 50)}` : `${t.parentId ? '↳ ' : ''}${short(t.text, 52)}`
  }
  const grid = recent.map((t, y) => `<g data-story="${esc(t.id)}" style="cursor:pointer"><text x="${left - 8}" y="${top + y * cell + 16}" text-anchor="end" style="fill:var(--ink)">${esc(label(t))}</text></g>${living.map((a, x) => {
    const s = t.stances[a.id]
    return `<rect x="${left + x * cell + 1}" y="${top + y * cell + 1}" width="${cell - 2}" height="${cell - 2}" rx="2" fill="${s ? STANCE[s][1] : 'none'}" stroke="${s ? 'none' : 'var(--grid)'}" data-tip="${esc(`${a.name}: ${s ? STANCE[s][0].toLowerCase() : 'has not heard it'}\n${t.text}`)}"/>`
  }).join('')}`).join('')
  const heads = living.map((a, i) => `<text transform="translate(${left + i * cell + 16},${top - 8}) rotate(-60)">${esc(a.name)}</text>`).join('')
  const beliefs = `<section class="wide"><h4>Who believes what (latest ${recent.length} versions)</h4>${legend([...STANCE_LEGEND, ['Not heard (outline)', 'var(--grid)']])}
    <div class="scroll"><svg viewBox="0 0 ${left + living.length * cell + 70} ${top + recent.length * cell + 4}" width="${left + living.length * cell + 70}">${heads}${grid}</svg></div></section>`

  return `${listing}${versions}${travel}${course}${ranking('Who passes stories on', told, 'people told', 'No one has passed a story on yet.')}${ranking('Who alters stories', bent, 'versions made', 'No one has altered a story yet.')}${beliefs}`
}
