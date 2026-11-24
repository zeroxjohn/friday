// Sandboxed preload: it may only require('electron'). Keep CHANNELS equal to src/bridge/channels.mjs,
// and version/features equal to src/bridge/version.mjs.
const { contextBridge, ipcRenderer } = require('electron')

const CHANNELS = Object.freeze({
  app: { info: 'friday:app:info' },
  file: { open: 'friday:file:open', save: 'friday:file:save', pending: 'friday:file:pending', opened: 'friday:file:opened' },
  boards: {
    list: 'friday:boards:list', create: 'friday:boards:create', open: 'friday:boards:open', rename: 'friday:boards:rename',
    duplicate: 'friday:boards:duplicate', trash: 'friday:boards:trash', restore: 'friday:boards:restore', purge: 'friday:boards:purge',
    patch: 'friday:boards:patch', setView: 'friday:boards:setView', importAutosave: 'friday:boards:importAutosave',
    flush: 'friday:boards:flush', flushed: 'friday:boards:flushed', seed: 'friday:boards:seed', reseed: 'friday:boards:reseed',
    external: 'friday:boards:external',
  },
  doc: { state: 'friday:doc:state' },
  theme: { set: 'friday:theme:set' },
  menu: { command: 'friday:menu:command' },
  window: { fullscreen: 'friday:window:fullscreen' },
  perf: { mark: 'friday:perf:mark', report: 'friday:perf:report', quit: 'friday:perf:quit' },
})

const listen = (channel, fn) => {
  const h = (_e, payload) => fn(payload)
  ipcRenderer.on(channel, h)
  return () => ipcRenderer.off(channel, h)
}
const B = CHANNELS.boards

contextBridge.exposeInMainWorld('fridayDesktop', {
  version: 5,
  // v5 removes 'providers' and 'coordinator': they only served the Providers panel and the chat, which left with the AI
  // UI (2026-11-24). Main still detects the CLIs and runs the agents; the page only shows their board edits
  // (boards.onExternalChange).
  features: Object.freeze(['boards']),
  app: { info: () => ipcRenderer.invoke(CHANNELS.app.info) },
  file: {
    open: () => ipcRenderer.invoke(CHANNELS.file.open),
    save: (args) => ipcRenderer.invoke(CHANNELS.file.save, args),
    pending: () => ipcRenderer.invoke(CHANNELS.file.pending),
    onOpened: (fn) => listen(CHANNELS.file.opened, fn),
  },
  boards: {
    list: () => ipcRenderer.invoke(B.list),
    create: (args) => ipcRenderer.invoke(B.create, args),
    open: (id) => ipcRenderer.invoke(B.open, id),
    rename: (args) => ipcRenderer.invoke(B.rename, args),
    duplicate: (id) => ipcRenderer.invoke(B.duplicate, id),
    trash: (id) => ipcRenderer.invoke(B.trash, id),
    restore: (id) => ipcRenderer.invoke(B.restore, id),
    purge: (id) => ipcRenderer.invoke(B.purge, id),
    patch: (args) => ipcRenderer.invoke(B.patch, args),
    setView: (args) => ipcRenderer.send(B.setView, args),
    importAutosave: (args) => ipcRenderer.invoke(B.importAutosave, args),
    seed: (name) => ipcRenderer.invoke(B.seed, name),
    reseed: (args) => ipcRenderer.invoke(B.reseed, args),
    onFlush: (fn) => listen(B.flush, fn),
    onExternalChange: (fn) => listen(B.external, fn),
    flushed: () => ipcRenderer.send(B.flushed),
  },
  doc: { setState: (s) => ipcRenderer.send(CHANNELS.doc.state, s) },
  theme: { set: (t) => ipcRenderer.send(CHANNELS.theme.set, t) },
  menu: { onCommand: (fn) => listen(CHANNELS.menu.command, fn) },
  window: { onFullscreen: (fn) => listen(CHANNELS.window.fullscreen, fn) },
  perf: {
    mark: (name) => ipcRenderer.send(CHANNELS.perf.mark, name),
    report: (data) => ipcRenderer.invoke(CHANNELS.perf.report, data),
    quit: () => ipcRenderer.send(CHANNELS.perf.quit),
  },
})
