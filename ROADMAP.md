# Roadmap

What this tool is for, in one line: when an endpoint charges you for something it never delivered, you
should be able to *show* it, not argue about it.

## Now

v0.7.0 goes after the two cons that survive a single-path audit. `reasoning-effort-billed` asks the
same question with and without `reasoning_effort=none`: identical words billed materially more on the
plain call is a hidden chain of thought, and the differential sees pads the per-answer band waves
through (`hidden-reasoning-billed`: 216 vs 54 tokens for the same 108 characters). `stream-replay-detected`
draws a random six-digit number twice over SSE: identical digits twice is a recording billed per call,
and `stream-cached-replay` plants it on the streaming road only — the JSON checks stay green on the
same profile, which is the point. Restraint is tested as hard as suspicion: honest variety gets
unknown (`effort-answers-differently`), prose answers are not convicted as replay.

v0.7.1 is the restraint patch an external audit asked for: the parity check surfaces a one-or-two-token
prompt-side tick as unknown instead of convicting it, and `model-names-diverge` reads a dated-snapshot
alias family before calling a swap. Three honest-behaviour profiles pin the stand-downs, one per shape.

The 0.6.x pair is still underneath: `billing-path-parity` and `billing-output-parity` cross-read the
two transports, deferring when the roads answer different text. 34 checks, 34 mock profiles,
125 assertions, all green on the counter, and 50 mutants all killed in the mutation layer
(`npm run test:mutation`, wired into CI as its own job).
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
- ~~**Hidden reasoning you pay for.**~~ Done in 0.7.0: `reasoning-effort-billed` compares the same words
  with effort on and off. The band alone could not see a modest pad; the differential can.
- ~~**A replay on one road only.**~~ Done in 0.7.0: `stream-replay-detected` draws twice over SSE while
  the JSON-side checks watch their own road. Two checks, two roads, no shared verdict.
- **Findings under the new count.** The history section of `docs/findings.md` is all 15-check and 25-check
  rows. The local engine that produced them is offline by choice (the user pulled the local channel), so
  the honest row for 0.6.0 waits until an endpoint is pointed at it. Anyone running this against a real
  relay is exactly who should send the output.
- **More reports, more profiles.** Every check in here started as someone else's bug report. When new ones
  show up in the wild (index bugs are apparently seasonal), transcribe them as profiles first, checks second.
- ~~**First real 8x split sighting vs. false-positive watch.**~~ Settled in 0.7.1, with a caveat: the trigger
  was an audit naming the false-positive shape, not a live relay sighting. The tolerance is a two-token
  ceiling on the prompt side only, chosen from the reported mechanism (SSE role-delta accounting); the
  output side stays at zero. A real run that disagrees with the ceiling reopens this.
- **Alias mappings beyond the suffix shape.** `model-names-diverge` reads dated-snapshot and preview
  suffixes as one family. Vendor-prefixed aliases (`vendor/model` vs `model`) are not recognised yet —
  deliberately, until a report shows the shape; widening the family rule by guessing is how honestly
  distinct models get waved through.

## Not doing

- Quality benchmarking. There are a hundred leaderboards; none of them care whether your relay truncated
  the system prompt.
- Asking the model which model it is. Answerable by prompt injection upstream, and a small model will
  happily name a big one. Every check keys off transport and arithmetic instead.
- Anything that needs a dependency. Copy-runnable next to an offline inference box is the whole feature.

## What changes this plan

A measured finding outranks everything written above. If a real run turns up a failure shape with no
profile, the profile jumps the queue.
