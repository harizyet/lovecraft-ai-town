// The monitor's "Model calls" tab: how the model is serving the village, villager by villager.

import { bars, esc, legend, lineChart, when } from './charts'
import { CATEGORIES, FAILURES, categoryOf, llmLog, type LlmLog, type Tally } from './llmLog'

export interface LlmSelection { agent: string | null; problems: boolean; call: number | null }

const KIND_NAMES: Record<string, string> = {
  decide: 'Decision', planDay: 'Day plan', generateConversation: 'Conversation', voteOnCourt: 'Court vote', defendAtCourt: 'Court defence',
  respondToDeity: 'Reply to a god', voteOnPolicy: 'Policy vote', generatePoliticalEventText: 'Political wording', generateNarrativeText: 'World event text', generateInvestigatorSuccessor: 'Investigator successor', generateInvestigatorCaseNote: 'Investigator case note',
  directIllustration: 'Picture direction', writeArticle: 'Gazette article', commentOnCourtOutcome: 'Verdict statement', interpretDivineRevelation: 'Revelation',
  generateDailyPropheticClaim: 'Prophecy', classifyForbiddenKnowledge: 'Forbidden knowledge check', interpretExistentialReaction: 'Existential reaction',
  generateCultName: 'Cult name', generateCultScheme: 'Cult scheme', narrateKeyMoment: 'Chronicle entry', concludeObsession: 'Obsession',
}
const kindName = (kind: string): string => {
  const [base, why] = kind.split(' · ')
  return `${KIND_NAMES[base] ?? esc(base)}${why ? ` · ${esc(why.replace(/_/g, ' '))}` : ''}`
}
const OUTCOME_NAMES: Record<string, string> = {
  ok: 'ok', timeout: 'timed out', network: 'no connection', http: 'server error', unreadable: 'unreadable reply', rejected: 'reply rejected', error: 'failed', abandoned: 'given up on',
}

const failed = (t: Tally): number => FAILURES.reduce((n, k) => n + t[k as 'timeout'], 0)
const secs = (ms: number): string => `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)}s`
const percentile = (values: number[], p: number): number => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

