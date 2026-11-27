// The main bundle's entry. The V8 compile cache has to be on before the ~10 MB app bundle is parsed, so the app is its
// own file (dist/main.app.mjs, built from src/main/index.ts) and this tiny file turns the cache on, then loads it.
// package.json "main" and the packaged files keep pointing at dist/main.bundle.mjs.
import module from 'node:module'

module.enableCompileCache?.()
const app = './main.app.mjs'
await import(app)
