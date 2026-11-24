// Bump BRIDGE_VERSION when a bridge member is added; never reshape or remove a member in place.
export const BRIDGE_VERSION = 5
// v5 removes 'providers' and 'coordinator': they only served the Providers panel and the chat, which left with the AI
// UI (2026-11-24). Main still detects the CLIs and runs the agents; the page only shows their board edits
// (boards.onExternalChange).
export const BRIDGE_FEATURES = Object.freeze(['boards'])
