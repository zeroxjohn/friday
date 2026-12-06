import { newId, newSeed } from '../canvas/scene'
import type { BoardSummary, ProjectSummary, ProviderId, ProviderStatus } from '../../bridge/types'
import type { Element } from '../canvas/types'

/**
 * break-ui fixtures for the toolbar and the properties panel. Dev only: the toggle that loads
 * them renders only with ?breakui in the URL (scripts set it; the packaged app never does).
 * Each value is something a real board produces: an Excalidraw import, a paste, a typo.
 */
const base = (over: Partial<Element>): Element => ({
  id: newId(), type: 'rectangle', x: 0, y: 0, width: 200, height: 120, angle: 0, seed: newSeed(), version: 1,
  strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'hachure', strokeWidth: 2, strokeStyle: 'solid',
  roughness: 1, opacity: 100, rounded: true, groupIds: [], locked: false, ...over,
} as Element)

const DEMO_NAME = 'Queue design'
const WORST_NAME = 'Aleksandra Wiśniewska-Kowalczyk — Q3 onboarding flow, retries and dead-letter queue (final, v12, do not edit)'

export function demoBoard(): Element[] {
  return [
    base({ x: -300, y: -100 }),
    base({ type: 'ellipse', x: -40, y: -100 }),
    base({ type: 'text', x: -300, y: 60, width: 160, height: 25, text: 'Queue consumer', fontSize: 20, fontFamily: 'hand', textAlign: 'left', lineHeight: 1.25 } as Partial<Element>),
  ]
}

