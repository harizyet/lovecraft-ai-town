import Phaser from 'phaser'
import { SimulationConfig, DayNightCycle, AgentState, WeatherState } from '@/types'
import { World } from '@/world/World'
import { Camera } from '@/rendering/Camera'
import { TownScene, TownSceneSimulationState } from '@/rendering/TownScene'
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
}

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas')
    return !!c.getContext('webgl2') // Three.js 0.180 needs WebGL 2 (iOS 15+)
  } catch {
    return false
  }
}

// 3D by default; `?renderer=2d` (or a browser without WebGL) gets the original Phaser view.
export function createRenderer(container: HTMLElement, world: World, camera: Camera, config: SimulationConfig): GameRenderer {
  const want = new URLSearchParams(window.location.search).get('renderer')
  if (want !== '2d' && webglAvailable()) {
    try {
      return new Renderer3D(container, world, camera, config)
    } catch (err) {
      console.warn('3D renderer failed, falling back to 2D', err)
    }
  }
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
