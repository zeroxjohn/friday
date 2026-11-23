// Every IPC channel between friday's main process and its page.
// No imports: the sandboxed preload cannot import this file, so it repeats the object,
// and `node scripts/build.mjs --check` fails when the two copies drift.
export const CHANNELS = Object.freeze({
  app: { info: 'friday:app:info' },
  file: { open: 'friday:file:open', save: 'friday:file:save', pending: 'friday:file:pending', opened: 'friday:file:opened' },
  doc: { state: 'friday:doc:state' },
  theme: { set: 'friday:theme:set' },
  menu: { command: 'friday:menu:command' },
  window: { fullscreen: 'friday:window:fullscreen' },
  perf: { mark: 'friday:perf:mark', report: 'friday:perf:report', quit: 'friday:perf:quit' },
})
