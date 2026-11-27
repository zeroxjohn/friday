// The check on code an agent runs in a notebook (spec: captain drive handoffs/notebook-spec.md, Guardrails). The kernel is
// the person's own Python with their files, so an agent's cell passes here first: the shell escapes (!, %%bash, %sx and the
// like) and the Python calls that shell out or delete are read, and the destructive set full-access Claude Code stops is
// refused. Code the person runs is never checked. A refused cell stays in the notebook, unrun, for the person to run.

export type GuardResult = { ok: true } | { ok: false; reason: string }

const TEMP = /^(['"]?)(\/tmp\/|\/private\/tmp\/|\/var\/folders\/|\/private\/var\/folders\/|\$TMPDIR|\$\{TMPDIR\})/
const HOME_DOT = /(~|\$HOME|\$\{HOME\})\/\./

/** What a shell command line would do that the guard refuses, or null. */
function shellRisk(cmd: string): string | null {
  const c = cmd.replace(/\\\n/g, ' ')
  if (/(^|[\s;&|(\x60])sudo\b/.test(c)) return 'it runs sudo'
  for (const m of c.matchAll(/(?:^|[\s;&|(\x60])rm\s+([^;&|\n]*)/g)) {
    const words = m[1].trim().split(/\s+/).filter(Boolean)
    const recursive = words.some((w) => /^-[a-zA-Z]*[rR]/.test(w) || w === '--recursive')
    const targets = words.filter((w) => !w.startsWith('-'))
    if (recursive && targets.some((t) => !TEMP.test(t))) return 'it deletes a folder outside the temp folder (rm -r ' + targets.join(' ') + ')'
  }
  if (/\bgit\s+push\b[^;&|\n]*\s(--force\b|-f\b)/.test(c)) return 'it force-pushes with git'
  if (/\bgit\s+reset\b[^;&|\n]*--hard\b/.test(c)) return 'it runs git reset --hard'
  if (/\bgit\s+clean\b[^;&|\n]*\s(-[a-zA-Z]*f|--force\b)/.test(c)) return 'it runs git clean -f'
  if (/\bmkfs(\.\w+)?\b/.test(c)) return 'it formats a disk (mkfs)'
  if (/\bdd\b[^;&|\n]*\bof=/.test(c)) return 'it writes raw bytes with dd of='
  if (/\b(curl|wget)\b[^;&\n]*\|\s*(sudo\s+)?(ba|z|k|da)?sh\b/.test(c) || /\b(ba|z)?sh\b[^;&|\n]*(<\(|\$\()\s*(curl|wget)\b/.test(c)) return 'it pipes a download into a shell'
  if (/\bchmod\b(?=[^;&|\n]*\s-[a-zA-Z]*R)(?=[^;&|\n]*\s0?777\b)/.test(c)) return 'it runs chmod -R 777'
  if (/\bchown\b[^;&|\n]*\s-[a-zA-Z]*R/.test(c)) return 'it runs chown -R'
  if (/\bkill\s+-(9|KILL|SIGKILL)\s+-?1\b/.test(c)) return 'it kills every process (kill -9 1)'
  if (/(^|[\s;&|(\x60])(killall|pkill)\b/.test(c)) return 'it kills processes by name (killall or pkill)'
  if (/(>>?|\btee\b(\s+-a)?)\s*['"]?(~|\$HOME|\$\{HOME\})\/\./.test(c)) return 'it writes to a dotfile in the home folder'
  return null
}

/** The text inside the parentheses of the call that opens at open (the index after its "("), quotes respected. */
function callArgs(src: string, open: number): string {
  let depth = 1
  let quote: string | null = null
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
    } else if (ch === '"' || ch === '\'') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return src.slice(open, i)
  }
  return src.slice(open)
}

const literals = (s: string) => [...s.matchAll(/(['"])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2])

/** The first argument of a call, up to the first comma at the top level. */
function firstArg(args: string): string {
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < args.length; i++) {
    const ch = args[i]
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = null
    } else if (ch === '"' || ch === '\'') quote = ch
    else if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
    else if (ch === ',' && depth === 0) return args.slice(0, i).trim()
  }
  return args.trim()
}

/** A path a Python call deletes is allowed inside the working folder or a temp folder; one it cannot read, only if it names a temp folder. */
function deletesOutside(arg: string): boolean {
  const lit = /^[rbf]*(['"])((?:\\.|(?!\1).)*)\1$/.exec(arg)
  if (!lit) return !/tmp|temp/i.test(arg)
  const p = lit[2]
  if (TEMP.test(p)) return false
  return p === '' || p === '.' || /^[/~$]/.test(p) || p.split(/[\\/]/).includes('..')
}

/** The Python in a cell (shell escapes taken out): calls that shell out, delete, or write a home dotfile. */
function pythonRisk(src: string): string | null {
  for (const m of src.matchAll(/\b(os\.system|os\.popen|os\.exec\w*|os\.spawn\w*|subprocess\.\w+)\s*\(/g)) {
    const words = literals(callArgs(src, m.index + m[0].length))
    if (!words.length) return 'it runs a shell command (' + m[1] + ') that friday cannot read before it runs'
    const risk = shellRisk(words.join(' '))
    if (risk) return risk + ', through ' + m[1]
  }
  for (const m of src.matchAll(/\b(shutil\.rmtree|os\.remove|os\.unlink|os\.rmdir|os\.removedirs)\s*\(/g)) {
    const arg = firstArg(callArgs(src, m.index + m[0].length))
    if (deletesOutside(arg)) return 'it deletes ' + (arg || 'a path') + ' outside the working folder and the temp folder (' + m[1] + ')'
  }
  for (const line of src.split('\n')) {
    const home = /(['"])~\/\./.test(line) || /Path\.home\(\)\s*\/\s*['"]\./.test(line) || /\$HOME\/\./.test(line)
    const writes = /\bopen\(.*['"](w|a|x|r\+|w\+|a\+)b?['"]/.test(line) || /\.write_(text|bytes)\(/.test(line) || /\bshutil\.(copy\w*|move)\(/.test(line)
    if (home && writes) return 'it writes to a dotfile in the home folder'
  }
  return null
}

/** Code an agent wants to run: ok, or why friday refuses it. */
export function checkAgentCode(source: string): GuardResult {
  const refuse = (why: string): GuardResult => ({ ok: false, reason: 'friday did not run this cell: ' + why + '. The person can run it from the notebook.' })
  const lines = source.split('\n')
  const first = lines.findIndex((l) => l.trim())
  const head = first >= 0 ? lines[first].trim() : ''
  if (/^%%writefile\b/.test(head) && HOME_DOT.test(head)) return refuse('it writes to a dotfile in the home folder')
  if (/^%%(bash|sh|zsh|script|system|sx)\b/.test(head)) {
    const risk = shellRisk(lines.slice(first + 1).join('\n'))
    return risk ? refuse(risk) : { ok: true }
  }
  const python: string[] = []
  for (const line of lines) {
    const shell = /^\s*(?:[\w, ]+=\s*)?!(.*)$/.exec(line)?.[1] ?? /^\s*(?:[\w, ]+=\s*)?%(?:sx|system)\b(.*)$/.exec(line)?.[1]
    if (shell === undefined) { python.push(line); continue }
    const risk = shellRisk(shell)
    if (risk) return refuse(risk)
  }
  const risk = pythonRisk(python.join('\n'))
  return risk ? refuse(risk) : { ok: true }
}
