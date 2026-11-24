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
    flush: 'friday:boards:flush', flushed: 'friday:boards:flushed', seed: 'friday:boards:seed',
  },
  providers: {
    list: 'friday:providers:list', check: 'friday:providers:check', login: 'friday:providers:login', input: 'friday:providers:input',
    resize: 'friday:providers:resize', cancel: 'friday:providers:cancel', data: 'friday:providers:data', exit: 'friday:providers:exit',
    changed: 'friday:providers:changed', logout: 'friday:providers:logout',
  },
  coordinator: {
    open: 'friday:coordinator:open', send: 'friday:coordinator:send', interrupt: 'friday:coordinator:interrupt', answer: 'friday:coordinator:answer',
    configure: 'friday:coordinator:configure', models: 'friday:coordinator:models', settings: 'friday:coordinator:settings',
    setSettings: 'friday:coordinator:setSettings', event: 'friday:coordinator:event', scene: 'friday:coordinator:scene',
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
const P = CHANNELS.providers
const C = CHANNELS.coordinator

contextBridge.exposeInMainWorld('fridayDesktop', {
  version: 5,
  features: Object.freeze(['boards', 'providers', 'coordinator']),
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
    onFlush: (fn) => listen(B.flush, fn),
    flushed: () => ipcRenderer.send(B.flushed),
  },
  providers: {
    list: () => ipcRenderer.invoke(P.list),
    check: (id) => ipcRenderer.invoke(P.check, id),
    login: (args) => ipcRenderer.invoke(P.login, args),
    logout: (id) => ipcRenderer.invoke(P.logout, id),
    input: (args) => ipcRenderer.send(P.input, args),
    resize: (args) => ipcRenderer.send(P.resize, args),
    cancel: (id) => ipcRenderer.invoke(P.cancel, id),
    onData: (fn) => listen(P.data, fn),
    onExit: (fn) => listen(P.exit, fn),
    onChanged: (fn) => listen(P.changed, fn),
  },
  coordinator: {
    open: (boardId) => ipcRenderer.invoke(C.open, boardId),
    send: (args) => ipcRenderer.invoke(C.send, args),
    interrupt: (boardId) => ipcRenderer.invoke(C.interrupt, boardId),
    answer: (args) => ipcRenderer.invoke(C.answer, args),
    configure: (args) => ipcRenderer.invoke(C.configure, args),
    models: (provider) => ipcRenderer.invoke(C.models, provider),
    settings: () => ipcRenderer.invoke(C.settings),
    setSettings: (s) => ipcRenderer.invoke(C.setSettings, s),
    onEvent: (fn) => listen(C.event, fn),
    onScene: (fn) => listen(C.scene, fn),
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
