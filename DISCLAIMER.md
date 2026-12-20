# Disclaimer

**Experimental diagnostic tooling. Not a certification, not a security scanner, and not a quality benchmark.**

## What it is

`model-x-ray` sends a fixed set of requests to an OpenAI-compatible endpoint you point it at, and reports where
that endpoint's behaviour diverges from what agent frameworks assume. It is written to be run against your own
servers and against local inference hosts.

## What it does not do

- It does not tell you whether a model is good, safe, or suitable. A server can pass every check here and still
  produce garbage.
- It does not prove compatibility for your workload. 34 checks cover the shapes that break most often, not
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

## The reseller probes: what they can and cannot show

`response-echoes-model`, `model-names-diverge`, `system-role-honoured`, `needle-recall-exact`,
`usage-plausible`, `completion-plausible`, `stream-usage-plausible`, `temperature-honoured`,
`cache-ttl-replay`, `billing-path-parity`, `billing-output-parity`, `reasoning-effort-billed` and
`stream-replay-detected` look at the transport and the arithmetic,
not at the weights. A pass means none of the thirteen cheap forms of cheating were observable in this run; it
does not certify that the endpoint serves the model it claims. A fail on `model-names-diverge` means two ids with distinct product names answered with
byte-identical content *and* identical usage - strong evidence of one backend behind two names, still not
proof of which backend. A dated snapshot or preview suffix on the same base name is read as an alias
family and reported unknown instead. `billing-path-parity` tolerates a prompt-side drift of at most two
tokens between transports (some gateways count the SSE role delta on one road); the drift is always shown
in the evidence, and the output side has no tolerance at all.

`needle-recall-exact` and `context-cliff-measured` measure degradation against a stated window. The model
itself can fail to copy a code it was shown, especially at the far end of a long context, so a failure is a
question to ask the provider, not a verdict of fraud. `usage-plausible` uses a deliberately loose band
(0.15-2 tokens per character) chosen so that only absurd padding trips it; a legitimate tokenizer can sit near
either edge for unusual scripts, and the evidence line shows the ratio so you can judge it yourself.
`completion-plausible` keeps the same spirit on the output side (a ceiling of two tokens per visible character,
never below 16) — but its band scales with the answer, so a modest hidden pad hides inside it;
`reasoning-effort-billed` asks the same question twice with `reasoning_effort=none` and compares, which is a
differential the band cannot fake. An exotic tokenizer could still move both counts, so the evidence line
carries them. `temperature-honoured` fails only on six identical answers at temperature 1.8; a relay that
drops the knob but samples honestly still passes. `stream-replay-detected` is the streaming twin with two
draws: identical prose is not convicted — the probe demands a six-digit number, and anything else reports
unknown rather than guessing.

We do not ask the model which model it is and do not report the answer. Small models name big ones when
asked, and the question is answerable by a prompt injected upstream.

## Known gaps, stated rather than hidden

- A model that refuses to emit a tool call produces `unknown`, not `pass`. The check cannot distinguish "the
  server does not support tool streaming" from "the model chose not to call" without a cooperating model.
- `response_format` behaviour differs between hosts that implement it, hosts that ignore it silently, and hosts
  that reject the request outright. The check reports all three honestly; it does not decide which is correct.
- Reasoning-model fields (`reasoning_content` and friends) are not standardised at all. The check observes
  whether an answer survives, which is the part that matters to a harness, not whether the field name is right.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND. You are responsible for the endpoints you
choose to probe and for the consequences of that traffic.
