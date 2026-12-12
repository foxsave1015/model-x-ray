// Accumulate runs into docs/findings.md, so measurements outlive the issue thread they were posted in.
//
//   node xray/matrix.mjs --base-url http://127.0.0.1:8080/v1 --model some-id
//   node xray/matrix.mjs --print
//
// Formatting is exported as pure functions and asserted in tests/xray_test.mjs: a matrix writer that has
// never been tested is a way to corrupt your own findings file.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import { CHECKS, runChecks } from './core.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const FILE = path.join(ROOT, 'docs', 'findings.md')

export function hostOf (baseUrl) {
  try { return new URL(baseUrl).host } catch { return String(baseUrl) }
}

export function tally (results) {
  const counts = { pass: 0, fail: 0, unknown: 0, error: 0 }
  for (const row of results) counts[row.status] = (counts[row.status] ?? 0) + 1
  return counts
}

/** One markdown row: date, host, model, how many checks were clean, and which ones were not. */
export function buildRow (results, { baseUrl, model, at = new Date() }) {
  const counts = tally(results)
  const dirty = results.filter(r => r.status !== 'pass').map(r => `${r.id}(${r.status})`)
  return `| ${at.toISOString().slice(0, 10)} | ${hostOf(baseUrl)} | ${model} | ${counts.pass}/${results.length} | ${dirty.length ? dirty.join(', ') : '—'} |`
}

/**
 * Insert a row directly under the header separator of the findings table, without duplicating it.
 * Returns the new text, or null when there is nothing to do (already present, or no table to add to).
 */
export function insertRow (text, row) {
  if (text.includes(row)) return null
  const lines = text.split('\n')
  const header = lines.findIndex(l => l.startsWith('| date |'))
  if (header === -1) return null
  const separator = lines.findIndex((l, i) => i > header && l.startsWith('|---'))
  if (separator === -1) return null
  lines.splice(separator + 1, 0, row)
  return lines.join('\n')
}

export function parseArgs (argv) {
  const flag = (name, fallback) => { const i = argv.indexOf(name); return i > -1 && argv[i + 1] ? argv[i + 1] : fallback }
  return {
    print: argv.includes('--print'),
    baseUrl: flag('--base-url', 'http://127.0.0.1:8080/v1'),
    model: flag('--model', ''),
    apiKeyEnv: flag('--api-key-env', 'OPENAI_API_KEY'),
    // a claim that is not a number becomes 0, i.e. "no claim", so the cliff check reports unknown instead of
    // probing against NaN
    claimContext: Number(flag('--claim-context', flag('--context-claim', 0))) || 0,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2))
  if (args.print) {
    process.stdout.write(existsSync(FILE) ? readFileSync(FILE, 'utf8') : 'docs/findings.md does not exist yet\n')
    process.exit(0)
  }
  if (!args.model) {
    console.error('usage: node xray/matrix.mjs --base-url <url>/v1 --model <id> [--api-key-env NAME] [--claim-context N] [--print]')
    process.exit(2)
  }
  const apiKey = process.env[args.apiKeyEnv] || ''
  const results = await runChecks({ baseUrl: args.baseUrl, model: args.model, apiKey, claimContext: args.claimContext })
  const row = buildRow(results, { baseUrl: args.baseUrl, model: args.model })
  console.log(row)
  const text = existsSync(FILE) ? readFileSync(FILE, 'utf8') : ''
  const updated = insertRow(text, row)
  if (updated === null) console.log(text.includes(row) ? 'row already present; file untouched' : 'no findings table found; file untouched')
  else { writeFileSync(FILE, updated, 'utf8'); console.log(`appended to ${path.relative(ROOT, FILE)} (${CHECKS.length} checks available, ${results.length} executed)`) }
  process.exit(results.some(r => r.status === 'fail' || r.status === 'error') ? 1 : 0)
}
