#!/usr/bin/env node
// Run a village with no graphics and read what happened.
//   whispers may be "DAY|WHO|TEXT"; --investigator DAY sends for one; --entity-player plays the Entity
//   npm run headless -- --llm http://HOST --days 12 [--mode entity] [--out DIR] [--whisper "..."] [--full-routine]
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createServer } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { values: args } = parseArgs({
  options: {
    llm: { type: 'string', default: process.env.VILLAGE_LLM ?? 'http://127.0.0.1:8000' },
    model: { type: 'string' },
    mode: { type: 'string', default: 'simulator' },
    days: { type: 'string', default: '12' },
    minutes: { type: 'string', default: '240' },
    out: { type: 'string', default: join(root, 'headless-runs', new Date().toISOString().replace(/[:.]/g, '-')) },
    whisper: { type: 'string', multiple: true, default: [] },
    concurrency: { type: 'string', default: '6' },
    'full-routine': { type: 'boolean', default: false },
    'log-decisions': { type: 'boolean', default: false },
    'shadow-rules': { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
    investigator: { type: 'string', default: '0' },
    'entity-player': { type: 'boolean', default: false },
    seed: { type: 'string' },
  },
})

// the same seed rolls the same dice; the model's answers and their timing still vary from run to run
const seed = Number(args.seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0
let dice = seed
Math.random = () => {
  dice = (dice + 0x6d2b79f5) >>> 0
  let t = Math.imul(dice ^ (dice >>> 15), 1 | dice)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const endpoint = args.llm.replace(/\/+$/, '').replace(/\/v1$/, '')
const out = resolve(args.out)
mkdirSync(out, { recursive: true })

// the few browser things the village's code reaches for
const store = new Map()
const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }
const search = `?llmConcurrency=${Number(args.concurrency)}${args['full-routine'] ? '' : '&routine=rules'}${args['log-decisions'] ? '&logDecisions=1' : ''}${args['shadow-rules'] ? '&shadowRules=1' : ''}`
globalThis.localStorage = storage
globalThis.sessionStorage = storage
globalThis.document = { body: { dataset: {} } }
globalThis.window = {
  location: { search, origin: endpoint },
  setTimeout, clearTimeout,
  dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {},
}

// the game's own logging is noisy; keep it in a file unless asked for
const say = console.log.bind(console)
if (!args.verbose) for (const level of ['log', 'warn', 'error', 'info', 'debug']) {
  console[level] = (...parts) => appendFileSync(join(out, 'debug.log'), `${parts.map((p) => p?.stack ?? String(p)).join(' ')}\n`)
}

const server = await createServer({ configFile: join(root, 'vite.config.ts'), root, appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null } })
try {
  let model = args.model
  if (!model) model = (await (await fetch(`${endpoint}/v1/models`)).json()).data[0].id
  const { runHeadless } = await server.ssrLoadModule('/src/headless/Headless.ts')
  say(`Running headless against ${endpoint} (${model}), seed ${seed}. Writing to ${out}`)
  await runHeadless({
    endpoint, model, seed, mode: args.mode, days: Number(args.days), maxMinutes: Number(args.minutes), whispers: args.whisper,
    investigatorDay: Number(args.investigator), entityPlayer: args['entity-player'],
    log: (line) => { say(line); appendFileSync(join(out, 'events.log'), `${line}\n`) },
    write: (file, text) => writeFileSync(join(out, file), text),
  })
  say(`Done. Read ${join(out, 'chronicle.md')}`)
} catch (error) {
  say(`Failed: ${error.stack ?? error.message}`)
  process.exitCode = 1
} finally {
  await server.close()
}
process.exit()
