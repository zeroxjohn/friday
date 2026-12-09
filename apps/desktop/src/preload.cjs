// Sandboxed preload: it may only require('electron'). Keep CHANNELS equal to src/bridge/channels.mjs,
// and version/features equal to src/bridge/version.mjs.
const { contextBridge, ipcRenderer } = require('electron')

const CHANNELS = Object.freeze({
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

const listen = (channel, fn) => {
  const h = (_e, payload) => fn(payload)
  ipcRenderer.on(channel, h)
  return () => ipcRenderer.off(channel, h)
}
const B = CHANNELS.boards
const P = CHANNELS.providers
const J = CHANNELS.projects
const C = CHANNELS.coordinator

contextBridge.exposeInMainWorld('fridayDesktop', {
  version: 31,
  // v6 adds 'providers' back for the Providers panel (the CLIs' version, plan, account, sign-in and sign-out).
  // v7 adds 'projects': project boards, their folders and their worktrees. 'coordinator' stays out: there is no chat UI.
  // v8 adds 'coordinator': AI step 1, the ask/edit popover and the agent panel (one chat per board).
  // v9 adds answer cards to 'coordinator': send's cardId, dismissCard, pinCard, the snapshot's cards and the 'card' event.
  // v10 adds 'files': image files for boards (put, convert) and the friday-file:// scheme.
  // v11 adds showCard to 'coordinator', and the snapshot's cards keep hidden (dismissed) cards.
  // v12 adds moveCard to 'coordinator' and the cards' at: a card the person dragged or pinned stays there. The page no
  // longer draws a note for pinCard.
  // v13 adds resizeCard to 'coordinator' and the cards' size: a card the person resized keeps that size.
  // v14 removes pin from 'coordinator': pinCard, the cards' noteId and moveCard's null (unpin). × hides a card; showCard
  // brings it back at its last spot and size.
  // v15 adds roles and setRoles to 'coordinator': the model, effort and fast mode of each model role (shared/roles.ts).
  // v16 adds putDoc, open and preview to 'files': Word, PowerPoint, Excel and PDF files on the board (docs/files.md).
  // v17 adds 'notebook': notebook cards, one Python kernel per board, uv environments.
  // v18 adds 'web': web elements (docs/embeds.md); onEscape says which guest page had Esc pressed in it;
  // onZoom which one had ⌘+, ⌘-, ⌘0 or a pinch in it (step 1, -1, or 0 for actual size).
  // v19 adds to 'notebook': cancelInstall, and the notebook's terminal (termOpen, termInput, termResize, termClose, onTerm).
  // v20 adds deleteCard to 'coordinator' and the 'card.deleted' event: delete a thread for good from the agent card.
  // v21 adds update and onUpdate to 'app': the "friday X is available" notice (src/main/update.ts).
  // v22 adds 'auth': the optional friday account (sign in in the browser, sign out, devices). Signed out is the default.
  // v23 adds 'sync': board sync's status in Settings, and the Restore toast after another device's version of a shape won.
  // v24 adds onFile to 'sync': a file another device sent is here now, so the page draws its image or page.
  // v25 adds staged to 'files': the bytes of a file an agent adds with board_add_files, which main read for the page.
  // v26 adds quickLook and converter to 'files': Office documents become PDFs with LibreOffice, else Quick Look (docs/files.md).
  // v27 adds 'share': snapshot links to a board (list, create, update, revoke) and onFailed for Import a copy (docs/share.md).
  // v28 adds sharing v2 to 'share' (docs/share-v2.md): people, invite, remove, leave, setJoinByLink, resetBoardLink, link, makeLink, stopLink, onOpened; BoardSummary.shared; and presence, onPresence, onRemoved to 'sync'; onShow to 'boards'; by on ChatMessage and ChatRun.
  // v29 adds Antigravity provider support: ProviderId includes 'antigravity', ProviderStatus.customExecutable, and setPath and models on 'providers'.
  // v30 adds changelog to 'app': CHANGELOG.md's text for Settings → What's new.
  // v31 adds Antigravity plan usage: ProviderUsage.groups on 'providers'.
  features: Object.freeze(['boards', 'providers', 'projects', 'coordinator', 'files', 'notebook', 'web', 'auth', 'sync', 'share']),
  app: {
    info: () => ipcRenderer.invoke(CHANNELS.app.info),
    update: () => ipcRenderer.invoke(CHANNELS.app.update),
    onUpdate: (fn) => listen(CHANNELS.app.updateChanged, fn),
    changelog: () => ipcRenderer.invoke(CHANNELS.app.changelog),
  },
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
    onShow: (fn) => listen(B.show, fn),
    flushed: () => ipcRenderer.send(B.flushed),
  },
  providers: {
    list: () => ipcRenderer.invoke(P.list),
    check: (id) => ipcRenderer.invoke(P.check, id),
    login: (args) => ipcRenderer.invoke(P.login, args),
    logout: (id) => ipcRenderer.invoke(P.logout, id),
    setPath: (args) => ipcRenderer.invoke(P.setPath, args),
    models: (id) => ipcRenderer.invoke(P.models, id),
    input: (args) => ipcRenderer.send(P.input, args),
    resize: (args) => ipcRenderer.send(P.resize, args),
    cancel: (id) => ipcRenderer.invoke(P.cancel, id),
    onData: (fn) => listen(P.data, fn),
    onExit: (fn) => listen(P.exit, fn),
    onChanged: (fn) => listen(P.changed, fn),
  },
  projects: {
    list: () => ipcRenderer.invoke(J.list),
    pickFolder: () => ipcRenderer.invoke(J.pickFolder),
    createBoard: (args) => ipcRenderer.invoke(J.createBoard, args),
    check: (id) => ipcRenderer.invoke(J.check, id),
    relink: (args) => ipcRenderer.invoke(J.relink, args),
    detach: (id) => ipcRenderer.invoke(J.detach, id),
    worktrees: (args) => ipcRenderer.invoke(J.worktrees, args),
    merge: (id) => ipcRenderer.invoke(J.merge, id),
    openPr: (id) => ipcRenderer.invoke(J.openPr, id),
    discard: (id) => ipcRenderer.invoke(J.discard, id),
    dryRun: (id) => ipcRenderer.invoke(J.dryRun, id),
    undoMerge: (id) => ipcRenderer.invoke(J.undoMerge, id),
    storage: () => ipcRenderer.invoke(J.storage),
    cleanUp: () => ipcRenderer.invoke(J.cleanUp),
    onChanged: (fn) => listen(J.changed, fn),
  },
  coordinator: {
    open: (boardId) => ipcRenderer.invoke(C.open, boardId),
    send: (args) => ipcRenderer.invoke(C.send, args),
    interrupt: (boardId) => ipcRenderer.invoke(C.interrupt, boardId),
    dismissCard: (cardId) => ipcRenderer.invoke(C.dismissCard, cardId),
    showCard: (cardId) => ipcRenderer.invoke(C.showCard, cardId),
    deleteCard: (cardId) => ipcRenderer.invoke(C.deleteCard, cardId),
    moveCard: (args) => ipcRenderer.invoke(C.moveCard, args),
    resizeCard: (args) => ipcRenderer.invoke(C.resizeCard, args),
    roles: () => ipcRenderer.invoke(C.roles),
    setRoles: (roles) => ipcRenderer.invoke(C.setRoles, roles),
    onEvent: (fn) => listen(C.event, fn),
  },
  files: {
    put: (args) => ipcRenderer.invoke(CHANNELS.files.put, args),
    convert: (bytes) => ipcRenderer.invoke(CHANNELS.files.convert, bytes),
    pick: () => ipcRenderer.invoke(CHANNELS.files.pick),
    putDoc: (args) => ipcRenderer.invoke(CHANNELS.files.putDoc, args),
    open: (args) => ipcRenderer.invoke(CHANNELS.files.open, args),
    preview: (id) => ipcRenderer.invoke(CHANNELS.files.preview, id),
    staged: (token) => ipcRenderer.invoke(CHANNELS.files.staged, token),
    quickLook: (args) => ipcRenderer.invoke(CHANNELS.files.quickLook, args),
    converter: () => ipcRenderer.invoke(CHANNELS.files.converter),
  },
  notebook: {
    create: (args) => ipcRenderer.invoke(CHANNELS.notebook.create, args),
    open: (id, at) => ipcRenderer.invoke(CHANNELS.notebook.open, at ? { notebookId: id, ...at } : id),
    rename: (args) => ipcRenderer.invoke(CHANNELS.notebook.rename, args),
    save: (id) => ipcRenderer.invoke(CHANNELS.notebook.save, id),
    reload: (id) => ipcRenderer.invoke(CHANNELS.notebook.reload, id),
    reveal: (id) => ipcRenderer.invoke(CHANNELS.notebook.reveal, id),
    patch: (args) => ipcRenderer.invoke(CHANNELS.notebook.patch, args),
    run: (args) => ipcRenderer.invoke(CHANNELS.notebook.run, args),
    interrupt: (boardId) => ipcRenderer.invoke(CHANNELS.notebook.interrupt, boardId),
    restart: (boardId) => ipcRenderer.invoke(CHANNELS.notebook.restart, boardId),
    complete: (args) => ipcRenderer.invoke(CHANNELS.notebook.complete, args),
    inspect: (args) => ipcRenderer.invoke(CHANNELS.notebook.inspect, args),
    env: (boardId) => ipcRenderer.invoke(CHANNELS.notebook.env, boardId),
    install: (args) => ipcRenderer.invoke(CHANNELS.notebook.install, args),
    setOwnEnv: (args) => ipcRenderer.invoke(CHANNELS.notebook.setOwnEnv, args),
    onEvent: (fn) => listen(CHANNELS.notebook.event, fn),
    cancelInstall: (boardId) => ipcRenderer.invoke(CHANNELS.notebook.cancelInstall, boardId),
    termOpen: (args) => ipcRenderer.invoke(CHANNELS.notebook.termOpen, args),
    termInput: (args) => ipcRenderer.send(CHANNELS.notebook.termInput, args),
    termResize: (args) => ipcRenderer.send(CHANNELS.notebook.termResize, args),
    termClose: (notebookId) => ipcRenderer.invoke(CHANNELS.notebook.termClose, notebookId),
    onTerm: (fn) => listen(CHANNELS.notebook.term, fn),
  },
  doc: { setState: (s) => ipcRenderer.send(CHANNELS.doc.state, s) },
  theme: { set: (t) => ipcRenderer.send(CHANNELS.theme.set, t) },
  menu: { onCommand: (fn) => listen(CHANNELS.menu.command, fn) },
  window: { onFullscreen: (fn) => listen(CHANNELS.window.fullscreen, fn) },
  web: { onEscape: (fn) => listen(CHANNELS.web.escape, fn), onZoom: (fn) => listen(CHANNELS.web.zoom, fn), onAsk: (fn) => listen(CHANNELS.web.ask, fn), capture: (id) => ipcRenderer.invoke(CHANNELS.web.capture, id) },
  auth: {
    status: () => ipcRenderer.invoke(CHANNELS.auth.status),
    signIn: () => ipcRenderer.invoke(CHANNELS.auth.signIn),
    cancel: () => ipcRenderer.invoke(CHANNELS.auth.cancel),
    signOut: () => ipcRenderer.invoke(CHANNELS.auth.signOut),
    devices: () => ipcRenderer.invoke(CHANNELS.auth.devices),
    revoke: (sessionId) => ipcRenderer.invoke(CHANNELS.auth.revoke, sessionId),
    onChanged: (fn) => listen(CHANNELS.auth.changed, fn),
  },
  sync: {
    status: () => ipcRenderer.invoke(CHANNELS.sync.status),
    onChanged: (fn) => listen(CHANNELS.sync.changed, fn),
    onConflict: (fn) => listen(CHANNELS.sync.conflict, fn),
    restore: (boardId, seq) => ipcRenderer.invoke(CHANNELS.sync.restore, { boardId, seq }),
    onFile: (fn) => listen(CHANNELS.sync.file, fn),
    presence: (boardId) => ipcRenderer.invoke(CHANNELS.sync.presence, boardId),
    onPresence: (fn) => listen(CHANNELS.sync.presenceChanged, fn),
    onRemoved: (fn) => listen(CHANNELS.sync.removed, fn),
  },
  share: {
    list: (boardId) => ipcRenderer.invoke(CHANNELS.share.list, boardId),
    create: (a) => ipcRenderer.invoke(CHANNELS.share.create, a),
    update: (a) => ipcRenderer.invoke(CHANNELS.share.update, a),
    revoke: (id) => ipcRenderer.invoke(CHANNELS.share.revoke, id),
    onFailed: (fn) => listen(CHANNELS.share.failed, fn),
    people: (boardId) => ipcRenderer.invoke(CHANNELS.share.people, boardId),
    invite: (a) => ipcRenderer.invoke(CHANNELS.share.invite, a),
    remove: (a) => ipcRenderer.invoke(CHANNELS.share.remove, a),
    leave: (boardId) => ipcRenderer.invoke(CHANNELS.share.leave, boardId),
    setJoinByLink: (a) => ipcRenderer.invoke(CHANNELS.share.setJoinByLink, a),
    resetBoardLink: (boardId) => ipcRenderer.invoke(CHANNELS.share.resetBoardLink, boardId),
    link: (boardId) => ipcRenderer.invoke(CHANNELS.share.link, boardId),
    makeLink: (boardId) => ipcRenderer.invoke(CHANNELS.share.makeLink, boardId),
    stopLink: (boardId) => ipcRenderer.invoke(CHANNELS.share.stopLink, boardId),
    onOpened: (fn) => listen(CHANNELS.share.opened, fn),
  },
  perf: {
    mark: (name) => ipcRenderer.send(CHANNELS.perf.mark, name),
    report: (data) => ipcRenderer.invoke(CHANNELS.perf.report, data),
    quit: () => ipcRenderer.send(CHANNELS.perf.quit),
  },
})
