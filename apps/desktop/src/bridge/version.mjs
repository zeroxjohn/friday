// Bump BRIDGE_VERSION when a bridge member is added; never reshape or remove a member in place.
export const BRIDGE_VERSION = 31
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
// v17 adds 'notebook': notebook cards, one Python kernel per board, uv environments (captain drive handoffs/notebook-spec.md).
// v18 adds 'web': web elements (docs/embeds.md); onEscape says which guest page had Esc pressed in it.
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
export const BRIDGE_FEATURES = Object.freeze(['boards', 'providers', 'projects', 'coordinator', 'files', 'notebook', 'web', 'auth', 'sync', 'share'])
