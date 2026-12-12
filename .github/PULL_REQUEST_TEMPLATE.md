## Which check changed, and why

## Proof the checker still bites
Every new or modified check needs a planted profile in `xray/mock-server.mjs` that turns **only** that check
red, plus the assertion in `tests/xray_test.mjs`. A check with no mock is a check nobody verified.

    node tests/xray_test.mjs
    node scripts/count-checks.mjs

Paste both outputs. If totals moved, the documents must move with them — `count-checks` fails the build
otherwise.

## Specificity
The suite asserts that a planted defect trips exactly one check. If your change makes two go red, say why
that is correct rather than loosening the assertion.
