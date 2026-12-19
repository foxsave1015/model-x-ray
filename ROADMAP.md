# Roadmap

What this tool is for, in one line: when an endpoint charges you for something it never delivered, you
should be able to *show* it, not argue about it.

## Now

v0.6.1 adds `billing-output-parity` — the other half of the two-books trick. `billing-path-parity` (0.6.0)
reconciles what goes in: one prompt, two transports, two `prompt_tokens` = two books. The new check
reconciles what comes out: the same visible answer billed different `completion_tokens` down each road,
proven by the `paths-split-completion` profile. The subtler half is restraint: when the two roads answer
*different text* (the `stream-answers-differently` profile), the check reports unknown instead of failing —
a sampler changing its mind is not an accounting crime, and an audit that cries fraud at honest variety
gets ignored, which is worse than not existing.

On top of v0.5.x: `stream-usage-plausible` (the final SSE usage chunk audited against
the characters that actually streamed, proven by the `stream-pads-usage` profile) and `cache-ttl-replay`
(identical-then-fresh answers with identical usage — a replay cache with a TTL, the shape
`temperature-honoured` cannot see — proven by the per-request-keyed `cached-ttl` profile). 32 checks,
28 mock profiles, 101 assertions, all green on the counter, and 30 mutants all killed in the
mutation layer (`npm run test:mutation`, wired into CI as its own job).
- npm is the boring blocker: `npm publish` for 0.2.2 died on `ENEEDAUTH` and stays dead until the account
  owner puts a token somewhere I am allowed to use it. Not a code problem.

## Next

- ~~**Stream-side usage parity.**~~ Done in this branch: relays that stream a padded final usage chunk now
  get their own check and their own planted profile.
- ~~**A cache with a TTL.**~~ Done: `cache-ttl-replay` catches the answers-fresh-after-a-window shape that
  six-in-a-row checks walk past.
- ~~**Two books per transport.**~~ Done in 0.6.0: `billing-path-parity` sends one prompt down both roads
  and compares the two `prompt_tokens`. It exists because a padded-but-internally-consistent bill passes
  every single-path audit; the split only shows when you cross-read them.
- ~~**The output-side book.**~~ Done in 0.6.1: `billing-output-parity` compares `completion_tokens` for
  the same answer text, and defers when the text diverges.
- **Findings under the new count.** The history section of `docs/findings.md` is all 15-check and 25-check
  rows. The local engine that produced them is offline by choice (the user pulled the local channel), so
  the honest row for 0.6.0 waits until an endpoint is pointed at it. Anyone running this against a real
  relay is exactly who should send the output.
- **More reports, more profiles.** Every check in here started as someone else's bug report. When new ones
  show up in the wild (index bugs are apparently seasonal), transcribe them as profiles first, checks second.
- **First real 8x split sighting vs. false-positive watch.** `billing-path-parity` hardcodes no ratio band:
  any difference is a fail. If honest hosts turn up with legitimately path-dependent accounting (some
  gateways count the SSE `role` delta differently), the check gets a documented tolerance — decided by a
  real report, not by guessing.

## Not doing

- Quality benchmarking. There are a hundred leaderboards; none of them care whether your relay truncated
  the system prompt.
- Asking the model which model it is. Answerable by prompt injection upstream, and a small model will
  happily name a big one. Every check keys off transport and arithmetic instead.
- Anything that needs a dependency. Copy-runnable next to an offline inference box is the whole feature.

## What changes this plan

A measured finding outranks everything written above. If a real run turns up a failure shape with no
profile, the profile jumps the queue.
