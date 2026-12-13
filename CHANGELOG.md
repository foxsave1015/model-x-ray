# Changelog

All notable changes.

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

