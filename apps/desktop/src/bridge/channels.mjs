// Every IPC channel between friday's main process and its page.
// No imports: the sandboxed preload cannot import this file, so it repeats the object,
// and `node scripts/build.mjs --check` fails when the two copies drift.
export const CHANNELS = Object.freeze({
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
