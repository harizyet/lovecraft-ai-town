import { SimulationConfig } from '@/types'

import { SimulationManager } from '@/simulation/SimulationManager'
import { initMobileLayout } from '@/mobile/MobileLayout'
import { audio } from '@/audio/AudioManager'
import { OptionsPanel } from '@/rendering/OptionsPanel'
import './theme.css'
import { runDiag } from './diag'
import { AStarPathfinder, doorOf, isClosedBuilding } from '@/utils/AStarPathfinder'

// The browser calls the LLM directly, so the endpoint must be one the browser can
// reach. The LXC deployment serves this app and proxies /v1/ to the local vLLM host's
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
  llmModel: 'local-model', // the model name the local vLLM host's vLLM serves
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
  const simulation = new SimulationManager(config)
  simulation.start()
  if (new URLSearchParams(window.location.search).get('capture') === '1') Object.assign(window, { __sim: simulation, __audio: audio, __nav: { doorOf, isClosedBuilding, AStarPathfinder } })
  initMobileLayout()
  audio.init()
  new OptionsPanel()

  console.log('AI Town Simulation started')
  console.log(`Map: ${config.mapWidth}x${config.mapHeight} tiles`)
  console.log(`Agents: ${config.agentCount}`)
  console.log('Controls: WASD/Arrows=move, +/-=zoom, 1-9=select agent, Space=pause, Click=select agent')
}
