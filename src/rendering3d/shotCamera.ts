import * as THREE from 'three'

// Where to stand to take a story's photograph. The picture editor asks for an angle and a distance
// without knowing what else is there, so a camera put exactly where asked can end up in a neighbour's
// roof. This moves it as little as it needs to: out of every building, with a clear view of the subject.

const ROOM = 1.2 // no building may be nearer the lens than this
const SLIM_ROOM = 0.35 // trees and posts take far less of the picture
const DEG = Math.PI / 180

export function placeShotCamera(
  target: THREE.Vector3,
  want: { azimuth: number; pitch: number; distance: number },
  obstacles: THREE.Box3[],
  groundAt: (x: number, z: number) => number,
  slim: THREE.Box3[] = [],
  climbCost = 1, // how much worse going higher is than going round
): THREE.Vector3 {
  // whatever surrounds the subject (its own walls, the market it stands in) cannot also be in the way
  const between = [...obstacles, ...slim].filter((b) => !b.containsPoint(target))
  const keepOut = [...obstacles.map((b) => b.clone().expandByScalar(ROOM)), ...slim.map((b) => b.clone().expandByScalar(SLIM_ROOM))]

  const tries: { az: number; pitch: number; dist: number; cost: number }[] = []
  for (const farther of [1, 1.25, 1.6, 2.1]) {
    for (const higher of [0, 10, 22, 38]) {
      for (const round of [0, 30, -30, 60, -60, 100, -100, 180]) {
        tries.push({
          az: want.azimuth + round * DEG,
          pitch: Math.min(75 * DEG, want.pitch + higher * DEG),
          dist: want.distance * farther,
          cost: Math.abs(round) / 40 + (higher / 12) * climbCost + (farther - 1) * 3,
        })
      }
    }
  }
  tries.sort((a, b) => a.cost - b.cost)

  const at = (az: number, pitch: number, dist: number): THREE.Vector3 => {
    const p = new THREE.Vector3(Math.sin(az) * Math.cos(pitch), Math.sin(pitch), Math.cos(az) * Math.cos(pitch)).multiplyScalar(dist).add(target)
    p.y = Math.max(p.y, groundAt(p.x, p.z) + 0.35)
    return p
  }
  const ray = new THREE.Ray()
  const hit = new THREE.Vector3()
  const clear = (p: THREE.Vector3): boolean => {
    if (keepOut.some((b) => b.containsPoint(p))) return false
    const length = p.distanceTo(target)
    ray.origin.copy(p)
    ray.direction.copy(target).sub(p).normalize()
    if (between.some((b) => ray.intersectBox(b, hit) && hit.distanceTo(p) < length)) return false
    // and no hill in the way
    for (let k = 0.1; k < 0.9; k += 0.1) {
      const x = p.x + (target.x - p.x) * k
      const z = p.z + (target.z - p.z) * k
      if (p.y + (target.y - p.y) * k < groundAt(x, z)) return false
    }
    return true
  }

  for (const t of tries) {
    const p = at(t.az, t.pitch, t.dist)
    if (clear(p)) return p
  }
  // hemmed in on every side: look down on it from above the roofs
  return at(want.azimuth, 70 * DEG, want.distance * 2.1)
}
