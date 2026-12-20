# Changelog

All notable changes.

## [0.7.1] - 2026-12-20

### Changed
- `billing-path-parity` no longer convicts a one- or two-token prompt-side tick. Some gateways count the
  SSE `role` delta on one road only — that accounting is honest, and the roadmap had been waiting for a
  report before deciding a tolerance. An audit pass named exactly this false-positive shape; the ceiling
  is two tokens, the drift is always shown in the evidence (`unknown`, never a silent pass), and anything
  past it still fails. The output side keeps zero tolerance: the same visible answer cannot honestly carry
  two completion bills, which is what `paths-split-completion` plants (+1) and still catches.
- `model-names-diverge` reads the id family before calling a swap. A dated snapshot or preview suffix on
  the same base name (`gpt-4o` vs `gpt-4o-2024-08-06`) is a legitimate alias for one backend; identical
  answers there are now `unknown` with the family named in the evidence. Distinct product names —
  including size suffixes like `mini` — stay convictable.

### Added
- Three restraint profiles: `paths-tick-billing` (the stream bills one prompt token more, nothing fails),
  `alias-snapshot-backend` (the second listed id is a dated snapshot, nothing fails) and
  `alias-preview-backend` (a `-preview` tag on the same base — the alias rule covers preview tags, not just
  dates). Seven new mutants cover the tolerance ceiling, the tick disclosure, the alias guard, the
  preview suffix and the profiles; all killed.

### Notes
- Counts moved 116→125 assertions, 31→34 profiles, 43→50 mutants; checks stay 34. The trigger was an
  external audit that named both false-positive shapes — no live relay measurement sits behind the
  tolerance yet, so it is a ceiling chosen from the reported mechanism, not from a sighting.

## [0.7.0] - 2026-12-19

### Added
- `reasoning-effort-billed`: asks one fixed question twice, once plain and once with
  `reasoning_effort=none`. Same visible words, materially more `completion_tokens` on the plain call —
  that difference is a hidden chain of thought you are billed for unless you switch it off yourself.
  The per-answer band in `completion-plausible` scales with the answer, so a modest pad hides inside
  it; a differential cannot hide. `hidden-reasoning-billed` proves the catch (216 vs 54 for the same
  108 characters), and `effort-answers-differently` proves the restraint: an honest endpoint that
  answers shorter with reasoning off gets unknown, not an accusation.
- `stream-replay-detected`: two streaming draws of a random six-digit number at temperature 1.8.
  Identical digits twice is a recording billed as a live generation. The JSON road can be completely
  honest at the same time — `stream-cached-replay` plants the con on SSE only, and the JSON-side
  checks stay green on it. The probe demands a number and reports unknown on prose, because two
  identical "你好,世界" greetings are not evidence of anything.
- Thirteen new mutants (30→43): verdict branches deleted, thresholds loosened past the planted pad,
  guards removed, the second draw dropped, and four mock-side flips that un-plant each new con or
  break the honest-variety control. All killed.

### Notes
- Counts moved 32→34 checks, 28→31 profiles, 101→116 assertions, 30→43 mutants — recounted by the
  counter, not remembered. Two stale spots from 0.6.1 fixed while in there: DISCLAIMER's probe list
  had never gained `billing-output-parity`, and the package description still said eleven reseller
  probes. The CI comment claimed an 18-cell matrix; it is six cells.

## [0.6.1] - 2026-12-19

### Added
- `billing-output-parity`: the output-side half of the two-books trick. Same prompt down both roads, and
  when the visible answer text matches, the two `completion_tokens` must too — one generation cannot have
  two output bills. The check where it earns its keep is the one it *doesn't* fire: when the two roads
  answered differently (`stream-answers-differently`, plain sampler variety), it reports `unknown` rather
  than failing. An audit that cries fraud at honest answers gets ignored, and an ignored audit helps
  nobody. Proven by `paths-split-completion`, which keeps the answer identical and pads only the
  streaming completion count by one.
- The mock's streaming road now derives its answer text and completion count from one place, so the
  default stream reconciles against the JSON road without either side hardcoding the other's number.
  `stream-pads-usage` was scoped to its own probe prompt, which it always should have been — otherwise
  the pad it plants leaks into the parity checks and one profile reddens two checks.

### Notes
- Counts moved 31→32 checks, 26→28 profiles, 93→101 assertions, 26→30 mutants. One of the new mutants
  deletes the sampling guard and is killed by the suite noticing the honest-variety profile suddenly
  fails: the check's restraint is tested, not just its suspicion.

## [0.6.0] - 2026-12-19

### Added
- `billing-path-parity`: sends one prompt down the JSON road and the same prompt down the SSE road and
  compares the two `prompt_tokens`. A tokenizer cannot produce two counts for one string, so a split is
  two books — and relays running two books is exactly the shape that bills the road you audit less.
  Proven by the `paths-split-billing` mock profile, which answers both paths honestly except for the
  streaming prompt count, inflated 8x.
- The streaming path of the mock now computes its `prompt_tokens` the same way the JSON path does
  (previously a hardcoded 11, which happened to reconcile against a `hi` prompt and would have hidden
  any drift between the roads). `inflates-usage` pads on both roads so it stays a single-defect profile;
  `stream-pads-usage` keeps padding only the completion side.
- Three new suite assertions: the parity check turns red exactly on `paths-split-billing`, and degrades
  to `unknown` on `no-usage` (nothing to reconcile) and `abort-mid-stream` (no final usage chunk to
  compare). Five new mutants cover them, including one that un-plants the split itself.

### Notes
- Counts moved 30→31 checks, 25→26 profiles, 88→93 assertions, 21→26 mutants. README reseller section
  went from "Seven of the checks" to ten; the two checks the table had been silently missing
  (`stream-usage-plausible`, `cache-ttl-replay`) are now listed too — they shipped in 0.5.x but the
  table never caught up.

