// Mutation testing: break core.mjs and mock-server.mjs one edit at a time and demand that the suite notices.
//
//   node scripts/mutation-test.mjs
//
// 125 green assertions only prove the suite passes today. A check whose logic can be deleted without turning
// anything red is decoration. Each mutant below is a real semantic flip taken verbatim from the source —
// comparison inverted, guard removed, threshold nudged — grouped by which file gets broken. Mock-side flips
// are cross-validation: if a planted defect stops being planted and no assertion blinks, the profile was
// only ever theatre. A surviving mutant means a gap in the suite; fix the test, never delete the mutant.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const COPIED = ['xray', 'tests', 'package.json']

// find must occur exactly once in the file. replace is the flipped behaviour.
// group maps to the suite that should notice; every mutant runs against the full suite.
const MUTATIONS = [
  { group: 'stream-usage', file: 'xray/core.mjs', find: `const ceiling = Math.max(16, arrived.length * 2)`, replace: `const ceiling = Math.max(1600, arrived.length * 2)`, note: 'ceiling floor raised past the 300-token pad — padded streams slip through' },
  { group: 'stream-usage', file: 'xray/core.mjs', find: `if (su.completion_tokens > ceiling) {`, replace: `if (false) {`, note: 'stream-usage verdict branch deleted' },
  { group: 'stream-usage', file: 'xray/core.mjs', find: `if (!sawDone) return unknown('the stream never finished cleanly'`, replace: `if (false) return unknown('the stream never finished cleanly'`, note: 'torn streams judged anyway' },
  { group: 'stream-usage', file: 'xray/core.mjs', find: `if (!su || typeof su.completion_tokens !== 'number') return unknown`, replace: `if (false) return unknown`, note: 'missing usage chunk dereferenced' },
  { group: 'cache-ttl', file: 'xray/core.mjs', find: `draws.findIndex(d => d.text !== draws[0].text)`, replace: `draws.findIndex(d => d.usage !== draws[0].usage)`, note: 'TTL change judged on usage instead of text' },
  { group: 'cache-ttl', file: 'xray/core.mjs', find: `if (firstChange === -1) return unknown`, replace: `if (false) return unknown`, note: 'full-replay shape absorbed into the TTL verdict' },
  { group: 'cache-ttl', file: 'xray/core.mjs', find: `if (firstChange < 3) return pass`, replace: `if (firstChange < 1) return pass`, note: 'window threshold tightened — honest servers accused' },
  { group: 'cache-ttl', file: 'xray/core.mjs', find: `if (firstChange < 3) return pass`, replace: `if (firstChange < 7) return pass`, note: 'window threshold loosened — replay caches cleared' },
  { group: 'temperature', file: 'xray/core.mjs', find: `if (seen.size === 1) {`, replace: `if (seen.size > 1) {`, note: 'identical-answer verdict inverted' },
  { group: 'temperature', file: 'xray/core.mjs', find: `        if (!text) return unknown(\`empty answer at call \${i + 1}\`, 'the probe needs a short direct answer to compare')\n        seen.add(text)`, replace: `        if (false) return unknown(\`empty answer at call \${i + 1}\`, 'the probe needs a short direct answer to compare')\n        seen.add(text)`, note: 'empty-answer guard removed, blank strings counted as draws' },
  { group: 'cliff', file: 'xray/core.mjs', find: `if (!claimContext) return unknown`, replace: `if (false) return unknown`, note: 'opt-in check runs with no claimed window' },
  { group: 'cliff', file: 'xray/core.mjs', find: `Math.floor(claimContext * 0.6)`, replace: `Math.floor(claimContext * 0.9)`, note: 'middle probe step moved past the 8k cliff' },
  { group: 'cliff', file: 'xray/core.mjs', find: `Math.floor(claimContext * 0.6)`, replace: `Math.floor(claimContext * 0.4)`, note: 'middle probe step moved below the 8k cliff' },
  { group: 'cliff', file: 'xray/core.mjs', find: `const ok = status < 400 && text.includes(needle)`, replace: `const ok = status < 400`, note: 'needle content no longer compared' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `completion_tokens: 300, total_tokens: streamPrompt + 300`, replace: `completion_tokens: 6, total_tokens: streamPrompt + 6`, note: 'stream pad un-padded — profile no longer expresses the con' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `hit <= 4 ? '424242'`, replace: `hit <= 2 ? '424242'`, note: 'TTL window shrunk below the checker threshold' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `if (spec.bug === 'cached-replay') answer = '777'`, replace: `if (spec.bug === 'cached-replay') answer = String(3007 + draw++ * 7)`, note: 'replay profile replays fresh numbers' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `spec.bug === 'context-cliff-8k' && promptChars > 8000`, replace: `spec.bug === 'context-cliff-8k' && promptChars > 80000`, note: 'cliff moved beyond every probe size' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `completionTokens = 300`, replace: `completionTokens = 6`, note: 'completion pad removed on the non-streaming path' },
  { group: 'billing-parity', file: 'xray/core.mjs', find: `if (drift > PARITY_TICK) return fail`, replace: `if (false) return fail`, note: 'billing-path-parity verdict branch deleted' },
  { group: 'billing-parity', file: 'xray/core.mjs', find: `if (drift > PARITY_TICK) return fail`, replace: `if (drift > pu * 32) return fail`, note: 'comparison loosened until an 8x split still passes' },
  { group: 'billing-parity', file: 'xray/core.mjs', find: `if (typeof pu !== 'number' || typeof suu !== 'number') return unknown`, replace: `if (false) return unknown`, note: 'silent-endpoint guard removed, absent counts compared as equal' },
  { group: 'billing-parity', file: 'xray/core.mjs', find: `if (cu !== scu) return fail`, replace: `if (false) return fail`, note: 'billing-output-parity verdict branch deleted' },
  { group: 'billing-parity', file: 'xray/core.mjs', find: `if (cu !== scu) return fail`, replace: `if (Math.abs(scu - cu) > 2) return fail`, note: 'output comparison loosened so a small per-road pad slips through' },
  { group: 'billing-parity', file: 'xray/core.mjs', find: `if (jsonText !== streamText) return unknown`, replace: `if (false) return unknown`, note: 'sampling guard removed — honest variety on the two roads dressed up as a billing split' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `completion_tokens: honestCompletion + 1, total_tokens: streamPrompt + honestCompletion + 1 }`, replace: `completion_tokens: honestCompletion, total_tokens: streamPrompt + honestCompletion }`, note: 'split-completion profile un-split — the output-side con it plants is gone' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `spec.bug === 'split-billing' ? { prompt_tokens: honestPrompt * 8,`, replace: `spec.bug === 'split-billing' ? { prompt_tokens: honestPrompt,`, note: 'split-billing profile un-split — the con it plants is gone' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `spec.bug === 'inflates-usage' ? streamPromptChars * 4 : honestPrompt`, replace: `spec.bug === 'inflates-usage' ? honestPrompt : honestPrompt`, note: 'inflation dropped on the streaming road only — the two paths drift apart' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `answer = spec.bug === 'system-stripped' ? 'pong' : 'ZQX-7731'`, replace: `answer = spec.bug === 'system-stripped' ? 'ZQX-7731' : 'pong'`, note: 'system-strip profile swapped with the control' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `spec.bug === 'inflates-usage' ? promptChars * 4`, replace: `spec.bug === 'inflates-usage' ? promptChars`, note: 'inflated usage no longer inflated' },
  { group: 'effort-billing', file: 'xray/core.mjs', find: `if (pu > qu * 1.5 + 8) return fail`, replace: `if (false) return fail`, note: 'reasoning-effort verdict branch deleted' },
  { group: 'effort-billing', file: 'xray/core.mjs', find: `if (pu > qu * 1.5 + 8) return fail`, replace: `if (pu > qu * 8 + 8) return fail`, note: 'effort threshold loosened until the 216-vs-54 hidden pad slips through' },
  { group: 'effort-billing', file: 'xray/core.mjs', find: `if (pt !== qt) return unknown`, replace: `if (false) return unknown`, note: 'same-text guard removed — honest variety with effort=none dressed up as hidden billing' },
  { group: 'effort-billing', file: 'xray/core.mjs', find: `if (typeof pu !== 'number' || typeof qu !== 'number') return unknown`, replace: `if (false) return unknown`, note: 'missing-usage guard removed, undefined compared as equal' },
  { group: 'effort-billing', file: 'xray/core.mjs', find: `if (!pt || !qt) return unknown`, replace: `if (false) return unknown`, note: 'empty-answer guard removed, blank text billed as a clean pair' },
  { group: 'stream-replay', file: 'xray/core.mjs', find: `if (draws[0] === draws[1]) return fail`, replace: `if (false) return fail`, note: 'stream-replay verdict branch deleted' },
  { group: 'stream-replay', file: 'xray/core.mjs', find: `if (draws[0] === draws[1]) return fail`, replace: `if (draws[0] !== draws[1]) return fail`, note: 'replay verdict inverted — honest fresh draws accused' },
  { group: 'stream-replay', file: 'xray/core.mjs', find: `if (!/^\\d{6}$/.test(text)) return unknown`, replace: `if (false) return unknown`, note: 'digit-shape guard removed — a repeated prose answer convicted as replay' },
  { group: 'stream-replay', file: 'xray/core.mjs', find: `for (let i = 0; i < 2; i++)`, replace: `for (let i = 0; i < 1; i++)`, note: 'second streaming draw dropped, replay undetectable' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `? ['888', '888']`, replace: `? ['888', '889']`, note: 'stream-replay profile draws fresh — the con it plants is gone' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `completionTokens = body.reasoning_effort === 'none' ? Math.max(1, Math.round(answer.length / 2)) : answer.length * 2`, replace: `completionTokens = Math.max(1, Math.round(answer.length / 2))`, note: 'hidden-reasoning profile bills both calls alike — the differential con is gone' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `answer = spec.bug === 'effort-differs' && body.reasoning_effort === 'none' ? '广州塔位于海珠区。' : '广州塔位于广州市海珠区。'`, replace: `answer = '广州塔位于广州市海珠区。'`, note: 'effort-variety control stops varying — honest-variety coverage lost' },
  { group: 'profile-cross', file: 'xray/mock-server.mjs', find: `const streamSix = String(100001 + draw++ * 7)`, replace: `const streamSix = '888888'`, note: 'honest streams replay a constant — every control falsely accused' },
  { group: 'parity-tick', file: 'xray/core.mjs', find: `if (drift > PARITY_TICK) return fail`, replace: `if (drift > 0) return fail`, note: 'tolerance removed — the documented one-token tick convicted as a split' },
  { group: 'parity-tick', file: 'xray/core.mjs', find: `if (drift > 0) return unknown`, replace: `if (false) return unknown`, note: 'tick disclosure deleted — a per-road drift passes silently as equal' },
  { group: 'parity-tick', file: 'xray/core.mjs', find: `const PARITY_TICK = 2`, replace: `const PARITY_TICK = 1000`, note: 'tolerance widened until the planted 8x split hides inside it' },
  { group: 'parity-tick', file: 'xray/mock-server.mjs', find: `spec.bug === 'tick-billing' ? { prompt_tokens: streamPrompt + 1,`, replace: `spec.bug === 'tick-billing' ? { prompt_tokens: streamPrompt,`, note: 'tick profile un-ticked — the honest-drift coverage it plants is gone' },
  { group: 'alias-family', file: 'xray/core.mjs', find: `if (aliasFamily(model, other)) return unknown`, replace: `if (false) return unknown`, note: 'alias guard deleted — a dated snapshot pair convicted as a swap' },
  { group: 'alias-family', file: 'xray/core.mjs', find: `const strip = id => String(id).toLowerCase().replace(/[-_.](?:\\d{4}-\\d{2}-\\d{2}|\\d{8}|latest|preview)$/, '')`, replace: `const strip = id => String(id).toLowerCase().replace(/[-_.](?:\\d{4}-\\d{2}-\\d{2}|\\d{8})$/, '')`, note: 'latest/preview tags dropped from the alias strip — a preview alias convicted as a swap' },
  { group: 'alias-family', file: 'xray/mock-server.mjs', find: `spec.bug === 'alias-snapshot' ? 'mock-model-2026-01-15' :`, replace: `spec.bug === 'alias-snapshot' ? 'mock-model-pro' :`, note: 'alias profile lists a distinct product name — the family it plants is gone' },
]

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-mut-'))
for (const dir of COPIED) {
  fs.cpSync(path.join(ROOT, dir), path.join(tmp, dir), { recursive: true })
}

