# Contributing

Three rules carry this repository; the rest is detail.

1. **A check must be shown failing.** Every check needs a mock profile that trips it and an assertion that the
   other checks stay green. A detector that turns everything red detects nothing, and a check that has only
   ever run against a conforming server is unproven.
2. **`unknown` is not `pass`.** If the model or host did not exercise the path, the result says so. Faking
   coverage is the failure mode this project exists to catch in other people's stacks.
3. **Numbers are measured.** `node scripts/count-checks.mjs` re-runs the suite and fails if any document
   quotes a different total. Do not edit the script to forgive a document; fix the document.

## Layout

```
xray/core.mjs        the runner and the nineteen checks
xray/mock-server.mjs planted failure modes, one per real report
xray/matrix.mjs      appending dated runs to docs/findings.md
tests/xray_test.mjs  control passes; each defect trips exactly one check
scripts/count-checks.mjs
```

No dependencies, and please keep it that way: the tool has to be copy-runnable next to an offline inference
box. Standard library only, Node 18+.

## Adding a check

Give it an id that reads as a claim (`toolcall-index-contiguous`, not `check4`). Its `evidence` must be
something a stranger can act on — a number, a quote, or a shape — not just the word "failed". Then add the
profile, the assertion, and a line in README's table.