## [0.5.1] - 2026-12-19

### Added
- `scripts/mutation-test.mjs`: 21 semantic flips applied one at a time against a scratch copy of the repo —
  thresholds moved, guards deleted, verdict branches inverted, mock-profile defects un-planted. The suite
  must turn red for every one of them; a mutant that survives is a check that cannot detect what it claims
  to. Wired into CI as its own job (single runner: flipping the same mutants 18 ways across the OS matrix
  buys nothing), and into `npm run test:mutation`.
- Four unknown-path assertions in the suite (`stream-usage-plausible` on no-done/no-usage,
  `temperature-honoured` on swallowed-reasoning, `cache-ttl-replay` deferring on cached-replay). These are
  not decoration: the first mutation run left four mutants alive precisely on those paths, so the tests
  grew instead of the mutant list shrinking.

### Notes
- The cliff evidence assertion was tightened from "names the sizes that broke" to "names the mid-step that
  broke" — a mutant that skipped the middle probe step used to pass while still printing plausible numbers.

## [0.5.0] - 2026-12-19

### Added
- `stream-usage-plausible`: the same audit `completion-plausible` runs on a normal response, now applied to
  the final SSE `usage` chunk. Plenty of relays stream an honest answer and then bill a padded token count
  in the chunk that closes the stream — same con, different road, and the old check could not see it because
  it only read the non-streaming shape. Mock profile `stream-pads-usage` proves it.
- `cache-ttl-replay`: six identical answers forever is `cached-replay`'s crude bug; the realistic one answers
  fresh *after a window*. A burst of six identical replies that goes fresh partway through, with usage
  identical across the frozen stretch, is a replay cache with a TTL masquerading as sampling. The probe
  deliberately phrases itself differently from `temperature-honoured` — a cache keys on the request text, and
  two checks sharing one probe sentence share one cache window. Mock profile `cached-ttl` keys its replay
  per request so each probe gets its own honest count.

## [0.4.0] - 2026-12-19

### Added
- `truncation-signal`: ask for `max_tokens=1` and require `finish_reason=length`. Measured on the local engine:
  an empty message plus `length` - the honest shape. A host that returns a truncated reply marked `stop` hides
  the cut from every layer above the transport, and the agent then parses half a JSON object, closes a tool call
  early, or trusts a sentence that ends mid-word. This is the cheapest of the reseller tells to miss, because the
  answer looks complete.

### Notes
- A draft check (`reasoning-usage-disclosed`) was dropped rather than shipped: `completion-plausible` from 0.3.0
  already catches hidden chain of thought being billed, by bounding the billed output against the visible answer
  instead of demanding a `reasoning_tokens` field. Two probes for one symptom is how a check suite becomes noise.
- The conforming control now reports `length` when capped, so the new check has been shown able to pass, not
  only to fire. Conversely `ignores-max-tokens` now reddens two checks (`max-tokens-respected` and
  `truncation-signal`) because a server that ignores the cap also mislabels the truncated reply as complete.

## [0.3.0] - 2026-12-18

### Added
- Two probes on the output side of the billing story: `completion-plausible` (six characters of answer
  cannot honestly cost three hundred tokens — the invisible chain-of-thought shape relays get accused of)
  and `temperature-honoured` (six identical answers at temperature 1.8 is a replay log, not a sampler, and
  each of the six got billed). Output tokens cost several times what prompt tokens cost, so padding the
  answer count is the dearer con of the two.
- Mock profiles `pads-completion-tokens` and `cached-replay` to prove each new check fails exactly once
  where it should; the control now answers the sampling probe with a fresh draw per call, because a control
  that cannot pass its own check proves nothing.

### Notes
- The two AstrBot entries in the report list were checked against 4.29.4 source and the confirmation is
  written into the README and findings: failed tools fed back as error text, malformed arguments swallowed
  into `{}` with their own inline issue citations. A harness absorbing a broken transport, in the vendor's
  own code.
- 27 checks, 22 profiles, 75 suite assertions — recounted by the counter, not remembered. The 2026-12-12
  row in findings moved to the history section under its 19/25 label rather than being rescaled.

## [0.2.2] - 2026-12-13

### Changed
- README rewritten to lead with the reseller story. The 中转站 checks were buried past the midpoint of the
  page while they are the reason most people would actually run this tool. New opening shows a measured
  one-backend-many-names catch from the mock catalogue.
- Two stale numbers fixed while I was in there: the README still said fourteen profiles and nineteen checks
  (measured: 20 and 25). Same in DISCLAIMER and CONTRIBUTING.
- `core.mjs` got the `#!/usr/bin/env node` line it has been missing since the `bin` field existed —
  `npx model-x-ray` is broken on Linux/macOS without it.
- package.json: publishConfig pinned to registry.npmjs.org (this machine's npmrc points at a mirror; the
  package belongs on the real registry), description rewritten around the reseller angle, keywords gained
  `reseller` and `model-relay`.

## [0.2.1] - 2026-12-13

### Added
- `scripts/count-checks.mjs --remote` validates the **repository description** (the About text on GitHub)
  against the same measurements the files are held to, and CI runs it. A reviewer caught that
  `qq-bridge-toolkit` advertised a check count several releases out of date: every counter in every
  repository here reads files inside the tree, and the description is not a file in the tree.
- The fetch defeats caching (`no-cache`, a cache-busting parameter, one retry). The first control run read a
  stale description straight after a change and passed a lie, which is the same class of failure as trusting
  a tool's own success echo.

### Notes
- Word-form claims are checked too ("fifteen conformance checks"), because that is how the stale text was
  actually written.

