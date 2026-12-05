import { CameraState, Vector2 } from '@/types'

// Lets a renderer that views the map at an angle (the 3D renderer) answer the
// screen<->map questions for every caller that used to assume a flat top-down view.
// `panScaleY` is how much further the map must move vertically than horizontally to
// follow a drag, because the tilted view foreshortens the map's depth.
export interface CameraProjector {
  worldToScreen(worldX: number, worldY: number, canvasWidth: number, canvasHeight: number): Vector2
  screenToWorld(screenX: number, screenY: number, canvasWidth: number, canvasHeight: number): Vector2
  panScaleY: number
}

export class Camera {
  private projector: CameraProjector | null = null
  setProjector(projector: CameraProjector | null): void {
    this.projector = projector
  }

  getInsets(): { left: number; right: number; top: number; bottom: number } {
    return { left: this.leftInsetPx, right: this.rightInsetPx, top: this.topInsetPx, bottom: this.bottomInsetPx }
  }

  public position: Vector2
  public zoom: number
  public targetId: string | undefined
  public minZoom: number
  public maxZoom: number
  public smoothness: number

  private targetPosition: Vector2
  private targetZoom: number

  // Kept so pan/zoom can be clamped to the map every frame (see
  // clampToMapBounds) -- Infinity until setMinZoomToFitMap runs once at
  // startup, so an unconfigured Camera behaves exactly as before.
  private viewportWidth = Infinity
  private viewportHeight = Infinity
  private mapWidthPx = Infinity
  private mapHeightPx = Infinity

  // Screen-space px the fixed DOM panels occupy along each edge (World
  // State/Rumour tracker on the left, Agent States on the right, the
  // Deity-abilities/Simulation-Controls/Entity-summon bar on top, the
  // active-conversation panel along the bottom -- see SimulationManager)
  // -- pan clamping pulls the map edge in by this much so panning all the
  // way to an edge doesn't leave that strip of map sitting unclickable
  // underneath the GUI.
  private leftInsetPx = 0
  private rightInsetPx = 0
  private topInsetPx = 0
  private bottomInsetPx = 0

  constructor(config: Partial<CameraState> = {}) {
    this.position = config.position ?? { x: 0, y: 0 }
    this.zoom = config.zoom ?? 1
    this.targetId = config.targetId
    this.minZoom = config.minZoom ?? 0.3
    this.maxZoom = config.maxZoom ?? 3
    this.smoothness = 0.08
    this.targetPosition = { ...this.position }
    this.targetZoom = this.zoom
  }

  setTarget(agentId: string | undefined): void {
    this.targetId = agentId
  }

  setHorizontalPanInset(leftPx: number, rightPx: number): void {
    this.leftInsetPx = leftPx
    this.rightInsetPx = rightPx
  }

  setVerticalPanInset(topPx: number, bottomPx: number): void {
    this.topInsetPx = topPx
    this.bottomInsetPx = bottomPx
  }

  // Caps how far out the camera can zoom to the point the whole map first
  // becomes visible -- any further out just shows empty void beyond the
  // map's edges with no more of the town actually revealed. Recomputed
  // whenever the viewport resizes, since the fit point depends on it.
  setMinZoomToFitMap(viewportWidth: number, viewportHeight: number, mapWidthPx: number, mapHeightPx: number): void {
    this.viewportWidth = viewportWidth
    this.viewportHeight = viewportHeight
    this.mapWidthPx = mapWidthPx
    this.mapHeightPx = mapHeightPx

    const fitZoom = Math.min(viewportWidth / mapWidthPx, viewportHeight / mapHeightPx)
    this.minZoom = Math.min(fitZoom, this.maxZoom)
    if (this.targetZoom < this.minZoom) this.targetZoom = this.minZoom
    if (this.zoom < this.minZoom) this.zoom = this.minZoom
  }

