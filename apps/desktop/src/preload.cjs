// Sandboxed preload: it may only require('electron'). Keep CHANNELS equal to src/bridge/channels.mjs.
const { contextBridge, ipcRenderer } = require('electron')

const CHANNELS = Object.freeze({
  app: { info: 'friday:app:info' },
  file: { open: 'friday:file:open', save: 'friday:file:save', pending: 'friday:file:pending', opened: 'friday:file:opened' },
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

contextBridge.exposeInMainWorld('fridayDesktop', {
  version: 1,
  app: { info: () => ipcRenderer.invoke(CHANNELS.app.info) },
  file: {
    open: () => ipcRenderer.invoke(CHANNELS.file.open),
    save: (args) => ipcRenderer.invoke(CHANNELS.file.save, args),
    pending: () => ipcRenderer.invoke(CHANNELS.file.pending),
    onOpened: (fn) => listen(CHANNELS.file.opened, fn),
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
