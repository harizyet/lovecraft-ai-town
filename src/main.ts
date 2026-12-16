import { SimulationConfig } from '@/types'

import { SimulationManager } from '@/simulation/SimulationManager'
import { initMobileLayout } from '@/mobile/MobileLayout'
import { audio } from '@/audio/AudioManager'
import { OptionsPanel } from '@/rendering/OptionsPanel'
import './theme.css'
import { runDiag } from './diag'
import { backend, LOAD_KEY } from '@/persistence/BackendClient'
import { SavesPanel } from '@/rendering/SavesPanel'
import { AStarPathfinder, doorOf, isClosedBuilding } from '@/utils/AStarPathfinder'
import { GameMode, isPlayable, setMode, storedMode } from '@/modes/GameMode'
import { showStartMenu } from '@/modes/StartMenu'
import { showEntityIntro } from '@/modes/EntityHud'

// The browser calls the LLM directly, so the endpoint must be one the browser can
// reach. A typical deployment serves this app and proxies /v1/ to a local
// vLLM from the same origin (no CORS, vLLM never exposed to the LAN). `?llm=URL`
// overrides it, e.g. for `npm run dev`.
const llmEndpoint = new URLSearchParams(window.location.search).get('llm') || window.location.origin

const config: SimulationConfig = {
  tickRate: 16,
  mapWidth: 60,
  mapHeight: 40,
  tileSize: 32,
  agentCount: 10,
  llmEndpoint,
  llmModel: new URLSearchParams(window.location.search).get('model') || '', // empty: ask the server which model it serves (see resolveModel)
  conversationChanceMultiplier: 2,
  rumourPropagationMultiplier: 2,
  inventedRumourProbability: 0.01,
  rumourExtremeBeliefProbability: 0.2,
  memoryBufferSize: 25,
}

// ?diag=1 shows what this browser's WebGL can do, instead of starting the game.
if (new URLSearchParams(window.location.search).get('diag') === '1') {
  runDiag()
} else {
  void boot()
}

// With no `?model=`, use whichever model the OpenAI-compatible server reports at /v1/models.
async function resolveModel(): Promise<void> {
  if (config.llmModel) return
  try {
    const res = await fetch(`${config.llmEndpoint.replace(/\/+$/, '')}/v1/models`)
    const id = (await res.json())?.data?.[0]?.id
    if (typeof id === 'string' && id) {
      config.llmModel = id
      return
    }
  } catch { /* fall through */ }
  config.llmModel = 'default'
  console.warn('[LLM] Could not read the model name from /v1/models; using "default". Pass ?model=NAME to set it.')
}

async function boot(): Promise<void> {
  await resolveModel()
  const params = new URLSearchParams(window.location.search)
  // The village comes from browser storage, as always, unless a save was just chosen from Options → Load.
  let saved: Record<string, unknown> | null = null
  let pending: { id: string; run: string } | null = null
  try {
    pending = JSON.parse(sessionStorage.getItem(LOAD_KEY) ?? 'null')
    sessionStorage.removeItem(LOAD_KEY)
  } catch { /* private mode */ }
  const online = await backend.connect()
  if (pending && online) {
    const envelope = await backend.loadSave(pending.id)
    if (envelope) {
      saved = envelope.state as Record<string, unknown>
      backend.setRun(pending.run)
      console.log(`[Saves] loaded save ${pending.id} (day ${envelope.meta.day})`)
    } else {
      console.warn('[Saves] The chosen save could not be loaded; starting from browser storage.')
    }
  }

  // Which mode, and is this a new village? A loaded save reopens in its own mode. `?mode=` and `?capture=1`
  // skip the menu (links, tests); otherwise the start menu asks.
  const urlMode = params.get('mode')
  let mode: GameMode
  let freshEntity = false
  if (saved) {
    mode = isPlayable(saved.mode) ? saved.mode : 'simulator'
  } else if (isPlayable(urlMode) || params.get('capture') === '1' || params.get('menu') === '0') {
    mode = isPlayable(urlMode) ? urlMode : (SimulationManager.peekBrowserVillage()?.mode ?? storedMode() ?? 'simulator')
  } else {
    const existing = SimulationManager.peekBrowserVillage()
    const choice = await showStartMenu(existing)
    mode = choice.mode
    if (choice.fresh) {
      SimulationManager.clearBrowserVillage()
      backend.forgetRun()
      freshEntity = mode === 'entity'
    }
  }
  setMode(mode)
  const simulation = new SimulationManager(config)
  simulation.start(saved)
  new SavesPanel()
  if (new URLSearchParams(window.location.search).get('capture') === '1') Object.assign(window, { __sim: simulation, __audio: audio, __nav: { doorOf, isClosedBuilding, AStarPathfinder } })
  initMobileLayout()
  audio.init()
  new OptionsPanel()
  if (freshEntity) showEntityIntro(() => simulation.beginEntityOpening())

  console.log('AI Town Simulation started')
  console.log(`Map: ${config.mapWidth}x${config.mapHeight} tiles`)
  console.log(`Agents: ${config.agentCount}`)
  console.log('Controls: WASD/Arrows=move, +/-=zoom, 1-9=select agent, Space=pause, Click=select agent')
}
