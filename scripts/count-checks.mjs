// Measure what the runner and the suite actually contain, then hold the documents to it.
//
//   node scripts/count-checks.mjs
//
// Both sibling repositories published stale totals for days — one of them understated its own suite by a
// whole file. So no number in this repository is allowed to survive without something re-deriving it.
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHECKS } from '../xray/core.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const suite = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'xray_test.mjs')], { encoding: 'utf8', timeout: 180_000 })
const suiteChecks = (suite.stdout.match(/^ {2}ok {2}/gm) ?? []).length
const suiteFailed = (suite.stdout.match(/^ {2}FAIL {2}/gm) ?? []).length

console.log(`checks defined in the runner: ${CHECKS.length}`)
console.log(`suite assertions: ${suiteChecks} ok, ${suiteFailed} failed (exit ${suite.status})`)

const problems = []
if (suiteFailed) problems.push(`the suite has ${suiteFailed} failing assertions`)
if (suite.status !== 0) problems.push('the suite exited non-zero')

// Any "<n> checks" in prose must equal either the runner's check count or the suite's assertion count.
// Two allowed values, both measured. Everything else is a stale number.
const CLAIM = /(\d{1,4})\s+(?:offline\s+|conformance\s+)?checks/gi
const DOCS = ['README.md', 'DISCLAIMER.md', 'docs/findings.md']
for (const file of DOCS) {
  let text
  try { text = readFileSync(path.join(ROOT, file), 'utf8') } catch { continue }
  for (const match of text.matchAll(CLAIM)) {
    const value = Number(match[1])
    const line = text.slice(0, match.index).split('\n').length
    if (value !== CHECKS.length && value !== suiteChecks) {
      problems.push(`${file}:${line} claims ${value} checks; the runner defines ${CHECKS.length}, the suite asserts ${suiteChecks}`)
    }
  }
}

for (const file of DOCS) {
  let text
  try { text = readFileSync(path.join(ROOT, file), 'utf8') } catch { continue }
  for (const match of text.matchAll(/\|\s*(\d+)\/(\d+)\s*\|/g)) {
    if (Number(match[2]) !== CHECKS.length) problems.push(`${file}: matrix row says ${match[1]}/${match[2]}; there are ${CHECKS.length} checks`)
  }
}

if (problems.length) {
  console.log('\nCOUNT CHECK FAILED')
  for (const p of problems) console.log(' - ' + p)
  console.log('\nfix the document, do not edit this script to forgive it.')
  process.exit(1)
}
console.log(`every quoted count matches the measured ${CHECKS.length} checks / ${suiteChecks} assertions`)