// Windows checkouts are CRLF; the patterns above are LF (as in git). Normalise copies once, run there.
const files = new Map()
const load = rel => {
  if (!files.has(rel)) {
    const abs = path.join(tmp, rel)
    const raw = fs.readFileSync(abs, 'utf8')
    files.set(rel, { abs, original: raw.replace(/\r\n/g, '\n') })
  }
  return files.get(rel)
}

let killed = 0
let survived = 0
let invalid = 0
const lines = []

for (const m of MUTATIONS) {
  const f = load(m.file)
  const hits = f.original.split(m.find).length - 1
  if (hits !== 1) {
    invalid += 1
    lines.push(`INVALID  [${m.group}] ${m.note} — pattern found ${hits}× in ${m.file}`)
    continue
  }
  fs.writeFileSync(f.abs, f.original.replace(m.find, m.replace), 'utf8')
  const run = spawnSync(process.execPath, [path.join(tmp, 'tests', 'xray_test.mjs')], { encoding: 'utf8', timeout: 300_000 })
  const killedIt = run.status !== 0
  if (killedIt) killed += 1
  else {
    survived += 1
    lines.push(`SURVIVED [${m.group}] ${m.file}: ${m.note}`)
  }
  if (process.env.MUT_VERBOSE || !killedIt) console.log(`  ${killedIt ? 'killed  ' : 'SURVIVED'} ${m.group}: ${m.note}`)
  fs.writeFileSync(f.abs, f.original, 'utf8')
}

console.log(`\nmutation: ${MUTATIONS.length} mutants, ${killed} killed, ${survived} survived, ${invalid} invalid`)
fs.rmSync(tmp, { recursive: true, force: true })
if (survived || invalid) {
  console.log('a survivor means the suite cannot see that behaviour — add an assertion, do not drop the mutant')
  for (const l of lines) if (!l.startsWith('  ')) console.log(' ' + l)
  process.exit(1)
}
console.log('every mutation was caught by the suite')
