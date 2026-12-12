# model-x-ray

Point it at any OpenAI-compatible endpoint and it answers a question nobody else answers: **does this server
actually behave the way an agent harness assumes?**

Not a connectivity test. Not a quality benchmark. It checks the wire shape that agent frameworks silently
depend on — how streamed `tool_calls` are indexed and merged, whether `tool_choice` is honoured, whether a
tool round-trip is accepted, whether `json_schema` produces JSON, whether reasoning text is separable from
the answer, whether `usage` exists, and whether an error is reported as an error.

```sh
node xray/core.mjs --base-url http://127.0.0.1:8080/v1 --model your-model-id
```

```
qwen3.8-flash-next-custom-iq3-s @ http://127.0.0.1:8080/v1
---------------------------  status   check
models-list                  pass
chat-basic                   pass
stream-deltas                pass
toolcall-index-contiguous    pass
toolcall-args-parse          unknown
toolcall-no-content-leak     pass
parallel-tool-calls          fail
tool-choice-required         pass
tool-choice-none             pass
tool-roundtrip               pass
response-format-json-schema  pass
reasoning-separable          pass
usage-counts                 pass
error-semantics              fail
long-context-behaviour       pass
unknown-field-tolerance      pass
image-part-accepted          fail
max-tokens-respected         pass
stream-abort-visible         pass
response-echoes-model        pass
model-names-diverge          unknown
system-role-honoured         pass
needle-recall-exact          pass
usage-plausible              pass
context-cliff-measured       unknown
```

That run is from this repository's own machine. Three of the failures are reasons the project exists:

> `error-semantics: http 200 and a fabricated answer for a model that cannot exist`
> `image-part-accepted: http 400 on a multimodal content array`
> `parallel-tool-calls: only one call came back`

Ask that server for `definitely-not-a-model` and it replies cheerfully. Every harness, proxy and SDK between
you and the model then reports success while talking to something you did not choose: a typo in a config file
does not fail, it silently changes which model answers. The same host rejects multimodal content arrays, so a
vision route pointed at it does not degrade gracefully - it errors at a distance. And it accepts
`parallel_tool_calls` then answers with a single call, so one of two intended actions disappears with no error
anywhere. None of those three are visible in normal use.

> Experimental diagnostic tooling. Read [DISCLAIMER.md](DISCLAIMER.md).

[![CI](https://github.com/foxsave1015/model-x-ray/actions/workflows/ci.yml/badge.svg)](https://github.com/foxsave1015/model-x-ray/actions/workflows/ci.yml)

## Why this layer is unmeasured

Benchmarks (BFCL and friends) score whether a model answers well. Gateways (new-api, LiteLLM) check whether a
channel is reachable and has balance. Server projects fix their own parsers in isolation. The gap in between —
*the same documented API producing incompatible behaviour across hosts* — shows up in user reports instead:

- a gateway that numbered `tool_calls[].index` starting at **1**, so every tool call failed with an opaque
  "unknown error" (apache/maka PR #1971)
- tool arguments leaking into `message.content` because the chat template emitted the call as text (MinimaxM2.7
  fixed-template report: "这些失败不报错,模型只是生成 harness 解析不了的畸形输出")
- a tool-call regression that users chased across versions for ten months (AstrBot #4585)
- a plugin whose failed tool call left the message queue blocked forever (AstrBot #11040)
- streaming hosts that never send `data: [DONE]`, so a client waits for a terminator that does not exist

None of these are model-quality problems. All of them are invisible until an agent stops working.

## The checks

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

Each result carries `evidence` (the number or short quote that decided it) and, on failure, a one-line note
about what breaks downstream. Exit code is 0 / 1 / 2 (all pass / something failed / usage or unreachable),
so it drops into CI as a gate.

`unknown` is a first-class status: it means the server did not exercise the path, not that it passed. A model
that refuses to call a tool is not conformant and not broken — it is untested, and pretending otherwise is how
these tools end up lying.

## Testing a reseller (中转站)

A relay that renames your model, maps ten product names onto one cheap backend, drops your system prompt to
save tokens, truncates the context it advertises, or pads the token counts you pay for will answer perfectly
and still be cheating. Five of the checks exist for that case and nothing else:

| check | what it proves |
|---|---|
| `response-echoes-model` | the `model` field in the response is the model you asked for |
| `model-names-diverge` | two advertised ids are not one backend answering identically under two names |
| `system-role-honoured` | a canary instruction placed in the system message survives the transport |
| `needle-recall-exact` | a unique code buried mid-prompt comes back verbatim |
| `usage-plausible` | reported `prompt_tokens` sit in a sane band for the prompt actually sent |

Plus one that needs you to state the claim: `--claim-context 32768` walks the recall probe up through that
window and reports the size where the needle stops coming back.

What these deliberately do **not** do: ask the model what model it is. Self-reported identity is not evidence -
a small model will name a big one when asked, and a correct answer tells you nothing about the weights. Every
check above keys off the transport and the arithmetic instead, and `unknown` is reported when a comparison is
not available (one model id listed, no claimed window) rather than guessing.

The canary check is the one that surprises people: a mid-layer that strips the `system` role is invisible in
normal use, and it silently disables every persona, format instruction and safety rule above it.

## Proving the checker proves anything

`xray/mock-server.mjs` ships fourteen profiles: one conforming control and thirteen planted failure modes,
each copied from a real report. The suite asserts that the control passes all nineteen checks, that every bad
profile turns
**exactly** its own check red with a message naming the defect, and that the other checks stay green — because
a detector that turns everything red detects nothing.

```sh
node tests/xray_test.mjs
```

## The matrix

`node xray/matrix.mjs --base-url … --model …` appends a dated run to `docs/findings.md`, keeping the number of checks in force with the result so rows stay comparable, and
"this host + this model" results accumulate instead of evaporating in an issue thread. The file records what
was measured on which date against which endpoint, and marks unverified entries as unverified.

## Scope and honesty

- This tool cannot tell you whether a model is good. It tells you whether the transport behaves.
- A check that requires the model to cooperate (emit a tool call) reports `unknown` when the model declines.
  Wording a prompt so every model calls a tool is not a fix; it is a different measurement.
- Nothing here probes third-party paid services without your explicit base URL and key, and no API key is
  ever printed or stored.
- The local-model matrix takes real GPU time on someone's machine; entries state when and against what they
  were measured, because a matrix that is not dated is a rumour.

## Requirements

Node 18 or newer. No dependencies at all — `fetch`, `http`, and the standard library only, so it can run on an
air-gapped inference box next to the model it is testing.

## License

MIT.
