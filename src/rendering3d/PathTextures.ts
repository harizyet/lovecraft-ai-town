import * as THREE from 'three'
import { hash2 } from './util'

// Procedural surfaces for the roads (cobbles), the paths (packed earth) and the worn verge
// between them and the grass. All tile seamlessly; they are mapped in world space so the
// stones carry straight on across tile boundaries.

const SIZE = 512

// Value noise that wraps every `period` lattice steps, so a texture made from it tiles.
function tnoise(x: number, y: number, period: number, seed: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const sx = fx * fx * (3 - 2 * fx)
  const sy = fy * fy * (3 - 2 * fy)
  const p = (i: number, j: number): number => hash2(((i % period) + period) % period + seed, ((j % period) + period) % period + seed * 7)
  const a = p(x0, y0)
  const b = p(x0 + 1, y0)
  const c = p(x0, y0 + 1)
  const d = p(x0 + 1, y0 + 1)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

function tfbm(u: number, v: number, base: number, seed: number): number {
  return tnoise(u * base, v * base, base, seed) * 0.55 + tnoise(u * base * 2, v * base * 2, base * 2, seed + 3) * 0.3 + tnoise(u * base * 4, v * base * 4, base * 4, seed + 9) * 0.15
}

function toTexture(canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = 4
  if (srgb) t.colorSpace = THREE.SRGBColorSpace
  return t
}

const STONES: [number, number, number][] = [
  [118, 114, 104],
  [100, 98, 94],
  [132, 122, 106],
  [90, 94, 98],
  [124, 116, 100],
  [108, 104, 96],
]

// Rounded, uneven cobblestones set in dark mortar.
export function cobbleTextures(): { map: THREE.Texture; bump: THREE.Texture } {
  const N = 17
  const pts: { x: number; y: number }[] = []
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      // a brick-like stagger plus jitter reads as laid cobbles
      const off = j % 2 ? 0.5 : 0
      pts.push({ x: (i + off + 0.15 + hash2(i + 3, j * 5) * 0.7) / N, y: (j + 0.15 + hash2(i * 7, j + 11) * 0.7) / N })
    }
  }
  const cv = document.createElement('canvas')
  cv.width = cv.height = SIZE
  const g = cv.getContext('2d')!
  const img = g.createImageData(SIZE, SIZE)
  const bc = document.createElement('canvas')
  bc.width = bc.height = SIZE
  const bg = bc.getContext('2d')!
  const bimg = bg.createImageData(SIZE, SIZE)
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      const u = px / SIZE
      const v = py / SIZE
      const ci = Math.floor(u * N)
      const cj = Math.floor(v * N)
      let d1 = 9
      let d2 = 9
      let id = 0
      for (let dj = -2; dj <= 2; dj++) {
        for (let di = -2; di <= 2; di++) {
          const ii = (ci + di + N * 4) % N
          const jj = (cj + dj + N * 4) % N
          const p = pts[jj * N + ii]
          // wrap the point to the nearest copy
          let dx = p.x - u
          let dy = p.y - v
          dx -= Math.round(dx)
          dy -= Math.round(dy)
          const d = Math.hypot(dx, dy) * N
          if (d < d1) {
            d2 = d1
            d1 = d
            id = jj * N + ii
          } else if (d < d2) d2 = d
        }
      }
      const edge = d2 - d1
      const dome = Math.max(0, Math.min(1, edge / 0.5))
      const mortar = edge < 0.09
      const base = STONES[id % STONES.length]
      const wear = 0.82 + tfbm(u, v, 24, 5) * 0.3
      const grain = (hash2(px * 3 + 1, py * 5 + 2) - 0.5) * 14
      const shade = (0.6 + 0.34 * dome) * wear
      const o = (py * SIZE + px) * 4
      if (mortar) {
        const m = 40 + tfbm(u, v, 32, 8) * 26
        img.data[o] = m + 6
        img.data[o + 1] = m + 3
        img.data[o + 2] = m
      } else {
        img.data[o] = base[0] * shade + grain
        img.data[o + 1] = base[1] * shade + grain
        img.data[o + 2] = base[2] * shade + grain
      }
      img.data[o + 3] = 255
      const h = mortar ? 0 : 90 + dome * 150 + (hash2(px, py) - 0.5) * 10
      bimg.data[o] = bimg.data[o + 1] = bimg.data[o + 2] = h
      bimg.data[o + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  bg.putImageData(bimg, 0, 0)
  return { map: toTexture(cv, true), bump: toTexture(bc, false) }
}