export function worstBoard(): Element[] {
  return [
    // a stroke colour from an import that is not in the palette, in a format the colour input cannot show
    base({ x: -420, y: -260, strokeColor: 'rgb(18, 52, 86)', backgroundColor: '#abc', fillStyle: 'cross-hatch', strokeWidth: 0.5, roughness: 0, opacity: 0, strokeStyle: 'dotted' }),
    // Excalidraw font size 13 and code font: no S/M/L/XL segment matches
    base({ type: 'text', x: -420, y: -80, width: 640, height: 100, fontSize: 13, fontFamily: 'code', textAlign: 'right', lineHeight: 1.25,
      text: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com\nThử nghiệm hàng đợi · طابور الرسائل · 再試行キュー 🧵🚦\n' + 'x'.repeat(1) } as Partial<Element>),
    // an arrow with heads friday maps but does not draw the same, and a line
    base({ type: 'arrow', x: 260, y: -200, width: 200, height: 80, points: [[0, 0], [200, 80]], startArrowhead: 'dot', endArrowhead: 'triangle', strokeColor: '#e03131' } as Partial<Element>),
    base({ type: 'line', x: 260, y: -60, width: 200, height: 80, points: [[0, 80], [100, 0], [200, 80]], backgroundColor: '#ffec99' } as Partial<Element>),
    base({ type: 'freedraw', x: 260, y: 60, width: 200, height: 40, points: Array.from({ length: 30 }, (_, i) => [i * 7, 20 + Math.sin(i / 3) * 18]), pressures: [] } as Partial<Element>),
    base({ type: 'diamond', x: -120, y: 80, width: 6000, height: 4000, strokeColor: '#ff00ff', angle: 0.3 }),
    base({ type: 'ellipse', x: 0, y: 200, width: 0.4, height: 0.4, locked: false }),
  ]
}

// ---------- boards sidebar (break-ui) ----------
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
export const board = (i: number, over: Partial<BoardSummary>): BoardSummary => ({
  id: 'fx' + i.toString(36), title: 'Board ' + i, createdAt: Date.now() - 30 * DAY, updatedAt: Date.now() - i * HOUR, rev: 3,
  elementCount: 12, activity: 'Added a rectangle', thumbnail: null, deletedAt: null, projectId: null, shared: null, ...over,
})

type Lib = { boards: BoardSummary[]; trash: BoardSummary[]; projects: ProjectSummary[] }
const project = (i: number, over: Partial<ProjectSummary>): ProjectSummary => ({
  id: 'fxp' + i.toString(36), title: 'Project ' + i, rootPath: '/Users/jo/code/project-' + i, repoKey: null, git: true, branch: 'main',
  missing: false, openWorktrees: 0, createdAt: Date.now() - 30 * DAY, updatedAt: Date.now() - DAY, ...over,
})

export function demoBoards(): Lib {
  const now = Date.now()
  return {
    projects: [
      project(0, { title: 'friday', rootPath: '/Users/jo/Desktop/dxsktop/friday', repoKey: 'github.com/zeroxjohn/friday', openWorktrees: 2 }),
      project(1, { title: 'queue-service', rootPath: '/Users/jo/code/queue-service', missing: true, branch: null }),
    ],
    boards: [
      board(10, { title: 'friday: retry backoff', projectId: 'fxp0', updatedAt: now - 12 * MIN, activity: 'Added a diff card' }),
      board(11, { title: 'Sidebar groups', projectId: 'fxp0', updatedAt: now - 3 * HOUR, activity: 'Edited 2 notes' }),
      board(12, { title: 'Consumer retries', projectId: 'fxp1', updatedAt: now - 3 * DAY, activity: 'Wrote “why 5?”' }),
      board(0, { title: DEMO_NAME, updatedAt: now - 3 * MIN, activity: 'Wrote “Queue consumer: retries?”' }),
      board(1, { title: 'Onboarding flow', updatedAt: now - 6 * HOUR, activity: 'Added 3 arrows' }),
      board(2, { title: 'Pricing page', updatedAt: now - 2 * DAY, activity: 'Edited a rectangle' }),
      board(3, { title: 'Retro', updatedAt: now - 9 * DAY, elementCount: 0, activity: '' }),
    ],
    trash: [board(9, { title: 'Old sketch', deletedAt: now - DAY })],
  }
}

/** Every row is a different realistic worst case: what a real library collects over a year. */
export function worstBoards(): Lib {
  const now = Date.now()
  return {
    // a long title with a long branch, a missing folder with a deep path, non-Latin and RTL titles, one letter, 1,284 changes
    projects: [
      project(0, { title: 'northwind-industries-holdings-platform-monorepo', rootPath: '/Users/aleksandra.wisniewska-kowalczyk/Library/Mobile Documents/com~apple~CloudDocs/Work/Northwind Industries Holdings/northwind-industries-holdings-platform-monorepo', branch: 'friday/aleksandra-wisniewska-kowalczyk-q3-onboarding-retries-and-dead-letter-queue', openWorktrees: 1284 }),
      project(1, { title: 'Kế hoạch ra mắt — 再試行キュー', rootPath: '/Users/aleksandra.wisniewska-kowalczyk/Projects/Kế hoạch ra mắt — 再試行キュー/very/deep/nested/folder/that/moved/somewhere/else', missing: true, branch: null, openWorktrees: 1 }),
      project(2, { title: 'طابور الرسائل', branch: 'main' }),
      project(3, { title: 'Q', git: false, branch: null }),
    ],
    boards: [
      board(20, { title: WORST_NAME, projectId: 'fxp0', updatedAt: now - 2 * MIN, activity: 'Merged friday/aleksandra-wisniewska-kowalczyk-q3-onboarding-retries-and-dead-letter-queue into main' }),
      board(21, { title: '新しいボードのアイデア', projectId: 'fxp1', updatedAt: now - 2 * DAY }),
      board(22, { title: 'خطة الإطلاق', projectId: 'fxp2', updatedAt: now - 5 * DAY }),
      board(23, { title: 'Q', projectId: 'fxp3', updatedAt: now - 9 * DAY, elementCount: 0, activity: '' }),
      board(0, { title: WORST_NAME, updatedAt: now - 20 * 1000, activity: 'Wrote “Aleksandra Wiśniewska-Kowalczyk asked whether the dead-letter queue retries three or five times before paging”' }),
      board(1, { title: 'Q3-roadmap_final_FINAL_v12_ready-for-review_do-not-touch.excalidraw', updatedAt: now - 59 * MIN, activity: 'Imported Q3-roadmap_final_FINAL_v12_ready-for-review_do-not-touch.excalidraw' }),
      board(2, { title: 'Q', updatedAt: now - 23 * HOUR, elementCount: 1, activity: '' }),
      board(3, { title: '🚀 Launch plan 🧪 👩🏽‍💻', updatedAt: now - 6 * DAY, activity: 'Deleted 1,284 shapes' }),
      board(4, { title: 'خطة الإطلاق للربع الثالث', updatedAt: now - 4 * 7 * DAY, activity: 'Added 3 text boxes' }),
      board(5, { title: '新しいボードのアイデアとユーザーリサーチのまとめ', updatedAt: now - 400 * DAY, activity: 'Edited 2,000 shapes' }),
      board(6, { title: 'Ťŕïàĝé — Vietnamese: Kế hoạch ra mắt sản phẩm', updatedAt: now + 5 * MIN, elementCount: 0, activity: '' }),
      board(7, { title: 'Untitled', updatedAt: now - 5 * 365 * DAY, elementCount: 100_000, activity: '' }),
    ],
    trash: Array.from({ length: 128 }, (_, i) => board(100 + i, { title: 'Deleted board ' + (i + 1), deletedAt: now - i * HOUR })),
  }
}

export function hugeBoards(n: number): Lib {
  return { projects: [], boards: Array.from({ length: n }, (_, i) => board(i, { title: 'Board ' + (n - i), updatedAt: Date.now() - i * 37 * MIN })), trash: [] }
}

// ---------- Settings → Providers ----------
const INSTALL: Record<ProviderId, { command: string; url: string }> = {
  claude: { command: 'curl -fsSL https://claude.ai/install.sh | bash', url: 'https://code.claude.com/docs/en/setup' },
  codex: { command: 'npm install -g @openai/codex', url: 'https://github.com/openai/codex' },
  antigravity: { command: 'agy acp --login', url: 'https://antigravity.google' },
}
const prov = (id: ProviderId, over: Partial<ProviderStatus>): ProviderStatus => ({
  id, name: id === 'claude' ? 'Claude Code' : id === 'antigravity' ? 'Antigravity' : 'Codex', bindingId: id, installed: true, executable: null, version: null, configDir: null,
  auth: 'unknown', account: null, problem: null, install: INSTALL[id], checkedAt: Date.now(), checking: false, usage: null, usageChecking: false, ...over,
})

export function demoProviders(): ProviderStatus[] {
  return [
    prov('claude', {
      executable: '/Users/jo/.local/bin/claude', version: '2.1.331', auth: 'signed-in', account: { email: 'jo@acme.com', plan: 'Max 5x', method: 'Claude subscription', org: null },
      usage: { fiveHour: { usedPercent: 24, resetsAt: Date.now() + 62 * MIN }, sevenDay: { usedPercent: 28, resetsAt: Date.now() + 6 * 24 * 60 * MIN }, checkedAt: Date.now(), error: null },
    }),
  ]
}

/** Every row a different realistic failure: the longest email, a deep nvm path, a pre-release version, no account, an error. */
export function worstProviders(): ProviderStatus[] {
  return [
    prov('claude', {
      executable: '/Users/aleksandra.wisniewska-kowalczyk/.nvm/versions/node/v24.11.1/lib/node_modules/@anthropic-ai/claude-code/bin/claude',
      version: '2.1.331-nightly.20261123+build.4411', auth: 'signed-in',
      account: { email: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com', plan: 'Enterprise', method: 'Claude subscription', org: 'Northwind Industries Holdings — Platform Engineering (EMEA)' },
      usage: { fiveHour: { usedPercent: 100, resetsAt: Date.now() + 4 * HOUR + 59 * MIN }, sevenDay: { usedPercent: 99.6, resetsAt: Date.now() + 6 * DAY + 23 * HOUR }, checkedAt: Date.now(), error: null },
    }),
    prov('codex', {
      bindingId: 'codex-work', name: 'Codex — Northwind work account (CODEX_HOME=~/.codex-northwind)',
      executable: '/Users/aleksandra.wisniewska-kowalczyk/Library/pnpm/codex', version: '0.9.0', auth: 'unknown',
      problem: "Codex could not report its sign-in: error: unrecognized subcommand 'app-server'. Usage: codex [OPTIONS] [PROMPT] — For more information, try '--help'.",
    }),
    prov('codex', { bindingId: 'codex-key', executable: '/usr/local/bin/codex', version: '0.172.0', auth: 'signed-in', account: { email: null, plan: null, method: 'API key', org: null } }),
    prov('claude', { bindingId: 'claude-de', executable: '/opt/homebrew/bin/claude', version: '2.1.331', auth: 'signed-in', account: { email: 'zoë.müller@exämple.de', plan: 'Pro', method: 'Claude subscription', org: null }, usageChecking: true }),
    prov('codex', { bindingId: 'codex-missing', installed: false }),
    prov('claude', {
      bindingId: 'claude-northwind', name: 'Claude Code — Northwind Industries Holdings platform account (CLAUDE_CONFIG_DIR=~/.claude-northwind-platform-engineering)',
      executable: '/opt/homebrew/bin/claude', version: '2.1.331', auth: 'signed-in',
      account: { email: 'platform-engineering-shared-service-account+claude-code@northwind-industries-holdings.example.com', plan: 'Team', method: 'Claude subscription', org: null },
      usage: { fiveHour: null, sevenDay: null, checkedAt: Date.now(), error: 'Claude Code did not report its usage within 15 seconds.' },
    }),
    prov('claude', { bindingId: 'claude-checking', executable: '/Users/jo/.local/bin/claude', checking: true, checkedAt: null }),
  ]
}

export function freshProviders(): ProviderStatus[] {
  return [prov('claude', { installed: false, checkedAt: null }), prov('codex', { installed: false, checkedAt: null })]
}
