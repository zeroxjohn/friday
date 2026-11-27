// Cell lines that install packages (spec §2 "Installs", risk 3). A uv venv has no pip, so `%pip install six` would
// fail inside IPython. Main takes these lines out before the cell runs and sends them through EnvManager.install
// instead. Each line becomes a blank line, so the line numbers in a traceback still match the cell.

const INSTALL = /^\s*(?:%pip|!\s*pip3?|!\s*python3?\s+-m\s+pip|!\s*uv\s+pip|%uv\s+pip)\s+install\s+(.*)$/
/** pip options that take a value: the value is not a package. */
const WITH_VALUE = new Set(['-r', '--requirement', '-c', '--constraint', '-i', '--index-url', '--extra-index-url', '-f', '--find-links', '-e', '--editable', '--target', '-t', '--python'])

/** The cell with its install lines blanked, and the packages each of those lines asked for, in order. */
export function splitInstalls(source: string): { code: string; installs: string[][] } {
  const installs: string[][] = []
  const code = source.split('\n').map((line) => {
    const m = INSTALL.exec(line)
    if (!m) return line
    const words = m[1].replace(/\s#.*$/, '').trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/^['"]|['"]$/g, ''))
    const pkgs: string[] = []
    for (let i = 0; i < words.length; i++) {
      const w = words[i]
      if (WITH_VALUE.has(w)) { i++; continue }
      if (w.startsWith('-')) continue
      pkgs.push(w)
    }
    if (pkgs.length) installs.push(pkgs)
    return ''
  }).join('\n')
  return { code, installs }
}
