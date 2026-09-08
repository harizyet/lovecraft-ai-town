import Phaser from 'phaser'
import { SimulationConfig, DayNightCycle, AgentState, WeatherState } from '@/types'
import { World } from '@/world/World'
import { Camera } from '@/rendering/Camera'
import { TownScene, TownSceneSimulationState } from '@/rendering/TownScene'

// Thin bootstrap around the Phaser game instance. All actual drawing lives
// in TownScene; this class exists so SimulationManager's game loop keeps the
// same render(...)-once-per-tick call shape it always had; the state that
// call carries is just forwarded into the scene, which redraws itself off
// its own Phaser update() tick.
export class Renderer {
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
