// Code an agent puts on the board: a text it marks as code (code: true or a language) or writes as a fenced block. Code
// is drawn in monospace and formatted with Prettier first, so it reads like it does in an editor. Text Prettier cannot
// parse, or in a language it does not format here, lands as the agent wrote it.

/** The code in an agent's text element, or null when the text is not code. lang is lower case, or null when not given. */
export function codeOf(partial: Record<string, unknown>): { code: string; lang: string | null } | null {
  const text = typeof partial.text === 'string' ? partial.text : null
  if (text === null) return null
  const fence = text.match(/^\s*```([\w+#.-]*)[^\n]*\n([\s\S]*?)\n?```\s*$/)
  const flag = partial.code
  const named = typeof flag === 'string' && flag.trim() ? flag.trim().toLowerCase() : null
  if (fence) return { code: fence[2], lang: named ?? (fence[1] ? fence[1].toLowerCase() : null) }
  if (flag === true || named || partial.fontFamily === 'code') return { code: text, lang: named }
  return null
}

const PARSERS: Record<string, string> = {
  js: 'babel', jsx: 'babel', mjs: 'babel', cjs: 'babel', javascript: 'babel',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', typescript: 'typescript',
  json: 'json', jsonc: 'json5', json5: 'json5',
  css: 'css', scss: 'scss', less: 'less',
}

/** Code as it goes on the board: Prettier-formatted for JS, TS, JSON and CSS, else as given; never a trailing newline. */
export async function formatCode(code: string, lang: string | null): Promise<string> {
  const raw = code.replace(/\s+$/, '')
  const parser = lang ? PARSERS[lang] : undefined
  if (!parser) return raw
  try {
    const [prettier, babel, estree, ts, postcss] = await Promise.all([
      import('prettier/standalone'), import('prettier/plugins/babel'), import('prettier/plugins/estree'),
      import('prettier/plugins/typescript'), import('prettier/plugins/postcss'),
    ])
    const out = await prettier.format(raw, { parser, plugins: [babel, estree, ts, postcss], printWidth: 60, singleQuote: true, semi: false })
    return out.replace(/\s+$/, '')
  } catch {
    return raw
  }
}
