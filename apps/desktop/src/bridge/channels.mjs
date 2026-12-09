// Every IPC channel between friday's main process and its page.
// No imports: the sandboxed preload cannot import this file, so it repeats the object,
// and `node scripts/build.mjs --check` fails when the two copies drift.
export const CHANNELS = Object.freeze({
  app: { info: 'friday:app:info', update: 'friday:app:update', updateChanged: 'friday:app:updateChanged', changelog: 'friday:app:changelog' },
  file: { open: 'friday:file:open', save: 'friday:file:save', pending: 'friday:file:pending', opened: 'friday:file:opened' },
  boards: {
    list: 'friday:boards:list', create: 'friday:boards:create', open: 'friday:boards:open', rename: 'friday:boards:rename',
    duplicate: 'friday:boards:duplicate', trash: 'friday:boards:trash', restore: 'friday:boards:restore', purge: 'friday:boards:purge',
    patch: 'friday:boards:patch', setView: 'friday:boards:setView', importAutosave: 'friday:boards:importAutosave',
    flush: 'friday:boards:flush', flushed: 'friday:boards:flushed', seed: 'friday:boards:seed', reseed: 'friday:boards:reseed',
    external: 'friday:boards:external', show: 'friday:boards:show',
  },
  providers: {
    list: 'friday:providers:list', check: 'friday:providers:check', login: 'friday:providers:login', input: 'friday:providers:input',
    resize: 'friday:providers:resize', cancel: 'friday:providers:cancel', data: 'friday:providers:data', exit: 'friday:providers:exit',
    changed: 'friday:providers:changed', logout: 'friday:providers:logout', setPath: 'friday:providers:setPath', models: 'friday:providers:models',
  },
  projects: {
    list: 'friday:projects:list', pickFolder: 'friday:projects:pickFolder', createBoard: 'friday:projects:createBoard',
    check: 'friday:projects:check', relink: 'friday:projects:relink', detach: 'friday:projects:detach',
    worktrees: 'friday:projects:worktrees', merge: 'friday:projects:merge', openPr: 'friday:projects:openPr',
    discard: 'friday:projects:discard', dryRun: 'friday:projects:dryRun', undoMerge: 'friday:projects:undoMerge',
    storage: 'friday:projects:storage', cleanUp: 'friday:projects:cleanUp', changed: 'friday:projects:changed',
  },
  coordinator: {
    open: 'friday:coordinator:open', send: 'friday:coordinator:send', interrupt: 'friday:coordinator:interrupt', event: 'friday:coordinator:event',
    dismissCard: 'friday:coordinator:dismissCard', showCard: 'friday:coordinator:showCard', deleteCard: 'friday:coordinator:deleteCard',
    moveCard: 'friday:coordinator:moveCard', resizeCard: 'friday:coordinator:resizeCard',
    roles: 'friday:coordinator:roles', setRoles: 'friday:coordinator:setRoles',
  },
  files: {
    put: 'friday:files:put', convert: 'friday:files:convert', pick: 'friday:files:pick', putDoc: 'friday:files:putDoc', open: 'friday:files:open', preview: 'friday:files:preview',
    staged: 'friday:files:staged', quickLook: 'friday:files:quickLook', converter: 'friday:files:converter',
  },
  notebook: {
    create: 'friday:notebook:create', open: 'friday:notebook:open', patch: 'friday:notebook:patch', run: 'friday:notebook:run',
    interrupt: 'friday:notebook:interrupt', restart: 'friday:notebook:restart', complete: 'friday:notebook:complete', inspect: 'friday:notebook:inspect',
    env: 'friday:notebook:env', install: 'friday:notebook:install', setOwnEnv: 'friday:notebook:setOwnEnv', event: 'friday:notebook:event',
    cancelInstall: 'friday:notebook:cancelInstall', termOpen: 'friday:notebook:termOpen', termInput: 'friday:notebook:termInput',
    termResize: 'friday:notebook:termResize', termClose: 'friday:notebook:termClose', term: 'friday:notebook:term',
    rename: 'friday:notebook:rename', save: 'friday:notebook:save', reload: 'friday:notebook:reload', reveal: 'friday:notebook:reveal',
  },
  doc: { state: 'friday:doc:state' },
  theme: { set: 'friday:theme:set' },
  menu: { command: 'friday:menu:command' },
  window: { fullscreen: 'friday:window:fullscreen' },
  web: { escape: 'friday:web:escape', zoom: 'friday:web:zoom', ask: 'friday:web:ask', capture: 'friday:web:capture' },
  perf: { mark: 'friday:perf:mark', report: 'friday:perf:report', quit: 'friday:perf:quit' },
  auth: {
    status: 'friday:auth:status', signIn: 'friday:auth:signIn', cancel: 'friday:auth:cancel', signOut: 'friday:auth:signOut',
    devices: 'friday:auth:devices', revoke: 'friday:auth:revoke', changed: 'friday:auth:changed',
  },
  sync: {
    status: 'friday:sync:status', changed: 'friday:sync:changed', conflict: 'friday:sync:conflict', restore: 'friday:sync:restore', file: 'friday:sync:file',
    presence: 'friday:sync:presence', presenceChanged: 'friday:sync:presenceChanged', removed: 'friday:sync:removed',
  },
  share: {
    list: 'friday:share:list', create: 'friday:share:create', update: 'friday:share:update', revoke: 'friday:share:revoke', failed: 'friday:share:failed',
    people: 'friday:share:people', invite: 'friday:share:invite', remove: 'friday:share:remove', leave: 'friday:share:leave', setJoinByLink: 'friday:share:setJoinByLink', resetBoardLink: 'friday:share:resetBoardLink',
    link: 'friday:share:link', makeLink: 'friday:share:makeLink', stopLink: 'friday:share:stopLink', opened: 'friday:share:opened',
  },
})
