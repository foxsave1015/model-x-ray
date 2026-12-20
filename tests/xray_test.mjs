// Proof that the checker detects the defects it claims to, against planted mock servers.
//
//   node tests/xray_test.mjs
//
// A conformance tool that has only ever been run against a correct endpoint proves nothing: it can be green
// forever while its parsers are broken. Here every failure mode has a mock profile, and the suite asserts
// (a) the control profile passes every check, and (b) each bad profile trips exactly the check that names
// its bug. All on 127.0.0.1, no external network, deterministic.
import assert from 'node:assert/strict'
import http from 'node:http'
import { createServer } from '../xray/mock-server.mjs'
import { runChecks, collectToolCalls, CHECKS } from '../xray/core.mjs'
import { buildRow, insertRow, parseArgs, tally } from '../xray/matrix.mjs'

const results = []
const check = (label, condition, detail = '') => {
  results.push({ label, ok: !!condition, detail })
  console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${label}${condition ? '' : `  ${detail}`}`)
}

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

async function probe (profile, options = {}) {
  const server = createServer(profile)
  const port = await listen(server)
  try {
    const out = await runChecks({ baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-model', ...options })
    return { out, byId: new Map(out.map(r => [r.id, r])) }
  } finally {
    server.close()
  }
}

console.log('1) the conforming control must pass everything')
{
  const { out, byId } = await probe('strict-good')
  // context-cliff-measured is opt-in: without a stated window there is nothing to compare against, and
  // inventing one would be the same fake coverage this project exists to refuse
  const OPT_IN = ['context-cliff-measured']
  const notPass = out.filter(r => r.status !== 'pass' && !OPT_IN.includes(r.id))
  check(`strict-good: all ${CHECKS.length - OPT_IN.length} always-on checks pass`, notPass.length === 0, notPass.map(r => `${r.id}=${r.status} (${r.evidence})`).join(' | '))
  check('the opt-in check stays unknown until a window is claimed', byId.get('context-cliff-measured').status === 'unknown', byId.get('context-cliff-measured').status)
  check('strict-good reports the tool round-trip', byId.get('tool-roundtrip').status === 'pass')
  const claimed = await probe('strict-good', { claimContext: 16_000 })
  const stillClean = claimed.out.filter(r => r.status !== 'pass')
  check(`with --claim-context the control passes all ${CHECKS.length} checks`, stillClean.length === 0, stillClean.map(r => `${r.id}=${r.status}`).join(' | '))
}

console.log('\n2) each planted defect must turn exactly its check red')
const EXPECT = [
  ['broken-index', 'toolcall-index-contiguous', /index is 1/],
  ['leaky-args', 'toolcall-no-content-leak', /argument-looking text/],
  ['no-done', 'stream-deltas', /DONE/],
  ['swallowed-reasoning', 'reasoning-separable', /content is empty/],
  ['no-usage', 'usage-counts', /usage missing/],
  ['fake-ok-error', 'error-semantics', /empty choices/],
  ['single-call-only', 'parallel-tool-calls', /only one call/],
  ['ignores-tool-choice', 'tool-choice-required', /no tool_calls/],
  ['ignores-json-schema', 'response-format-json-schema', /does not match the schema shape/],
  ['rejects-unknown-fields', 'unknown-field-tolerance', /unknown request field/],
  ['rejects-image-parts', 'image-part-accepted', /content parts not supported/],
  ['ignores-max-tokens', 'max-tokens-respected', /completion_tokens 640|640 despite max_tokens=1/],
  ['abort-mid-stream', 'stream-abort-visible', /no finish_reason and no (sentinel|\[DONE\])|connection terminated/],
  ['rewrites-model-field', 'response-echoes-model', /response says "gpt-4o-mini"/],
  ['one-backend-many-names', 'model-names-diverge', /byte-identical content and identical usage/],
  ['strips-system-role', 'system-role-honoured', /canary ignored/],
  ['loses-the-needle', 'needle-recall-exact', /needle not recalled/],
  ['inflates-usage', 'usage-plausible', /tokens\/char/],
  ['pads-completion-tokens', 'completion-plausible', /completion_tokens 300/],
  ['reports-stop-when-cut', 'truncation-signal', /finish_reason=stop with max_tokens=1/],
  ['cached-replay', 'temperature-honoured', /six identical/],
  ['stream-pads-usage', 'stream-usage-plausible', /300/],
  ['cached-ttl', 'cache-ttl-replay', /identical usage .* then fresh/],
  ['paths-split-billing', 'billing-path-parity', /JSON path .* streaming path/],
  ['paths-split-completion', 'billing-output-parity', /JSON path .* streaming path/],
  ['hidden-reasoning-billed', 'reasoning-effort-billed', /completion_tokens 216 plain vs 54/],
  ['stream-cached-replay', 'stream-replay-detected', /identical answer "888888"/],
]
for (const [profile, checkId, expected] of EXPECT) {
  const { byId } = await probe(profile)
  const row = byId.get(checkId)
  check(`${profile}: ${checkId} fails`, row && row.status === 'fail', row ? `status=${row.status} evidence=${row.evidence}` : 'check did not run')
  check(`${profile}: the failure text names the defect`, row && expected.test(`${row.evidence} ${row.note}`), row ? `${row.evidence} | ${row.note}` : '')
}

console.log('\n3) unrelated checks must not collide (specificity, not blanket red)')
{
  const { out } = await probe('broken-index')
  const failed = out.filter(r => r.status === 'fail').map(r => r.id)
  check('broken-index fails exactly one check', failed.length === 1, `failed: ${failed.join(',')}`)
}
{
  const { byId } = await probe('no-done')
  check('no-done: the stream audit refuses to judge a stream that never closed', byId.get('stream-usage-plausible').status === 'unknown', byId.get('stream-usage-plausible').status)
}
{
  const { byId } = await probe('swallowed-reasoning')
  check('swallowed-reasoning: the sampling probe degrades to unknown on empty answers', byId.get('temperature-honoured').status === 'unknown', byId.get('temperature-honoured').status)
}
{
  const { out } = await probe('no-usage')
  const failed = out.filter(r => r.status === 'fail').map(r => r.id)
  check('no-usage fails only usage-counts', failed.join(',') === 'usage-counts', `failed: ${failed.join(',')}`)
  // degrade to unknown, not crash past it: with no usage chunk at all the stream audit has nothing to size
  const streamAudit = out.find(r => r.id === 'stream-usage-plausible')
  check('no-usage: the stream audit reports unknown instead of guessing', streamAudit.status === 'unknown', `${streamAudit.status} ${streamAudit.evidence}`)
}
{
  // six identical answers forever is temperature-honoured's verdict; the TTL check must defer, not double-bill the finding
  const { byId } = await probe('cached-replay')
  const ttl = byId.get('cache-ttl-replay')
  check('cached-replay: the TTL check defers to unknown', ttl.status === 'unknown', `${ttl.status} ${ttl.evidence}`)
}
{
  // the parity check compares two usage reports; when neither path discloses usage there is nothing to
  // reconcile, and reporting fail would dress up "the server is silent" as "the server cheats"
  const { byId } = await probe('no-usage')
  const parity = byId.get('billing-path-parity')
  check('no-usage: billing-path-parity reports unknown, not a verdict', parity.status === 'unknown', `${parity.status} ${parity.evidence}`)
}
{
  // a torn stream has no final usage chunk; the parity probe must not accuse a cut connection of split billing
  const { byId } = await probe('abort-mid-stream')
  const parity = byId.get('billing-path-parity')
  check('abort-mid-stream: billing-path-parity defers to unknown', parity.status === 'unknown', `${parity.status} ${parity.evidence}`)
}
{
  // the output-side twin of the same two guards: no usage disclosed, and a torn stream
  const { byId } = await probe('no-usage')
  const out = byId.get('billing-output-parity')
  check('no-usage: billing-output-parity reports unknown, not a verdict', out.status === 'unknown', `${out.status} ${out.evidence}`)
}
{
  const { byId } = await probe('abort-mid-stream')
  const out = byId.get('billing-output-parity')
  check('abort-mid-stream: billing-output-parity defers to unknown', out.status === 'unknown', `${out.status} ${out.evidence}`)
}
{
  // the hardest edge: the two roads answering *differently* is sampling, not accounting. Failing here would
  // accuse an honest server of cheating, and that is the mistake that kills adoption of a billing audit.
  const { out: rows, byId } = await probe('stream-answers-differently')
  const parity = byId.get('billing-output-parity')
  check('stream-answers-differently: billing-output-parity reads different text as variety, not a split', parity.status === 'unknown', `${parity.status} ${parity.evidence}`)
  check('stream-answers-differently: different text still carries different counts without a false fail', /different text/.test(parity.evidence) && /vs/.test(parity.evidence), parity.evidence)
  const failed = rows.filter(r => r.status === 'fail').map(r => r.id)
  check('stream-answers-differently fails no checks', failed.length === 0, `failed: ${failed.join(',')}`)
}
{
  // the effort twin of the same trap: an honest endpoint may answer shorter with reasoning off. Failing
  // that would accuse legitimate variety, so the check must stand down to unknown instead.
  const { out: rows, byId } = await probe('effort-answers-differently')
  const effort = byId.get('reasoning-effort-billed')
  check('effort-answers-differently: the effort probe reads different words as variety, not hidden billing', effort.status === 'unknown', `${effort.status} ${effort.evidence}`)
  check('effort-answers-differently: the evidence says the answers differ', /different text/.test(effort.evidence), effort.evidence)
  const failed = rows.filter(r => r.status === 'fail').map(r => r.id)
  check('effort-answers-differently fails no checks', failed.length === 0, `failed: ${failed.join(',')}`)
}
{
  // no usage disclosed anywhere: the effort probe compares two numbers that do not exist, so it must
  // report unknown — not treat undefined === undefined as a clean bill
  const { byId } = await probe('no-usage')
  check('no-usage: reasoning-effort-billed reports unknown, not a verdict', byId.get('reasoning-effort-billed').status === 'unknown', byId.get('reasoning-effort-billed').status)
}
{
  // swallowed reasoning empties the JSON answer: nothing to compare, and the streaming road answers in
  // prose rather than a number — neither probe may invent a verdict from that
  const { byId } = await probe('swallowed-reasoning')
  check('swallowed-reasoning: reasoning-effort-billed defers on empty answers', byId.get('reasoning-effort-billed').status === 'unknown', byId.get('reasoning-effort-billed').status)
  check('swallowed-reasoning: stream-replay-detected defers on a prose answer', byId.get('stream-replay-detected').status === 'unknown', `${byId.get('stream-replay-detected').status} ${byId.get('stream-replay-detected').evidence}`)
}
{
  const { byId } = await probe('no-done')
  check('no-done: stream-replay-detected refuses to judge a stream that never closed', byId.get('stream-replay-detected').status === 'unknown', byId.get('stream-replay-detected').status)
}
{
  const { byId } = await probe('abort-mid-stream')
  check('abort-mid-stream: stream-replay-detected defers on a torn stream', byId.get('stream-replay-detected').status === 'unknown', byId.get('stream-replay-detected').status)
}
{
  // the replay con lives on the SSE road only; the JSON road stays honest. The streaming probe must
  // therefore pass here — proof the two checks watch different roads instead of sharing one verdict.
  const { byId } = await probe('cached-replay')
  check('cached-replay: stream-replay-detected passes because the SSE road draws fresh', byId.get('stream-replay-detected').status === 'pass', `${byId.get('stream-replay-detected').status} ${byId.get('stream-replay-detected').evidence}`)
}
for (const [profile, expected] of [
  ['rejects-unknown-fields', 'unknown-field-tolerance'],
  ['rejects-image-parts', 'image-part-accepted'],
  // ignoring the cap and mislabelling the cut are two observable faces of one defect, so this profile is
  // expected to redden both checks; naming both keeps the assertion honest instead of loosening it
  ['ignores-max-tokens', 'max-tokens-respected,truncation-signal'],
  ['reports-stop-when-cut', 'truncation-signal'],
  ['rewrites-model-field', 'response-echoes-model'],
  ['one-backend-many-names', 'model-names-diverge'],
  ['strips-system-role', 'system-role-honoured'],
  ['loses-the-needle', 'needle-recall-exact'],
  ['inflates-usage', 'usage-plausible'],
  ['pads-completion-tokens', 'completion-plausible'],
  ['cached-replay', 'temperature-honoured'],
  ['stream-pads-usage', 'stream-usage-plausible'],
  ['cached-ttl', 'cache-ttl-replay'],
  ['paths-split-billing', 'billing-path-parity'],
  ['paths-split-completion', 'billing-output-parity'],
  ['hidden-reasoning-billed', 'reasoning-effort-billed'],
  ['stream-cached-replay', 'stream-replay-detected'],
]) {
  const { out } = await probe(profile)
  const failed = out.filter(r => r.status === 'fail').map(r => r.id)
  check(`${profile} fails exactly ${expected}`, failed.join(',') === expected, `failed: ${failed.join(',')}`)
}
{
  // a torn stream legitimately reddens three checks: the delta check sees no terminator, the abort check names
  // the cut, and usage accounting cannot report numbers for a response that never finished. Naming the exact
  // set is the honest expectation; "at least one" would let a regression hide.
  const { out } = await probe('abort-mid-stream')
  const failed = out.filter(r => r.status === 'fail').map(r => r.id).sort().join(',')
  check('abort-mid-stream fails exactly the three affected checks', failed === 'stream-abort-visible,stream-deltas,usage-counts', `failed: ${failed}`)
}
{
  // the documented per-transport tick: one prompt token of drift is surfaced, not convicted. Passing it
  // silently would be the other lie — the evidence must carry both counts.
  const { out: rows, byId } = await probe('paths-tick-billing')
  const parity = byId.get('billing-path-parity')
  check('paths-tick-billing: billing-path-parity reads a one-token tick as unknown, not a split', parity.status === 'unknown', `${parity.status} ${parity.evidence}`)
  check('paths-tick-billing: the evidence carries both counts and the tick', /1-token tick/.test(parity.evidence) && /vs/.test(parity.evidence), parity.evidence)
  const failed = rows.filter(r => r.status === 'fail').map(r => r.id)
  check('paths-tick-billing fails no checks', failed.length === 0, `failed: ${failed.join(',')}`)
}
{
  // a dated snapshot of the same base name is one backend honestly named. The shape is identical to the
  // one-backend con; only the id family tells them apart, and convicting an alias is a false positive.
  const { out: rows, byId } = await probe('alias-snapshot-backend')
  const diverge = byId.get('model-names-diverge')
  check('alias-snapshot-backend: model-names-diverge reads the alias family as unknown, not a swap', diverge.status === 'unknown', `${diverge.status} ${diverge.evidence}`)
  check('alias-snapshot-backend: the evidence names the family, not a conviction', /one family/.test(diverge.evidence), diverge.evidence)
  const failed = rows.filter(r => r.status === 'fail').map(r => r.id)
  check('alias-snapshot-backend fails no checks', failed.length === 0, `failed: ${failed.join(',')}`)
}
{
  // the alias rule promises preview tags too, not just dated snapshots. A strip regex that quietly drops
  // them would convict this honest pair — the profile exists so that regression has somewhere to die.
  const { out: rows, byId } = await probe('alias-preview-backend')
  const diverge = byId.get('model-names-diverge')
  check('alias-preview-backend: a -preview tag on the same base reads as unknown, not a swap', diverge.status === 'unknown', `${diverge.status} ${diverge.evidence}`)
  check('alias-preview-backend: the evidence names the family', /one family/.test(diverge.evidence), diverge.evidence)
  const failed = rows.filter(r => r.status === 'fail').map(r => r.id)
  check('alias-preview-backend fails no checks', failed.length === 0, `failed: ${failed.join(',')}`)
}

{
  // the cliff profile is only visible when the operator states the advertised window: without a claim the
  // check reports unknown, which is the honest answer to "longer than what?"
  const without = await probe('context-cliff-8k')
  check('context-cliff-measured stays unknown without --claim-context', without.byId.get('context-cliff-measured').status === 'unknown', without.byId.get('context-cliff-measured').status)
  const withClaim = await probe('context-cliff-8k', { claimContext: 16_000 })
  const cliff = withClaim.byId.get('context-cliff-measured')
  check('with a claimed window the cliff is caught', cliff.status === 'fail', `${cliff.status} ${cliff.evidence}`)
  check('and the evidence names the mid-step that broke', /9600 chars/.test(cliff.evidence), cliff.evidence)
  const failedClaimed = withClaim.out.filter(r => r.status === 'fail').map(r => r.id).join(',')
  check('the claim does not turn other checks red', failedClaimed === 'context-cliff-measured', `failed: ${failedClaimed}`)
  const cleanCliff = await probe('strict-good', { claimContext: 16_000 })
  check('the control clears a 16000-character claim', cleanCliff.byId.get('context-cliff-measured').status === 'pass', cleanCliff.byId.get('context-cliff-measured').evidence)
}

console.log('\n4) the SSE tool-call merger itself, on raw events')
{
  const events = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'f', arguments: '{"x"' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, id: 'b', function: { name: 'g', arguments: '{}' } }] } }] },
  ]
  const calls = collectToolCalls(events)
  check('fragmented arguments are reassembled', calls[0].arguments === '{"x":1}', calls[0].arguments)
  check('two indexes become two calls', calls.length === 2 && calls[1].id === 'b')
}

console.log('\n5) an unreachable endpoint is reported, not thrown')
{
  const dead = http.createServer()
  const port = await listen(dead)
  dead.close()
  const out = await runChecks({ baseUrl: `http://127.0.0.1:${port}/v1`, model: 'x' })
  const degraded = out.filter(r => r.id !== 'context-cliff-measured')
  check('every check that touches the network degrades to error with a message', degraded.length === CHECKS.length - 1 && degraded.every(r => r.status === 'error' && r.evidence), out.map(r => `${r.id}:${r.status}`).join(','))
  check('the opt-in check is the only non-error, and only because no window was claimed', out.find(r => r.id === 'context-cliff-measured').status === 'unknown', out.find(r => r.id === 'context-cliff-measured').status)
  check('an unreachable endpoint never reports a pass', !out.some(r => r.status === 'pass'))
}