// Tarmac: dark grey asphalt with a fine aggregate, darker patched and tar-sealed areas and the odd
// lighter worn patch. Smooth next to the cobbles and the packed earth, so a road reads as a road.
export function asphaltTextures(): { map: THREE.Texture; bump: THREE.Texture } {
  const cv = document.createElement('canvas')
  cv.width = cv.height = SIZE
  const g = cv.getContext('2d')!
  const img = g.createImageData(SIZE, SIZE)
  const bc = document.createElement('canvas')
  bc.width = bc.height = SIZE
  const bg = bc.getContext('2d')!
  const bimg = bg.createImageData(SIZE, SIZE)
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      const u = px / SIZE
      const v = py / SIZE
      const n = tfbm(u, v, 6, 61)
      const patch = tfbm(u, v, 3, 77)
      const aggregate = hash2(px * 3 + 7, py * 7 + 3)
      // chips of stone showing through the surface
      const chip = aggregate > 0.93 ? 26 + (aggregate - 0.93) * 300 : 0
      const k = 0.78 + n * 0.3 - (patch > 0.62 ? 0.12 : 0)
      const grain = (hash2(px * 5 + 1, py * 3 + 9) - 0.5) * 14
      const o = (py * SIZE + px) * 4
      img.data[o] = 58 * k + grain + chip
      img.data[o + 1] = 60 * k + grain + chip
      img.data[o + 2] = 64 * k + grain + chip
      img.data[o + 3] = 255
      const h = 120 + (hash2(px, py) - 0.5) * 60 + chip * 2
      bimg.data[o] = bimg.data[o + 1] = bimg.data[o + 2] = Math.min(255, h)
      bimg.data[o + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  bg.putImageData(bimg, 0, 0)
  return { map: toTexture(cv, true), bump: toTexture(bc, false) }
}

// Packed earth: fine grain, scattered pebbles and a couple of faint wheel ruts.
export function dirtTextures(): { map: THREE.Texture; bump: THREE.Texture } {
  const cv = document.createElement('canvas')
  cv.width = cv.height = SIZE
  const g = cv.getContext('2d')!
  const img = g.createImageData(SIZE, SIZE)
  const bc = document.createElement('canvas')
  bc.width = bc.height = SIZE
  const bg = bc.getContext('2d')!
  const bimg = bg.createImageData(SIZE, SIZE)
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      const u = px / SIZE
      const v = py / SIZE
      const n = tfbm(u, v, 8, 21)
      const f = tfbm(u, v, 40, 4)
      const grain = (hash2(px * 5 + 3, py * 3 + 1) - 0.5) * 16
      const k = 0.78 + n * 0.4 + (f - 0.5) * 0.2
      const o = (py * SIZE + px) * 4
      img.data[o] = 118 * k + grain
      img.data[o + 1] = 96 * k + grain
      img.data[o + 2] = 68 * k + grain
      img.data[o + 3] = 255
      const h = 110 + n * 90 + (f - 0.5) * 40
      bimg.data[o] = bimg.data[o + 1] = bimg.data[o + 2] = h
      bimg.data[o + 3] = 255
    }
  }
  // pebbles
  for (let i = 0; i < 260; i++) {
    const x = hash2(i, 1) * SIZE
    const y = hash2(i, 2) * SIZE
    const r = 1.5 + hash2(i, 3) * 3.5
    const light = hash2(i, 4) < 0.7 ? 1.25 : 0.62
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue
        const px = (Math.floor(x + dx) + SIZE) % SIZE
        const py = (Math.floor(y + dy) + SIZE) % SIZE
        const o = (py * SIZE + px) * 4
        const shade = light * (1 - (dx * dx + dy * dy) / (r * r) * 0.35)
        img.data[o] = Math.min(255, img.data[o] * shade)
        img.data[o + 1] = Math.min(255, img.data[o + 1] * shade)
        img.data[o + 2] = Math.min(255, img.data[o + 2] * shade)
        bimg.data[o] = bimg.data[o + 1] = bimg.data[o + 2] = Math.min(255, 150 + (1 - (dx * dx + dy * dy) / (r * r)) * 100)
      }
    }
  }
  g.putImageData(img, 0, 0)
  bg.putImageData(bimg, 0, 0)
  return { map: toTexture(cv, true), bump: toTexture(bc, false) }
}

