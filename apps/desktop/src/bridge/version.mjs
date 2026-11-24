// Bump BRIDGE_VERSION when a bridge member is added; never reshape or remove a member in place.
export const BRIDGE_VERSION = 7
// v6 adds 'providers' back for the Providers panel (the CLIs' version, plan, account, sign-in and sign-out).
// v7 adds 'projects': project boards, their folders and their worktrees. 'coordinator' stays out: there is no chat UI.
export const BRIDGE_FEATURES = Object.freeze(['boards', 'providers', 'projects'])