  // Keeps the camera from panning (drag or WASD/arrows) past the map's
  // edges, at whatever the current zoom happens to be -- otherwise the
  // whole town can drift off-screen into empty void with nothing to pan
  // back toward. Clamps to the map's center on an axis where the viewport
  // is wider than the map itself at this zoom, rather than leaving a
  // degenerate empty range.
  private clampToMapBounds(pos: Vector2): void {
    const halfViewW = this.viewportWidth / (2 * this.zoom)
    const halfViewH = (this.viewportHeight / (2 * this.zoom)) * (this.projector?.panScaleY ?? 1)
    const leftInset = this.leftInsetPx / this.zoom
    const rightInset = this.rightInsetPx / this.zoom
    const topInset = this.topInsetPx / this.zoom
    const bottomInset = this.bottomInsetPx / this.zoom

    // When the map (at this zoom) is narrower/shorter than the viewport,
    // there's no edge to pan to at all -- center the map within the space
    // the GUI insets leave available, rather than the raw viewport, so it
    // doesn't end up sitting lopsided behind the panels on one side.
    pos.x = this.mapWidthPx <= halfViewW * 2
      ? this.mapWidthPx / 2 - (leftInset - rightInset) / 2
      : Math.max(halfViewW - leftInset, Math.min(this.mapWidthPx - halfViewW + rightInset, pos.x))

    pos.y = this.mapHeightPx <= halfViewH * 2
      ? this.mapHeightPx / 2 - (topInset - bottomInset) / 2
      : Math.max(halfViewH - topInset, Math.min(this.mapHeightPx - halfViewH + bottomInset, pos.y))
  }

  followPosition(position: Vector2, tileSize: number): void {
    this.targetPosition = {
      x: position.x * tileSize + tileSize / 2,
      y: position.y * tileSize + tileSize / 2,
    }
    this.clampToMapBounds(this.targetPosition)
  }

  pan(dx: number, dy: number): void {
    this.targetPosition.x += dx
    this.targetPosition.y += dy * (this.projector?.panScaleY ?? 1)
    this.clampToMapBounds(this.targetPosition)
  }

  zoomIn(): void {
    this.targetZoom = Math.min(this.targetZoom * 1.2, this.maxZoom)
  }

  zoomOut(): void {
    this.targetZoom = Math.max(this.targetZoom / 1.2, this.minZoom)
  }

  update(): void {
    this.position.x += (this.targetPosition.x - this.position.x) * this.smoothness
    this.position.y += (this.targetPosition.y - this.position.y) * this.smoothness
    this.zoom += (this.targetZoom - this.zoom) * this.smoothness
    this.clampToMapBounds(this.position)
  }

  // The world-space rectangle that's both currently on-screen and clear of
  // the fixed GUI panels -- the same box clampToMapBounds keeps the camera
  // itself pinned inside of near an edge, but exposed here for anything
  // that needs to stay visibly on-screen at the CURRENT camera position,
  // like a speech bubble anchored to an agent standing at the map's edge
  // (see TownScene.renderSpeechBubbles).
  getSafeWorldBounds(): { left: number; right: number; top: number; bottom: number } {
    const halfViewW = this.viewportWidth / (2 * this.zoom)
    const halfViewH = this.viewportHeight / (2 * this.zoom)
    return {
      left: this.position.x - halfViewW + this.leftInsetPx / this.zoom,
      right: this.position.x + halfViewW - this.rightInsetPx / this.zoom,
      top: this.position.y - halfViewH + this.topInsetPx / this.zoom,
      bottom: this.position.y + halfViewH - this.bottomInsetPx / this.zoom,
    }
  }

  worldToScreen(worldX: number, worldY: number, canvasWidth: number, canvasHeight: number): Vector2 {
    if (this.projector) return this.projector.worldToScreen(worldX, worldY, canvasWidth, canvasHeight)
    return {
      x: (worldX - this.position.x) * this.zoom + canvasWidth / 2,
      y: (worldY - this.position.y) * this.zoom + canvasHeight / 2,
    }
  }

  screenToWorld(screenX: number, screenY: number, canvasWidth: number, canvasHeight: number): Vector2 {
    if (this.projector) return this.projector.screenToWorld(screenX, screenY, canvasWidth, canvasHeight)
    return {
      x: (screenX - canvasWidth / 2) / this.zoom + this.position.x,
      y: (screenY - canvasHeight / 2) / this.zoom + this.position.y,
    }
  }
}
