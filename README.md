# model-x-ray

A model reseller (中转站) can bill you as a flagship model, answer you from a cheap fine-tune wearing
its name, strip your system prompt to save tokens, truncate the context it advertises, pad the token
counts — and your chat will still feel completely normal. Nothing in the answers shows it.

Most of it shows on the wire. Point this at any OpenAI-compatible endpoint:

```sh
node xray/core.mjs --base-url https://your-relay.example/v1 --model the-id-you-bought
```

It asks the two questions that benchmarks and gateway health checks both skip:

- are you getting the model you paid for — fourteen probes written for reseller tricks
- does the endpoint behave the way an agent framework silently assumes — 20 more, on tool-call
  streaming, `tool_choice`, `json_schema`, reasoning separation, usage accounting and error semantics

Not a connectivity test. Not a quality benchmark. Zero dependencies, so it runs on an air-gapped
inference box next to the model it is testing. Exit code 0 / 1 / 2 (all pass / something failed /
unreachable), so it drops into CI as a gate.

> Experimental diagnostic tooling. Read [DISCLAIMER.md](DISCLAIMER.md).

[![CI](https://github.com/foxsave1015/model-x-ray/actions/workflows/ci.yml/badge.svg)](https://github.com/foxsave1015/model-x-ray/actions/workflows/ci.yml)

## A reseller, caught

One cheap backend wearing several model names is the classic shape. Here is a measured run against
this repository's own mock of it — `node xray/mock-server.mjs --profile one-backend-many-names`, then
point the x-ray at it. Every other answer came back fluent. The giveaway:

```
model-names-diverge          fail     two advertised model ids are not the same backend answering under two names

failures and unknowns:
  model-names-diverge: "mock-model" and "mock-model-pro" returned byte-identical content and identical usage  (the classic one-backend-many-names shape: same answer, same token accounting)
```

Two "different" models returned byte-identical content *and* identical token counts. No real model
pair does that.

## Testing a reseller (中转站)

A relay that renames your model, maps ten product names onto one backend, drops your system prompt to
save tokens, truncates the context it advertises, or pads the counts you pay for will answer
perfectly and still be cheating. Thirteen of the checks below exist for that case and nothing else; the
fourteenth needs you to state the claim being advertised:

| check | what it proves |
|---|---|
| `response-echoes-model` | the `model` field in the response is the model you asked for |
| `model-names-diverge` | two advertised ids are not one backend answering identically under two names |
| `system-role-honoured` | a canary instruction placed in the system message survives the transport |
| `needle-recall-exact` | a unique code buried mid-prompt comes back verbatim |
| `usage-plausible` | reported `prompt_tokens` sit in a sane band for the prompt actually sent |
| `completion-plausible` | reported `completion_tokens` fit the answer that arrived, not an unseen chain of thought |
| `stream-usage-plausible` | the same audit on the *streaming* usage chunk, which is a separate code path and can bill differently |
| `temperature-honoured` | six high-temperature calls are not six identical answers (a cached replay bills like a live model) |
| `cache-ttl-replay` | identical answers that go fresh after a window are a TTL cache being billed per call |
| `billing-path-parity` | one prompt is billed the same `prompt_tokens` whether it came back as JSON or as SSE — a one-or-two-token tick (some gateways count the SSE `role` delta on one road) is surfaced as unknown with both counts, anything past it is two books and at least one is invented |
| `billing-output-parity` | the same `completion_tokens` for the same visible answer on both roads; when the two roads answered *different* text it reports unknown instead of crying fraud — a sampler is allowed to change its mind |
| `reasoning-effort-billed` | identical words must not cost materially more without `reasoning_effort=none` — a hidden chain of thought the per-answer band alone cannot see |
| `stream-replay-detected` | two high-temperature streaming draws are not one recording; the SSE road can replay while the JSON road stays honest |
| `context-cliff-measured` | opt-in: `--claim-context 32768` walks the recall probe up through the advertised window and reports the size where the needle stops coming back |

What these deliberately do **not** do: ask the model what model it is. Self-reported identity is not
evidence — a small model will name a big one when asked, and a correct answer tells you nothing about
the weights. Every check above keys off the transport and the arithmetic instead, and `unknown` is
reported when a comparison is not available (one model id listed, no claimed window) rather than
guessing.

The canary check is the one that surprises people: a mid-layer that strips the `system` role is
invisible in normal use, and it silently disables every persona, format instruction and safety rule
above it.

Read [DISCLAIMER.md](DISCLAIMER.md) for what a pass does not prove. Short version: a pass means the
cheap forms of cheating were not observable in that run; a failed needle recall is a question to ask
the provider, not a verdict of fraud.

## The agent-shape checks

Frameworks depend on wire behaviour nobody specs: how streamed `tool_calls` are indexed and merged,
whether `tool_choice` is honoured, whether a tool round-trip is accepted, whether `json_schema`
produces JSON, whether reasoning text is separable from the answer, whether `usage` exists, and
whether an error is reported as an error.

| id | what it asks |
|---|---|
| `models-list` | `GET /models` yields usable ids |
| `chat-basic` | non-streaming returns string content and a `finish_reason` |
| `stream-deltas` | SSE carries `delta.content`, a terminal `finish_reason`, and the `[DONE]` sentinel |
| `toolcall-index-contiguous` | streamed `tool_calls[].index` starts at 0 and is contiguous |
| `toolcall-args-parse` | argument fragments reassemble into valid JSON |
| `toolcall-no-content-leak` | no argument text appears in `content` during a call |
| `parallel-tool-calls` | parallel calls all arrive, not just the first |
| `tool-choice-required` | `tool_choice=required` produces a call, not prose |
| `tool-choice-none` | `tool_choice=none` suppresses calls |
| `tool-roundtrip` | a `role=tool` message with `tool_call_id` is accepted and the turn continues |
| `response-format-json-schema` | `json_schema` returns parseable, schema-shaped JSON |
| `reasoning-separable` | reasoning is separable from the answer; `reasoning_effort=none` shortens it |
| `usage-counts` | `usage` exists on both paths and `total == prompt + completion` |
| `error-semantics` | an unknown model is an error, not a 200 with nothing — or a fabricated answer |
| `long-context-behaviour` | a long prompt is answered or rejected with a reason, never a silent empty |
| `unknown-field-tolerance` | an extra request field does not make the server reject the whole call |
| `image-part-accepted` | a `content` array with an `image_url` part is accepted by the transport |
| `max-tokens-respected` | `max_tokens` bounds the completion and the reported usage agrees |
| `stream-abort-visible` | a stream torn mid-flight is reported, not passed as a short answer |
| `truncation-signal` | a completion cut by `max_tokens` reports `finish_reason=length` |

Three failures measured on a real local endpoint are the reason this section exists:

> `error-semantics: http 200 and a fabricated answer for a model that cannot exist`
> `image-part-accepted: http 400 on a multimodal content array`
> `parallel-tool-calls: only one call came back`

Ask that server for a model that cannot exist and it replies cheerfully. Every harness, proxy and SDK
between you and the model then reports success while talking to something you did not choose — a typo
in a config file does not fail, it silently changes which model answers. None of those three are
visible in normal use.

Each result carries `evidence` (the number or short quote that decided it) and, on failure, a one-line
note about what breaks downstream.

`unknown` is a first-class status: it means the server did not exercise the path, not that it passed.
A model that refuses to call a tool is not conformant and not broken — it is untested, and pretending
otherwise is how these tools end up lying.

## Why this layer is unmeasured

Benchmarks (BFCL and friends) score whether a model answers well. Gateways (new-api, LiteLLM) check
whether a channel is reachable and has balance. Server projects fix their own parsers in isolation.
The gap in between — *the same documented API producing incompatible behaviour across hosts* — shows
up in user reports instead:

- a gateway that numbered `tool_calls[].index` starting at **1**, so every tool call failed with an
  opaque "unknown error" (apache/maka PR #1971)
- tool arguments leaking into `message.content` because the chat template emitted the call as text
  (MinimaxM2.7 fixed-template report: "这些失败不报错,模型只是生成 harness 解析不了的畸形输出")
- a tool-call regression that users chased across versions for ten months (AstrBot #4585)
- a plugin whose failed tool call left the message queue blocked forever (AstrBot #11040)
- streaming hosts that never send `data: [DONE]`, so a client waits for a terminator that does not exist

The AstrBot source confirms both of its rows, and shows what patching-around looks like from the inside.
In 4.29.4, a tool that throws is caught and fed back to the model as `error: <message>` so the loop keeps
turning — the shape #11040 demanded. And when `function.arguments` arrives as malformed JSON, the parser
logs an error and substitutes `{}` (their code cites #1454 and #1359 for exactly this class of transport
corruption). The conversation survives; the tool runs with empty arguments. That is a harness absorbing a
broken transport — the model was never told its arguments arrived truncated. A check like
`toolcall-args-parse` exists so you find out *before* a framework quietly papers over it.

None of these are model-quality problems. All of them are invisible until an agent stops working.

## Proving the checker proves anything

`xray/mock-server.mjs` ships 34 profiles: one conforming control, 28 planted failure modes and five
honest-behaviour controls the probes must not convict — the alias twins and the "different text on a
re-roll" variants mostly, the kind of thing audit feedback kept pointing at.
The suite asserts that the control passes all 33 always-on checks (34 minus the
opt-in context cliff), that every bad profile turns
**exactly** its own check red with a message naming the defect, and that the other checks stay green —
because a detector that turns everything red detects nothing.

```sh
node tests/xray_test.mjs
node scripts/mutation-test.mjs   # breaks the checker 50 ways, demands the suite notices
```

Green assertions alone do not prove a check can catch anything — they prove they pass today. The mutation
script takes real semantic flips (a threshold moved, a guard deleted, a mock profile's defect un-planted),
applies one at a time to a scratch copy, and fails if the suite stays green with the checker deliberately
broken. Four of the unknown-path assertions in the suite exist only because mutants survived without them.

## The matrix

`node xray/matrix.mjs --base-url … --model …` appends a dated run to `docs/findings.md`, keeping the
number of checks in force with the result so rows stay comparable, and "this host + this model"
results accumulate instead of evaporating in an issue thread. The file records what was measured on
which date against which endpoint, and marks unverified entries as unverified.

## Scope and honesty

- This tool cannot tell you whether a model is good. It tells you whether the transport behaves.
- A check that requires the model to cooperate (emit a tool call) reports `unknown` when the model
  declines. Wording a prompt so every model calls a tool is not a fix; it is a different measurement.
- Nothing here probes third-party paid services without your explicit base URL and key, and no API
  key is ever printed or stored.
- The local-model matrix takes real GPU time on someone's machine; entries state when and against what
  they were measured, because a matrix that is not dated is a rumour.

## Requirements

Node 18 or newer. No dependencies at all — `fetch`, `http`, and the standard library only.

## License

MIT.
