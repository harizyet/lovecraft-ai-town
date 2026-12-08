// The pictures that go with the village chronicle: rendered from the game's own scene, then "developed"
// into a period photograph (sepia, grain, vignette). Kept in memory for the session, alongside the
// chronicle entries they illustrate.

const images = new Map<string, string>()

export const CHRONICLE_ILLUSTRATION_EVENT = 'chronicle-illustration'

export const chronicleImages = {
  get(id: string): string | undefined {
    return images.get(id)
  },
  entries(): IterableIterator<[string, string]> {
    return images.entries()
  },
  put(id: string, dataUrl: string): void {
    images.set(id, dataUrl)
  },
  /** Tell the panels that a story's picture changed (started, finished or failed). */
  announce(id: string): void {
    window.dispatchEvent(new CustomEvent(CHRONICLE_ILLUSTRATION_EVENT, { detail: { id } }))
  },
}

/**
 * Turns a raw render into an old newspaper photograph: warm monochrome, a little extra contrast, film
 * grain and a darkened edge. Done by hand on the pixels so it looks the same in every browser.
 */
export function developPlate(rawDataUrl: string, quality = 0.82): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      try {
        const w = img.naturalWidth
        const h = img.naturalHeight
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('no 2d context')
        ctx.drawImage(img, 0, 0)
        const data = ctx.getImageData(0, 0, w, h)
        const px = data.data
        // expose for the scene: a night or storm shot is very dark, so lift it until the bright parts reach
        // a good print density (a photographer would push the film)
        const hist = new Uint32Array(256)
        for (let i = 0; i < px.length; i += 16) hist[Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2])]++
        let total = 0
        for (let i = 0; i < 256; i++) total += hist[i]
        let acc = 0
        let p97 = 255
        for (let i = 0; i < 256; i++) {
          acc += hist[i]
          if (acc >= total * 0.97) { p97 = Math.max(24, i); break }
        }
        const gain = Math.max(1, Math.min(3.2, 205 / p97))
        const cx = w / 2
        const cy = h / 2
        const maxD = Math.hypot(cx, cy)
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            const r = Math.min(255, px[i] * gain)
            const g = Math.min(255, px[i + 1] * gain)
            const b = Math.min(255, px[i + 2] * gain)
            // mostly sepia, a little of the original colour left in
            const sr = 0.393 * r + 0.769 * g + 0.189 * b
            const sg = 0.349 * r + 0.686 * g + 0.168 * b
            const sb = 0.272 * r + 0.534 * g + 0.131 * b
            let nr = r * 0.3 + sr * 0.7
            let ng = g * 0.3 + sg * 0.7
            let nb = b * 0.3 + sb * 0.7
            // contrast
            nr = (nr - 118) * 1.14 + 118
            ng = (ng - 118) * 1.14 + 118
            nb = (nb - 118) * 1.14 + 118
            // vignette and grain
            const d = Math.hypot(x - cx, y - cy) / maxD
            const v = 1 - Math.pow(d, 2.2) * 0.62
            const n = (Math.random() - 0.5) * 22
            px[i] = Math.max(0, Math.min(255, nr * v + n))
            px[i + 1] = Math.max(0, Math.min(255, ng * v + n))
            px[i + 2] = Math.max(0, Math.min(255, nb * v + n * 0.9))
          }
        }
        ctx.putImageData(data, 0, 0)
        resolve(canvas.toDataURL('image/jpeg', quality))
      } catch (err) {
        reject(err)
      }
    }
    img.onerror = () => reject(new Error('could not decode the render'))
    img.src = rawDataUrl
  })
}