export function llmView(pick: LlmSelection, log: LlmLog = llmLog): string {
  const all = log.total()
  const tile = (label: string, value: string | number): string => `<div><span>${label}</span><b>${value}</b></div>`
  const tiles = `<section class="wide" style="background:none;border:0;padding:0;"><div class="tiles">
      ${tile('Calls', all.calls)}${tile('Succeeded', all.calls ? `${Math.round((all.ok / all.calls) * 100)}%` : '–')}
      ${tile('Median latency', secs(percentile(all.recent, 50)))}${tile('95th percentile', secs(percentile(all.recent, 95)))}
      ${tile('Never answered', all.timeout + all.abandoned)}${tile('Flawed replies', all.flawed + all.unreadable + all.rejected)}
      ${tile('Fallbacks', all.fallbacks)}${tile('Queue locks', log.lockCount)}
    </div>${all.calls ? '' : '<p class="note">No request has reached the model yet.</p>'}</section>`

  const times = log.buckets.map((b) => b.t)
  const charts = `<section><h4>Average latency, seconds</h4>${lineChart(times, [{ name: 'Seconds', color: 'var(--s1)', values: log.buckets.map((b) => (b.calls ? Math.round(b.ms / b.calls / 100) / 10 : null)) }])}</section>
    <section><h4>Calls, failures and fallbacks per hour</h4>${legend([['Calls', 'var(--s1)'], ['Failed', 'var(--s2)'], ['Fallbacks', 'var(--s3)']])}${lineChart(times, [
      { name: 'Calls', color: 'var(--s1)', values: log.buckets.map((b) => b.calls) },
      { name: 'Failed', color: 'var(--s2)', values: log.buckets.map((b) => b.failed) },
      { name: 'Fallbacks', color: 'var(--s3)', values: log.buckets.map((b) => b.fallbacks) },
    ])}</section>`

  const locks = `<section class="wide"><h4>Queue locks: every villager waiting for the model at once</h4>
    <p class="note">${log.lockCount} lock${log.lockCount === 1 ? '' : 's'}${log.lockCount ? `, ${secs(log.lockSeconds * 1000)} in all, ${log.locks.filter((l) => l.broken).length} of the last ${log.locks.length} ended by the watchdog` : ''}.
    ${log.nearLockCount} time${log.nearLockCount === 1 ? '' : 's'} at least 70% were waiting.${log.lockedNow ? ' <b>Locked now.</b>' : ''}</p>
    ${log.locks.length ? `<div class="scroll list"><table><tr><th>When</th><th>Lasted</th><th>Waiting</th><th>Ended</th></tr>${[...log.locks].reverse().map((l) =>
      `<tr><td>${when(l.t)}</td><td>${secs(l.seconds * 1000)}</td><td>${l.waiting}</td><td>${l.broken ? 'broken by the watchdog' : 'on its own'}</td></tr>`).join('')}</table></div>` : ''}</section>`

  const open = log.waitingNow()
  const waitingNow = `<section class="wide"><h4>Waiting for a reply now (${open.length})</h4>${open.length ? `<div class="scroll list"><table><tr><th>Villager</th><th>Query</th><th>So far</th></tr>${open.map((c) =>
    `<tr><td>${esc(c.agent)}</td><td>${KIND_NAMES[c.kind] ?? esc(c.kind)}</td><td>${secs(c.ms)}</td></tr>`).join('')}</table></div>` : '<p class="note">Nothing is outstanding.</p>'}</section>`

  const names = Object.keys(log.agents).sort((a, b) => log.agents[b].calls - log.agents[a].calls)
  const agents = `<section class="wide"><h4>By villager</h4><p class="note">Choose a row to see only that villager's calls below. A conversation is counted for the one who opened it.</p>
    <div class="scroll"><table><tr><th>Villager</th><th>Calls</th><th>Failed</th><th>Never answered</th><th>Flawed</th><th>Retries</th><th>Gave up</th><th>Fallbacks</th><th>Discarded</th><th>Median</th><th>95th</th><th>Slowest</th><th>Queue wait (avg / most)</th></tr>${names.map((name) => {
      const t = log.agents[name]
      return `<tr data-caller="${esc(name)}" class="${pick.agent === name ? 'on' : ''}"><td>${esc(name)}</td><td>${t.calls}</td><td>${failed(t)}</td><td>${t.timeout + t.abandoned}</td><td>${t.flawed}</td><td>${t.retries}</td><td>${t.gaveUp}</td><td>${t.fallbacks}</td><td>${t.discarded}</td><td>${secs(percentile(t.recent, 50))}</td><td>${secs(percentile(t.recent, 95))}</td><td>${secs(t.maxMs)}</td><td>${t.waits ? `${secs(t.waitMs / t.waits)} / ${secs(t.maxWaitMs)}` : '–'}</td></tr>`
    }).join('')}</table></div></section>`

  const totalMs = Object.values(log.categories).reduce((n, t) => n + t.totalMs, 0)
  const cats = CATEGORIES.filter((c) => log.categories[c])
  // three series colours exist: the three that matter most get them, the rest share one grey
  const lines: [string, string][] = [['Villager decisions', 'var(--s1)'], ['Narrative', 'var(--s2)'], ['Conversation', 'var(--s3)']]
  const rest = (b: { cat?: Record<string, number> }): number => Object.entries(b.cat ?? {}).filter(([c]) => !lines.some(([n]) => n === c)).reduce((n, [, v]) => n + v, 0)
  const purpose = `<section class="wide"><h4>By purpose: what the model is busy with</h4>
    <p class="note">Villager decisions are what the villagers do next; planning is their day; narrative is the gazette, chronicle and event text; judgement is courts and votes. Share is of the model's total time spent answering.</p>
    ${cats.length ? `<h4 style="margin-top:10px;">Share of model time</h4>${bars([...cats].sort((a, b) => log.categories[b].totalMs - log.categories[a].totalMs).map((c) => ({ label: c, value: totalMs ? (log.categories[c].totalMs / totalMs) * 100 : 0, tip: `${c}: ${Math.round(totalMs ? (log.categories[c].totalMs / totalMs) * 100 : 0)}% of model time, ${log.categories[c].calls} calls, ${secs(log.categories[c].totalMs)}` })), 100)}
    <div class="scroll"><table><tr><th>Purpose</th><th>Calls</th><th>Model time</th><th>Share</th><th>Average</th><th>Median</th><th>95th</th><th>Slowest</th><th>Prompt tokens (avg)</th><th>Reply tokens (avg)</th><th>Failed</th></tr>${[...cats].sort((a, b) => log.categories[b].totalMs - log.categories[a].totalMs).map((c) => {
      const t = log.categories[c]
      return `<tr><td>${c}</td><td>${t.calls}</td><td>${secs(t.totalMs)}</td><td>${totalMs ? Math.round((t.totalMs / totalMs) * 100) : 0}%</td><td>${secs(t.calls ? t.totalMs / t.calls : 0)}</td><td>${secs(percentile(t.recent, 50))}</td><td>${secs(percentile(t.recent, 95))}</td><td>${secs(t.maxMs)}</td><td>${t.calls ? Math.round(t.promptTokens / t.calls) : 0}</td><td>${t.calls ? Math.round(t.replyTokens / t.calls) : 0}</td><td>${failed(t)}</td></tr>`
    }).join('')}</table></div>` : '<p class="note">Nothing yet.</p>'}</section>
    <section class="wide"><h4>Model time by purpose, seconds per period</h4>${legend([...lines, ['Everything else', 'var(--other)']])}${lineChart(times, [...lines.map(([name, color]) => ({ name, color, values: log.buckets.map((b) => Math.round((b.cat?.[name] ?? 0) / 1000)) })), { name: 'Everything else', color: 'var(--other)', values: log.buckets.map((b) => Math.round(rest(b) / 1000)) }])}</section>`
  const kinds = `<section class="wide"><h4>By kind of query</h4><div class="scroll"><table><tr><th>Query</th><th>Purpose</th><th>Calls</th><th>Model time</th><th>Share</th><th>Succeeded</th><th>Never answered</th><th>No connection / server</th><th>Unreadable / rejected</th><th>Flawed</th><th>Median</th><th>95th</th><th>Prompt tokens (avg)</th><th>Reply tokens (avg)</th></tr>${Object.entries(log.kinds).sort((a, b) => b[1].calls - a[1].calls).map(([kind, t]) =>
    `<tr><td>${kindName(kind)}</td><td>${categoryOf(kind)}</td><td>${t.calls}</td><td>${secs(t.totalMs)}</td><td>${totalMs ? Math.round((t.totalMs / totalMs) * 100) : 0}%</td><td>${t.ok}</td><td>${t.timeout + t.abandoned}</td><td>${t.network + t.http}</td><td>${t.unreadable + t.rejected}</td><td>${t.flawed}</td><td>${secs(percentile(t.recent, 50))}</td><td>${secs(percentile(t.recent, 95))}</td><td>${t.calls ? Math.round(t.promptTokens / t.calls) : 0}</td><td>${t.calls ? Math.round(t.replyTokens / t.calls) : 0}</td></tr>`).join('')}</table></div></section>`

  const counted = (title: string, counts: Record<string, number>, empty: string): string => {
    const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }))
    return `<section class="long"><h4>${title}</h4>${rows.length ? bars(rows, rows[0].value) : `<p class="note">${empty}</p>`}</section>`
  }

  const shown = log.calls.filter((c) => (!pick.agent || c.agent === pick.agent) && (!pick.problems || c.outcome !== 'ok' || c.issues.length)).slice(-80).reverse()
  const chosen = log.calls.find((c) => c.id === pick.call)
  const recent = `<section class="wide"><h4>Recent calls${pick.agent ? `: ${esc(pick.agent)}` : ''}</h4>
    <div class="row"><button data-problems="all" aria-pressed="${!pick.problems}">All</button><button data-problems="only" aria-pressed="${pick.problems}">Problems only</button></div>
    ${chosen ? `<div class="detail"><p class="note">${when(chosen.t)} · ${esc(chosen.agent)} · ${KIND_NAMES[chosen.kind] ?? esc(chosen.kind)} · ${secs(chosen.ms)} · ${OUTCOME_NAMES[chosen.outcome]}${chosen.issues.length ? ` · ${esc(chosen.issues.join(', '))}` : ''}${chosen.error ? `<br>${esc(chosen.error)}` : ''}</p>
      <p class="note">Reply</p><pre class="scroll">${esc(chosen.response || '(none)')}</pre>
      <p class="note">End of the question put to it</p><pre class="scroll">${esc(chosen.prompt || '(not kept after a reload)')}</pre></div>` : ''}
    ${shown.length ? `<div class="scroll list"><table><tr><th>When</th><th>Villager</th><th>Query</th><th>Took</th><th>Result</th></tr>${shown.map((c) =>
      `<tr data-call="${c.id}" class="${pick.call === c.id ? 'on' : ''}"><td>${when(c.t)}</td><td>${esc(c.agent)}</td><td>${KIND_NAMES[c.kind] ?? esc(c.kind)}</td><td>${secs(c.ms)}</td><td>${c.outcome === 'ok' ? '' : '⚠ '}${OUTCOME_NAMES[c.outcome]}${c.issues.length ? ` · ${esc(c.issues.join(', '))}` : ''}</td></tr>`).join('')}</table></div>` : '<p class="note">Nothing to show.</p>'}</section>`

  return tiles + charts + purpose + waitingNow + locks + agents + kinds
    + counted('Actions chosen', log.answers.action ?? {}, 'No decisions yet.') + counted('Moods answered', log.answers.emotion ?? {}, 'No decisions yet.')
    + counted('Votes cast', log.answers.choice ?? {}, 'No votes yet.') + counted('What was wrong with replies', log.issues, 'Nothing so far.')
    + counted('When the game did without the model', log.fallbackKinds, 'Never so far.') + recent
}
