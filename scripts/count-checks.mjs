// Measure what the runner and the suite actually contain, then hold the documents to it.
//
//   node scripts/count-checks.mjs
//
// Both sibling repositories published stale totals for days — one of them understated its own suite by a
// whole file. So no number in this repository is allowed to survive without something re-deriving it.
import { readFileSync, readdirSync } from 'node:fs'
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

// Every test file on disk must be *executed* by a CI step, not just parsed by the syntax-check wildcard.
// A suite that exists and passes locally while the pipeline never runs it is coverage the README promises
// and the build does not measure — the sibling repository lost 30 tests that way, and its counterpart
// gained an unwired suite the very week it was added. This script is itself a CI step, so the guard here
// can never silently drift out of the pipeline the way a standalone checker could.
const ciWiring = (() => {
  try {
    return readdirSync(path.join(ROOT, '.github', 'workflows'))
      .filter(name => name.endsWith('.yml') || name.endsWith('.yaml'))
      .map(name => readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8'))
      .join('\n')
      .split(path.sep).join('/') // suites() spells paths with backslashes on Windows; workflows use forward slashes
  } catch {
    return null // no workflows to check: not this script's place to report a missing directory
  }
})()
if (ciWiring !== null) {
  const testFiles = readdirSync(path.join(ROOT, 'tests'))
    .filter(name => name.endsWith('.mjs') || name.endsWith('.js'))
    .map(name => 'tests/' + name)
  for (const file of testFiles) {
    // node tests/xray_test.mjs | node tests/xray_test.mjs arg | ./tests/... : the step must *run* the file.
    // A file mentioned only inside a `node --check` loop does not count — parsing is not executing.
    const executed = new RegExp(`node[^\\n]*\\b${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(ciWiring)
    if (!executed) problems.push(`${file} exists on disk but no CI step executes it (the syntax-check wildcard only parses files)`)
  }
}

// Any "<n> checks" in prose must equal either the runner's check count or the suite's assertion count.
// Two allowed values, both measured. Everything else is a stale number.
const CLAIM = /(\d{1,4})\s+(?:offline\s+|conformance\s+)?checks/gi
// README.zh-CN.md is in the list because it is not a translation footnote: it is the first thing a
// Chinese-speaking operator reads, and it carries the same counts. Excluding it is how a second copy of
// every number drifts out of agreement with the first.
const DOCS = ['README.md', 'README.zh-CN.md', 'DISCLAIMER.md', 'docs/findings.md']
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

// The repository description ("About") is a claim like any other, and it lives on the server: the file-based
// counters here never saw it, which is how a description outlived the number it described by several releases.
// Opt in with --remote (needs network, so it must not be part of the offline default) and CI runs it as its
// own step. Numbers written as words count too: "Fifteen conformance checks" is a claim.
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 }
const asNumber = token => (/^\d+$/.test(token) ? Number(token) : WORDS[String(token).toLowerCase()])

if (process.argv.includes('--remote')) {
  try {
    // no-cache plus one retry: a control run once read a stale description right after it was changed and the
    // check passed a lie. Anything that validates a claim held on a server has to defeat the cache in front
    // of that server, or it is measuring a snapshot of the past.
    let repo = null
    let lastStatus = 0
    let lastBody = ''
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // CI runs this unauthenticated unless the workflow hands over its own token, and six matrix jobs from
      // shared runner IPs hit GitHub's rate limit: the call then answers 403 with an error body that has no
      // description field, which previously surfaced as the misleading "got none".
      const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? ''
      const response = await fetch(`https://api.github.com/repos/foxsave1015/model-x-ray?cb=${Date.now()}`, {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'model-x-ray',
          'cache-control': 'no-cache',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(15_000),
      })
      lastStatus = response.status
      lastBody = await response.text()
      try { repo = JSON.parse(lastBody) } catch { repo = null }
      if (response.ok && String(repo?.description ?? '')) break
      if ([403, 429, 500, 502, 503].includes(response.status)) await new Promise(resolve => setTimeout(resolve, 3000 * (attempt + 1)))
    }
    const description = String(repo?.description ?? '')
    if (!description) {
      problems.push(`--remote could not read the repository description (http ${lastStatus}): ${(lastBody || '').slice(0, 160)}`)
    }
    for (const match of description.matchAll(/(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+(?:conformance\s+)?checks/gi)) {
      const value = asNumber(match[1])
      if (value !== CHECKS.length) problems.push(`the repository description claims ${match[1]} checks; the runner defines ${CHECKS.length}`)
    }
    for (const match of description.matchAll(/(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+planted\s+mock\s+defects/gi)) {
      const value = asNumber(match[1])
      const profiles = (await import('../xray/mock-server.mjs')).PROFILE_LIST.length - 1
      if (value !== profiles) problems.push(`the repository description claims ${match[1]} planted mock defects; the mock catalogue has ${profiles}`)
    }
    if (/(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+mock profiles/gi.test(description)) {
      const match = description.match(/(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+mock profiles/i)
      const profiles = (await import('../xray/mock-server.mjs')).PROFILE_LIST.length
      const value = asNumber(match[1])
      if (value !== profiles) problems.push(`the repository description claims ${match[1]} mock profiles; the mock catalogue defines ${profiles}`)
    }
    console.log(`remote: description claims checked against ${CHECKS.length} checks`)
  } catch (error) {
    problems.push(`--remote could not read the repository description: ${error.message}`)
  }
}

if (problems.length) {
  console.log('\nCOUNT CHECK FAILED')
  for (const p of problems) console.log(' - ' + p)
  console.log('\nfix the document, do not edit this script to forgive it.')
  process.exit(1)
}
console.log(`every quoted count matches the measured ${CHECKS.length} checks / ${suiteChecks} assertions`)
