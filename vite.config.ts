import { defineConfig } from 'vite'
import { resolve } from 'path'

// The save service (server/): `/api` is proxied to it in dev and preview, so the page and the API share an origin.
const api = { '/api': { target: process.env.VILLAGE_API ?? 'http://127.0.0.1:8765', changeOrigin: true } }

export default defineConfig({
  root: '.',
  build: {
    outDir: 'dist',
  },
  server: { proxy: api },
  preview: { proxy: api },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
})
