import * as THREE from 'three'

// Cel shading. Rather than swap every material for MeshToonMaterial (and lose the
// wetness, snow and vertex-colour tricks built on MeshStandardMaterial) we patch the
// stock lighting chunk so direct light falls into hard bands, and specular becomes a
// single crisp highlight. Shadows still work: they zero directLight.color before this.

let applied = false

export function applyToonShading(): void {
  if (applied) return
  applied = true
  const chunks = THREE.ShaderChunk as unknown as Record<string, string>
  const key = 'lights_physical_pars_fragment'
  let src = chunks[key]

  const diffuseFrom = 'vec3 irradiance = dotNL * directLight.color;'
  const diffuseTo = `float toonBand = smoothstep( 0.02, 0.07, dotNL ) * 0.45 + smoothstep( 0.46, 0.52, dotNL ) * 0.55;
	vec3 irradiance = toonBand * directLight.color;`
  const specFrom = 'reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );'
  const specTo = `vec3 toonSpec = irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );
	reflectedLight.directSpecular += toonSpec * smoothstep( 0.05, 0.09, max( toonSpec.r, max( toonSpec.g, toonSpec.b ) ) );`

  if (!src.includes(diffuseFrom) || !src.includes(specFrom)) {
    console.warn('[toon] lighting chunk changed; cel shading not applied')
    return
  }
  src = src.replace(diffuseFrom, diffuseTo).replace(specFrom, specTo)
  chunks[key] = src
}
