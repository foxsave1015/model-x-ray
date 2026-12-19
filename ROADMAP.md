# Roadmap

What this tool is for, in one line: when an endpoint charges you for something it never delivered, you
should be able to *show* it, not argue about it.

## Now

v0.5.0 is merged and released (PR #9): `stream-usage-plausible` (the final SSE usage chunk audited against
the characters that actually streamed, proven by the `stream-pads-usage` profile) and `cache-ttl-replay`
(identical-then-fresh answers with identical usage — a replay cache with a TTL, the shape
`temperature-honoured` cannot see — proven by the per-request-keyed `cached-ttl` profile). 30 checks,
25 mock profiles, 88 assertions, all green on the counter. The suite got a mutation layer after that:
`scripts/mutation-test.mjs` flips 21 real behaviours in the checker and the mock catalogue one at a time —
every flip must turn an assertion red, and four unknown-path assertions were added precisely because
mutants survived without them. `npm run test:mutation`, wired into CI as its own job.
- npm is the boring blocker: `npm publish` for 0.2.2 died on `ENEEDAUTH` and stays dead until the account
  owner puts a token somewhere I am allowed to use it. Not a code problem.

## Next

- ~~**Stream-side usage parity.**~~ Done in this branch: relays that stream a padded final usage chunk now
  get their own check and their own planted profile.
- ~~**A cache with a TTL.**~~ Done: `cache-ttl-replay` catches the answers-fresh-after-a-window shape that
  six-in-a-row checks walk past.
- **Findings under the new count.** The history section of `docs/findings.md` is all 15-check and 25-check
  rows. The local engine went offline before a 27-check run. First thing after it comes back: one real run,
  one honest row.
- **More reports, more profiles.** Every check in here started as someone else's bug report. When new ones
  show up in the wild (index bugs are apparently seasonal), transcribe them as profiles first, checks second.

## Not doing

- Quality benchmarking. There are a hundred leaderboards; none of them care whether your relay truncated
  the system prompt.
- Asking the model which model it is. Answerable by prompt injection upstream, and a small model will
  happily name a big one. Every check keys off transport and arithmetic instead.
- Anything that needs a dependency. Copy-runnable next to an offline inference box is the whole feature.

## What changes this plan

A measured finding outranks everything written above. If a real run turns up a failure shape with no
profile, the profile jumps the queue.
