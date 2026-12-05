import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

// ?diag=1 : what this browser's WebGL can do, and which step of starting the 3D view fails.
// For working out why one browser draws the 3D town and another does not.

export function runDiag(): void {
  document.body.style.cssText = 'margin:0;background:#17120d;color:#e9dcbd;font:14px/1.4 monospace;padding:12px'
  const out = document.createElement('pre')
  out.style.cssText = 'white-space:pre-wrap;word-break:break-word'
  document.body.appendChild(out)
  const log = (s: string): void => {
    out.textContent += s + '\n'
  }
  log(`UA: ${navigator.userAgent}`)
  log(`screen ${screen.width}x${screen.height}  viewport ${innerWidth}x${innerHeight}  dpr ${devicePixelRatio}`)
  log(`secure context: ${isSecureContext}`)
  const c = document.createElement('canvas')
  const gl = c.getContext('webgl2') as WebGL2RenderingContext | null
  if (!gl) {
    log('WebGL2: NOT AVAILABLE')
    const g1 = c.getContext('webgl')
    log(`WebGL1: ${g1 ? 'available' : 'not available'}`)
    return
  }
  log('WebGL2: available')
  const dbg = gl.getExtension('WEBGL_debug_renderer_info')
  log(`GPU: ${dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '(hidden)'}`)
  log(`vendor: ${dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : '(hidden)'}`)
  for (const [name, p] of [
    ['MAX_TEXTURE_IMAGE_UNITS', gl.MAX_TEXTURE_IMAGE_UNITS],
    ['MAX_VERTEX_TEXTURE_IMAGE_UNITS', gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS],
    ['MAX_FRAGMENT_UNIFORM_VECTORS', gl.MAX_FRAGMENT_UNIFORM_VECTORS],
    ['MAX_VERTEX_UNIFORM_VECTORS', gl.MAX_VERTEX_UNIFORM_VECTORS],
    ['MAX_VARYING_VECTORS', gl.MAX_VARYING_VECTORS],
    ['MAX_TEXTURE_SIZE', gl.MAX_TEXTURE_SIZE],
  ] as const) log(`${name}: ${gl.getParameter(p)}`)
  for (const e of ['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear', 'OES_texture_half_float_linear', 'EXT_texture_filter_anisotropic']) {
    log(`${e}: ${gl.getExtension(e) ? 'yes' : 'NO'}`)
  }

  const step = (name: string, fn: () => void): boolean => {
    try {
      fn()
      log(`OK   ${name}`)
      return true
    } catch (err) {
      log(`FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }
  let renderer: THREE.WebGLRenderer | null = null
  const canvas2 = document.createElement('canvas')
  document.body.appendChild(canvas2)
  canvas2.width = 64
  canvas2.height = 64
  const scene = new THREE.Scene()
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 100)
  cam.position.set(0, 4, 8)
  cam.lookAt(0, 0, 0)
  const shader: string[] = []
  step('create WebGLRenderer', () => {
    renderer = new THREE.WebGLRenderer({ canvas: canvas2, antialias: false })
    renderer.shadowMap.enabled = true
    renderer.debug.onShaderError = (g, program, vs, fs) => {
      shader.push(g.getShaderInfoLog(fs) || g.getShaderInfoLog(vs) || g.getProgramInfoLog(program) || 'unknown')
    }
  })
  if (!renderer) return
  const r = renderer as THREE.WebGLRenderer
  step('environment map (PMREM + RoomEnvironment)', () => {
    const pm = new THREE.PMREMGenerator(r)
    scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture
    pm.dispose()
  })
  for (const lights of [1, 6, 11]) {
    step(`lit scene with ${lights} point lights + sun shadow`, () => {
      const s = new THREE.Scene()
      s.environment = scene.environment
      const sun = new THREE.DirectionalLight(0xffffff, 1)
      sun.castShadow = true
      s.add(sun, new THREE.HemisphereLight(0xffffff, 0x444444, 0.5))
      for (let i = 0; i < lights; i++) s.add(new THREE.PointLight(0xffaa55, 1, 7, 2))
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ map: new THREE.CanvasTexture(document.createElement('canvas')), bumpMap: new THREE.CanvasTexture(document.createElement('canvas')), normalMap: new THREE.CanvasTexture(document.createElement('canvas')), vertexColors: false })
      )
      m.castShadow = true
      m.receiveShadow = true
      s.add(m)
      r.compile(s, cam)
      r.render(s, cam)
      const err = r.getContext().getError()
      if (err) throw new Error(`gl error ${err}`)
      if (shader.length) throw new Error(shader.join(' | ').slice(0, 300))
    })
  }
  log(shader.length ? `Shader log: ${shader[0].slice(0, 300)}` : 'No shader errors.')
  log('Done. Send a screenshot of this page.')
}
