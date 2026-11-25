// Syntax highlighting for code blocks in answer cards: shiki (pick-ui-library) on its JavaScript regex engine, so no
// WASM. The highlighter and each grammar load on first use, in their own chunks. Token colours are CSS variables
// (--fd-code-*) that answers.css maps to the design tokens, so light and dark follow the theme.
import type { HighlighterCore, ThemedToken } from 'shiki/core'

const GRAMMARS: Record<string, () => Promise<unknown>> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
}
const ALIASES: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', shell: 'shellscript', console: 'shellscript',
  py: 'python', yml: 'yaml', rs: 'rust', htm: 'html', jsonc: 'json', patch: 'diff',
}

/** The grammar for a code block's language word (```ts, ```bash), or null when friday has none for it. */
export const grammarOf = (lang: string): string | null => {
  const l = lang.trim().toLowerCase()
  const name = ALIASES[l] ?? l
  return name in GRAMMARS ? name : null
}

let core: Promise<HighlighterCore> | null = null
const loaded = new Map<string, Promise<void>>()

/** The code's tokens, line by line, each with its colour as a CSS variable. Null when the language has no grammar. */
export async function highlight(code: string, lang: string): Promise<ThemedToken[][] | null> {
  const name = grammarOf(lang)
  if (!name) return null
  core ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(([s, e]) =>
    s.createHighlighterCore({ themes: [s.createCssVariablesTheme({ name: 'fd', variablePrefix: '--fd-code-' })], langs: [], engine: e.createJavaScriptRegexEngine() }))
  const h = await core
  if (!loaded.has(name)) loaded.set(name, GRAMMARS[name]().then((g) => h.loadLanguage((g as { default: never }).default)))
  await loaded.get(name)
  return h.codeToTokens(code, { lang: name, theme: 'fd' }).tokens
}
