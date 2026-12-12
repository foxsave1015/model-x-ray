# Disclaimer

**Experimental diagnostic tooling. Not a certification, not a security scanner, and not a quality benchmark.**

## What it is

`model-x-ray` sends a fixed set of requests to an OpenAI-compatible endpoint you point it at, and reports where
that endpoint's behaviour diverges from what agent frameworks assume. It is written to be run against your own
servers and against local inference hosts.

## What it does not do

- It does not tell you whether a model is good, safe, or suitable. A server can pass every check here and still
  produce garbage.
- It does not prove compatibility for your workload. Nineteen checks cover the shapes that break most often, not
  the whole surface of a rapidly moving, ambiguously specified API.
- It does not certify anyone else's software. A `fail` here means "this endpoint answered differently than the
  documented shape on this date, from this network". Servers change; re-run before repeating a finding.

## Running it against services

- **Only point it at endpoints you are allowed to test.** Your own machine and your own tenant are fine. A
  third-party API you do not own may have terms limiting automated probing, and each check is a real request
  that costs someone money.
- **Requests carry prompt text.** The checks send short synthetic prompts (`hi`, a long filler block, a
  tool-trigger sentence). They contain nothing of yours, but they are still traffic attributed to your key.
- **Keys are never printed or stored.** Pass a key via `--api-key-env` naming an environment variable; the
  report and matrix rows contain the base URL host and model id only. Never paste a key on a command line you
  intend to share — process listings and shell history leak it.
- `long-context-behaviour` deliberately sends a large prompt (~34k characters). On a metered API that is a
  measurable cost; run it knowingly.

## About the findings in `docs/findings.md`

Each row states the host, model, date, and the observed evidence. Rows marked `unverified` were reported by a
third party or measured once and not reproduced. The upstream bug reports cited in `README.md` are quoted as
reports, not as my measurements. If you repeat a finding elsewhere, say which version you tested: this layer
breaks and gets fixed constantly, which is exactly why the tool exists.

## Known gaps, stated rather than hidden

- A model that refuses to emit a tool call produces `unknown`, not `pass`. The check cannot distinguish "the
  server does not support tool streaming" from "the model chose not to call" without a cooperating model.
- `response_format` behaviour differs between hosts that implement it, hosts that ignore it silently, and hosts
  that reject the request outright. The check reports all three honestly; it does not decide which is correct.
- Reasoning-model fields (`reasoning_content` and friends) are not standardised at all. The check observes
  whether an answer survives, which is the part that matters to a harness, not whether the field name is right.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND. You are responsible for the endpoints you
choose to probe and for the consequences of that traffic.
