// Real thread naming, with the person's own signed-in claude: the namer (src/main/coordinator/naming.ts) through the
// same one-shot call the agent host makes (agents/claude.ts completeOnce), on the makemore thread from John's screenshot
// (FRID-111): a name after the first reply, then a KEEP-or-rename check after each later one, then two replies on other
// topics to see it rename. Prints each call's name and tokens, and writes real-naming.json. Manual: it spends tokens
// (Haiku), so it is not part of bun run e2e.
// Run: node test/real-naming.mjs <out-dir> [path to claude]
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const out = process.argv[2] || join(tmpdir(), 'friday-naming')
const claude = process.argv[3] || execFileSync('/bin/sh', ['-lc', 'command -v claude']).toString().trim()
await mkdir(out, { recursive: true })
const entry = join(out, 'naming-entry.ts')
await writeFile(entry, `export * from ${JSON.stringify(join(process.cwd(), 'src/main/coordinator/naming.ts'))}
export { completeOnce } from ${JSON.stringify(join(process.cwd(), 'src/main/agents/claude.ts'))}
export { splitHeadline } from ${JSON.stringify(join(process.cwd(), 'src/main/coordinator/cardReply.ts'))}`)
// beside node_modules, so the bundle finds the Agent SDK
const bundle = join(process.cwd(), 'node_modules/.cache/friday-naming.bundle.mjs')
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: bundle, external: ['@anthropic-ai/claude-agent-sdk'], nodePaths: [join(process.cwd(), 'node_modules')], logLevel: 'error' })
const { completeOnce, namingPrompt, parseName, NAMER_MODEL, NAMER_SYSTEM } = await import(pathToFileURL(bundle).href)

// The thread in John's screenshot, oldest first: each question as far as the card shows it, and its headline.
const CHAIN = [
  ["i have ran this through softmax, what's the next step? i'm trying to figure out whether i sho…", 'Ask yourself what sampling from these weights would tell you right now.'],
  ['okay, as far as i understand the next step is defining the loss function so that we can comp…', 'Exactly: loss first, then backward, then update, and repeat.'],
  ["i originally mistakingly thought that the forward pass that we just did wasn't enough to get …", 'Right: the forward pass already gives the loss everything it needs, and picking a single "predicted" letter would throw information away.'],
  ['so as far as i recall, since we\'re dealing with a bunch probabilities, one of the methods to c…', 'Yes: Andrej uses NLL, though the L stands for negative log likelihood rather than negative log loss.'],
  ["there're a few things i need to understand, and hope for your corrections. 1. the log part of …", "Both are right with one fix: in point 1 it's the likelihood that gets tiny and underflows, not the loss."],
  ['wait so what do modern LLMs use as their loss function for pretraining? and why?', "Modern LLMs are pretrained with cross-entropy on the next token, which is the same NLL you're writing, applied to every position of every text."],
  ["but we didn't implement cross_entropy, how does cross_entropy relate to NLL", "With a one-hot target, cross-entropy is exactly the NLL you're writing; they are the same number."],
  ['oh wait, i see. so cross_entropy is simply the combination of the two steps that we already …', 'Yes: F.cross_entropy(logits, ys) = softmax, then NLL (with the mean), in one call.'],
  ['okay, could you help me understand the math behind NLL and help me implement (without …', 'NLL is the average, over all rows, of −log of the probability the model gave the correct next letter: L = −(1/n) Σ log p_i[y_i].'],
  // two replies on other topics, to see whether it renames
  ['ok different question: how do i get the minimap to stop covering my answer cards on the board?', 'Drag the minimap to the other corner; friday keeps it there.'],
  ['and can friday export this board as a PNG for my notes?', 'Yes: File → Export board saves the whole board, or the selection, as a PNG.'],
].map(([question, headline]) => ({ question, headline }))

const env = { ...process.env }
const calls = []
let name = null
for (let n = 1; n <= CHAIN.length; n++) {
  const prompt = namingPrompt(CHAIN.slice(0, n), name)
  const t0 = Date.now()
  const r = await completeOnce({ executable: claude, env, cwd: out, model: NAMER_MODEL, system: NAMER_SYSTEM, prompt })
  const verdict = parseName(r.text)
  const before = name
  if (verdict && 'name' in verdict) name = verdict.name
  const u = r.usage ?? {}
  const call = { replies: n, kind: before === null ? 'name' : 'check', reply: r.text.trim(), name, renamed: before !== null && name !== before, model: r.model,
    input: u.inputTokens, cacheRead: u.cacheReadTokens, cacheWrite: u.cacheWriteTokens, output: u.outputTokens, costUsd: u.costUsd, ms: Date.now() - t0, promptChars: prompt.length }
  calls.push(call)
  console.log(`${String(n).padStart(2)} ${call.kind.padEnd(5)} → ${JSON.stringify(call.reply).padEnd(34)} in ${call.input} cache r/w ${call.cacheRead}/${call.cacheWrite} out ${call.output} $${call.costUsd?.toFixed(5)} ${call.ms} ms`)
}
await writeFile(join(out, 'real-naming.json'), JSON.stringify({ model: NAMER_MODEL, system: NAMER_SYSTEM, calls }, null, 2))
console.log('wrote ' + join(out, 'real-naming.json'))
