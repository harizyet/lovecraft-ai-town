import * as THREE from 'three'
import { groundHeight } from './util'
import type { WeatherCondition } from '@/types'

// Rain leaves the whole town wet: every lit surface (roofs, walls, cobbles, grass, coats) turns
// glossier and a little darker, puddles gather in the roads and hollows, and raindrops ring the
// ground. It comes on quickly in rain and takes a good while to dry once the weather clears.

interface Entry {
  mat: THREE.MeshStandardMaterial
  rough: number
  env: number
  gloss: number // how much of the wet sheen this surface takes
}

export class Wetness {
  wet = 0 // 0..1, the sheen
  puddle = 0 // 0..1, standing water (forms slower and dries faster than the sheen)
  private entries: Entry[] = []
  private seen = new WeakSet<THREE.Material>()
  private scanTimer = 0
  private applied = -1
  private splashes: THREE.InstancedMesh
  private splashT: Float32Array
  private splashPos: Float32Array
  private readonly N: number
  private dummy = new THREE.Object3D()

  constructor(private scene: THREE.Scene, lowPower: boolean) {
    this.N = lowPower ? 90 : 220
    const ring = new THREE.RingGeometry(0.06, 0.085, 14)
    ring.rotateX(-Math.PI / 2)
    this.splashes = new THREE.InstancedMesh(ring, new THREE.MeshBasicMaterial({ color: 0xdde8f0, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }), this.N)
    this.splashes.frustumCulled = false
    this.splashes.visible = false
    this.splashT = new Float32Array(this.N)
    this.splashPos = new Float32Array(this.N * 2)
    for (let i = 0; i < this.N; i++) this.splashT[i] = Math.random()
    scene.add(this.splashes)
  }

  // Find any new lit materials in the scene (buildings and villagers appear over time).
  private scan(): void {
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const m of mats) {
        const sm = m as THREE.MeshStandardMaterial
        if (!sm || this.seen.has(sm)) continue
        this.seen.add(sm)
        if (!sm.isMeshStandardMaterial) continue
        if (sm.userData.base !== undefined || sm.userData.noWet) continue // water has its own look
        if (sm.emissiveIntensity > 0.9 && sm.emissive.getHex() !== 0) continue // fires and glowing glass stay put
        this.entries.push({ mat: sm, rough: sm.roughness, env: sm.envMapIntensity, gloss: sm.userData.wetGloss ?? 1 })
      }
    })
  }

  // `focus`/`extent` place the splashes around the camera.
  update(dt: number, t: number, weather: WeatherCondition, focus: THREE.Vector3, extent: number): void {
    const raining = weather === 'rain' || weather === 'storm'
    const hard = weather === 'storm' ? 1 : 0.8
    this.wet += ((raining ? 1 : 0) - this.wet) * Math.min(1, dt * (raining ? 0.35 : 0.012))
    this.puddle += ((raining ? hard : 0) - this.puddle) * Math.min(1, dt * (raining ? 0.12 : 0.02))
    this.puddle = Math.max(0, this.puddle)

    this.scanTimer -= dt
    if (this.scanTimer <= 0) {
      this.scanTimer = 1.5
      this.scan()
    }
    if (Math.abs(this.wet - this.applied) > 0.004) {
      this.applied = this.wet
      const w = this.wet
      for (const e of this.entries) {
        const k = w * e.gloss
        e.mat.roughness = Math.max(0.1, e.rough * (1 - 0.62 * k))
        e.mat.envMapIntensity = e.env * (1 + 1.6 * k)
      }
    }

    // raindrops ringing the ground
    this.splashes.visible = raining && this.wet > 0.2
    if (this.splashes.visible) {
      const E = Math.max(8, extent * 0.55)
      for (let i = 0; i < this.N; i++) {
        this.splashT[i] += dt * (1.8 + (i % 5) * 0.25)
        if (this.splashT[i] >= 1) {
          this.splashT[i] = Math.random() * 0.1
          this.splashPos[i * 2] = focus.x + (Math.random() * 2 - 1) * E
          this.splashPos[i * 2 + 1] = focus.z + (Math.random() * 2 - 1) * E
        }
        const x = this.splashPos[i * 2]
        const z = this.splashPos[i * 2 + 1]
        const k = this.splashT[i]
        this.dummy.position.set(x, groundHeight(x, z) + 0.075, z)
        const s = 0.3 + k * 1.5
        this.dummy.scale.set(s, 1, s)
        this.dummy.updateMatrix()
        this.splashes.setMatrixAt(i, this.dummy.matrix)
      }
      this.splashes.instanceMatrix.needsUpdate = true
      ;(this.splashes.material as THREE.MeshBasicMaterial).opacity = 0.32 * Math.min(1, this.wet * 1.4)
    }
    void t
  }
}