// A soft-edged square of trodden earth: laid under the roads so the grass wears away into
// them instead of stopping at a hard line.
export function vergeTexture(): THREE.Texture {
  const S = 128
  const cv = document.createElement('canvas')
  cv.width = cv.height = S
  const g = cv.getContext('2d')!
  const img = g.createImageData(S, S)
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S - 0.5
      const v = y / S - 0.5
      const edge = Math.max(Math.abs(u), Math.abs(v)) * 2 // 0 centre .. 1 edge
      const noise = tnoise(x / 9, y / 9, 14, 40) * 0.35 + (hash2(x, y) - 0.5) * 0.12
      const a = 1 - Math.max(0, Math.min(1, (edge + noise * 0.4 - 0.45) / 0.5))
      const k = 0.8 + noise * 0.5
      const o = (y * S + x) * 4
      img.data[o] = 96 * k
      img.data[o + 1] = 80 * k
      img.data[o + 2] = 52 * k
      img.data[o + 3] = Math.round(Math.max(0, Math.min(1, a)) * 235)
    }
  }
  g.putImageData(img, 0, 0)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

// Weathered bridge planking: boards running along the texture's u axis, each its own shade, with dark
// gaps between them, grain along their length, staggered butt joints and the odd nail.
export function woodTextures(): { map: THREE.Texture; bump: THREE.Texture } {
  const BOARDS = 12 // per repeat
  const cv = document.createElement('canvas')
  cv.width = cv.height = SIZE
  const g = cv.getContext('2d')!
  const img = g.createImageData(SIZE, SIZE)
  const bc = document.createElement('canvas')
  bc.width = bc.height = SIZE
  const bg = bc.getContext('2d')!
  const bimg = bg.createImageData(SIZE, SIZE)
  for (let py = 0; py < SIZE; py++) {
    const board = Math.floor((py / SIZE) * BOARDS)
    const within = (py / SIZE) * BOARDS - board
    const joint = hash2(board, 31)
    for (let px = 0; px < SIZE; px++) {
      const u = px / SIZE
      const along = Math.abs(((u - joint + 1.5) % 1) - 0.5) * SIZE // pixels from this board's butt joint
      const gap = within < 0.07 || within > 0.95 || along < 2.5
      const nail = Math.hypot(along - 12, (within - 0.5) * (SIZE / BOARDS)) < 3
      const grain = tnoise(u * 10, (py / SIZE) * 120, 10, board + 5) * 0.5 + tnoise(u * 40, (py / SIZE) * 240, 40, board + 17) * 0.25
      const k = (0.72 + hash2(board, 7) * 0.38) * (0.75 + grain * 0.65) * (gap ? 0.35 : nail ? 0.45 : 1)
      const o = (py * SIZE + px) * 4
      img.data[o] = Math.min(255, 132 * k)
      img.data[o + 1] = Math.min(255, 98 * k)
      img.data[o + 2] = Math.min(255, 66 * k)
      img.data[o + 3] = 255
      bimg.data[o] = bimg.data[o + 1] = bimg.data[o + 2] = gap ? 40 : nail ? 230 : 170 + grain * 70
      bimg.data[o + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  bg.putImageData(bimg, 0, 0)
  return { map: toTexture(cv, true), bump: toTexture(bc, false) }
}
