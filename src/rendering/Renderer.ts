import Phaser from 'phaser'
import { SimulationConfig, DayNightCycle, AgentState, WeatherState, IllustrationShot } from '@/types'
import { World } from '@/world/World'
import { Camera } from '@/rendering/Camera'
import { TownScene, TownSceneSimulationState } from '@/rendering/TownScene'
import { showRendererNotice } from './RendererNotice'
import { Renderer3D } from '@/rendering3d/Renderer3D'

export type { TownSceneSimulationState }

// What the simulation needs from whatever draws the town.
export interface GameRenderer {
  readonly canvas: HTMLCanvasElement
  setSelectedAgent(id: string | undefined): void
  render(agents: AgentState[], dayNight: DayNightCycle, weather: WeatherState, simulation: TownSceneSimulationState): void
  // 3D only: which villager is under a screen point (the ground-plane guess is not
  // good enough when figures stand up out of it).
  pickAgentId?(clientX: number, clientY: number): string | undefined
  // 3D only: take a picture of the village from a directed camera angle (for the chronicle). Resolves with
  // a developed JPEG data URL, or null if it could not be taken.
  captureShot?(shot: IllustrationShot): Promise<string | null>
}

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas')
    const gl = c.getContext('webgl2') // Three.js 0.180 needs WebGL 2 (iOS 15+)
    // give the probe's context back, so it does not count against the real one
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return !!gl
  } catch {
    return false
  }
}

export type RendererKind = '2d' | '3d'
const PREF_KEY = 'ai-town-renderer'
let activeKind: RendererKind = '3d'

/** Which renderer is actually drawing the town. */
export function getActiveRenderer(): RendererKind {
  return activeKind
}

/** The renderer the player chose in the options screen, if any. */
export function getRendererPreference(): RendererKind | null {
  try {
    const v = localStorage.getItem(PREF_KEY)
    return v === '2d' || v === '3d' ? v : null
  } catch {
    return null
  }
}

/** Remember the choice and reload: the village is saved on page hide and restored on load. */
export function switchRenderer(kind: RendererKind): void {
  try {
    localStorage.setItem(PREF_KEY, kind)
    sessionStorage.removeItem('r3dFailed') // choosing 3D means trying it again
  } catch {
    // storage unavailable: the address parameter below still does the job
  }
  const url = new URL(window.location.href)
  url.searchParams.set('renderer', kind)
  window.location.replace(url.toString())
}

// 3D by default; the player's choice in the options screen (or `?renderer=2d|3d`) overrides; (or a browser without WebGL) gets the original Phaser view.
export function createRenderer(container: HTMLElement, world: World, camera: Camera, config: SimulationConfig): GameRenderer {
  const params = new URLSearchParams(window.location.search)
  const want = params.get('renderer') ?? getRendererPreference()
  let reason = ''
  let failedBefore = false
  try {
    failedBefore = sessionStorage.getItem('r3dFailed') === '1'
  } catch {
    // storage unavailable
  }
  if (want === '2d') reason = ''
  else if (failedBefore && want !== '3d') reason = 'The 3D view could not draw on this device last time, so the 2D map is shown. Add ?renderer=3d to the address to try 3D again.'
  else if (!webglAvailable()) reason = 'This browser would not give the page WebGL 2, so the 2D map is shown. In Chrome this often follows a graphics crash: close Chrome completely (swipe it away in the app switcher), reopen, and load the page again. Firefox works too.'
  else {
    // first try the full-quality renderer, then a plainer one before giving up on 3D
    for (const plain of [false, true]) {
      try {
        if (params.get('capture') === '1' && params.get('forcefail') === '1') throw new Error('forced failure (test)')
        ;(window as unknown as { __r3dPlain?: boolean }).__r3dPlain = plain
        const r3d = new Renderer3D(container, world, camera, config)
        activeKind = '3d'
        return r3d
      } catch (err) {
        console.warn(`3D renderer failed${plain ? ' (plain)' : ''}`, err)
        container.replaceChildren() // drop whatever the failed attempt left behind
        reason = `The 3D view could not start (${err instanceof Error ? err.message : String(err)}), so the 2D map is shown.`
      }
    }
  }
  if (reason) {
    // wait for the page so the notice is not lost
    window.setTimeout(() => showRendererNotice(reason), 600)
  }
  activeKind = '2d'
  return new Renderer(container, world, camera, config)
}

// Thin bootstrap around the Phaser game instance. All actual drawing lives
// in TownScene; this class exists so SimulationManager's game loop keeps the
// same render(...)-once-per-tick call shape it always had; the state that
// call carries is just forwarded into the scene, which redraws itself off
// its own Phaser update() tick.
export class Renderer implements GameRenderer {
  private game: Phaser.Game
  private scene: TownScene
  readonly canvas: HTMLCanvasElement

  constructor(container: HTMLElement, world: World, camera: Camera, config: SimulationConfig) {
    this.scene = new TownScene(world, camera, config)

    this.game = new Phaser.Game({
      type: Phaser.AUTO,
      parent: container,
      width: window.innerWidth,
      height: window.innerHeight,
      backgroundColor: '#1a1a2e',
      scale: {
        mode: Phaser.Scale.RESIZE,
        width: window.innerWidth,
        height: window.innerHeight,
      },
      scene: [this.scene],
    })

    this.canvas = this.game.canvas
    // Kept so the rest of the app (input handlers, cursor styling) can keep
    // addressing the game canvas by this id, unchanged from the pre-Phaser
    // setup.
    this.canvas.id = 'gameCanvas'
  }

  setSelectedAgent(id: string | undefined): void {
    this.scene.setSelectedAgent(id)
  }

  render(
    agents: AgentState[],
    dayNight: DayNightCycle,
    weather: WeatherState,
    simulation: TownSceneSimulationState
  ): void {
    this.scene.setSnapshot({ agents, dayNight, weather, simulation })
  }
}
