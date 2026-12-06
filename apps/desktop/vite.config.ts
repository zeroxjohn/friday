import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  // the dev-only pages (break-ui data, the startup perf run) are left out of a build unless scripts/build.mjs --dev-tools asked for them
  define: { __DEV_TOOLS__: String(process.env.FRIDAY_DEV_TOOLS === '1') },
  build: {
    outDir: resolve(import.meta.dirname, 'dist/renderer'),
    emptyOutDir: true,
    target: 'esnext',
    modulePreload: false,
    reportCompressedSize: false,
  },
})