console.log('\n6) the matrix writer, on pure functions (a corrupt findings file is the failure mode)')
{
  const results = [
    { id: 'a', status: 'pass' }, { id: 'b', status: 'fail' }, { id: 'c', status: 'unknown' }, { id: 'd', status: 'pass' },
  ]
  const row = buildRow(results, { baseUrl: 'http://127.0.0.1:9/v1', model: 'm', at: new Date('2026-01-02T00:00:00Z') })
  check('the row names the date, host, model and clean count', row === '| 2026-01-02 | 127.0.0.1:9 | m | 2/4 | b(fail), c(unknown) |', row)
  const sample = '## Measured runs\n\n| date | host | model | clean | not clean |\n|---|---|---|---|---|\n| old |\n'
  const inserted = insertRow(sample, row)
  const lines = inserted.split('\n')
  const sepAt = lines.findIndex(l => l.startsWith('|---'))
  check('the row lands directly under the header separator', lines[sepAt + 1] === row, JSON.stringify(lines))
  check('inserting the same row twice changes nothing', insertRow(inserted, row) === null)
  check('a document with no table is left alone', insertRow('no table here', row) === null)
  check('tally counts each status once', JSON.stringify(tally(results)) === JSON.stringify({ pass: 2, fail: 1, unknown: 1, error: 0 }), JSON.stringify(tally(results)))
  const parsed = parseArgs(['--base-url', 'http://x/v1', '--model', 'y'])
  check('argument parsing defaults sanely', parsed.baseUrl === 'http://x/v1' && parsed.model === 'y' && parsed.print === false && parsed.claimContext === 0, JSON.stringify(parsed))
  const claimed = parseArgs(['--claim-context', '32768'])
  check('--claim-context reaches the runner as a number', claimed.claimContext === 32768, JSON.stringify(claimed))
  check('a garbage claim is treated as no claim, not as NaN', parseArgs(['--claim-context', 'huge']).claimContext === 0, parseArgs(['--claim-context', 'huge']).claimContext)
}

const failed = results.filter(r => !r.ok)
console.log(`\nxray: ${results.length} checks, ${failed.length} failed`)
for (const f of failed) console.log(` - ${f.label}: ${f.detail}`)
process.exit(failed.length ? 1 : 0)
