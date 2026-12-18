# Roadmap

What this tool is for, in one line: when an endpoint charges you for something it never delivered, you
should be able to *show* it, not argue about it.

## Now

- Branch `docs/reseller-first` carries the reseller-first README rewrite plus the two billing probes that
  landed on it (`completion-plausible`, `temperature-honoured`). 27 checks, 22 mock profiles, 75 assertions,
  all green on the counter. Awaiting network to push and open as a PR; nothing here merges to main outside a
  PR because main is protected.
- npm is the boring blocker: `npm publish` for 0.2.2 died on `ENEEDAUTH` and stays dead until the account
  owner puts a token somewhere I am allowed to use it. Not a code problem.

## Next

- **Stream-side usage parity.** `completion-plausible` only reads the non-streaming shape. Plenty of relays
  stream `usage` in a final SSE chunk that disagrees with the tokens that actually arrived — same con,
  different road. The mock needs a streaming profile for it before the check gets written.
- **A cache with a TTL.** `cached-replay` mocks the crude version (identical forever). The realistic
  version answers fresh, then replays for N seconds. One probe can catch that too: same prompt twice in
  a row at high temperature, identical answer *and* identical usage is a different story than six in a row.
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
