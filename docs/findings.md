# Findings

Measurements this repository has actually made, and the reports it is built around. A matrix row means
nothing without its date and endpoint, because the layer under test changes weekly.

## Measured runs

| date | host | model | clean | not clean |
|---|---|---|---|---|
| 2026-12-13 | 127.0.0.1:8080 | qwen3.8-flash-next-custom-iq3-s | 12/15 | toolcall-index-contiguous(unknown), parallel-tool-calls(unknown), error-semantics(fail) |

The row above is the local inference engine this author's own QQ bridge talks to, so the finding is not
hypothetical:

- **`error-semantics` failed.** A request naming `definitely-not-a-model` returned HTTP 200 with a plausible
  answer. For any harness: a misspelled model id does not fail, it silently changes what answers. Every agent
  framework pointed at this host inherits that.
- **`toolcall-index-contiguous` and `parallel-tool-calls` came back `unknown`, not `pass`.** The model did not
  emit a tool call for the probe, so those paths were never exercised. Calling that a pass is the exact fake
  green this project keeps getting burned by.

## Reports this tool is built around (not reproduced here)

Quoted as reports, because they are why the checks exist:

- a gateway emitting `tool_calls[].index` starting at 1, breaking every call downstream — apache/maka PR #1971
- tool arguments surfacing as message content from a chat template; the community note reads
  "这些失败不报错,模型只是生成 harness 解析不了的畸形输出" — MinimaxM2.7 fixed-template README
- a tool-call regression chased across releases for ten months — AstrBot #4585
- a failed plugin tool call leaving the message queue blocked forever — AstrBot #11040
- hosts that never send `data: [DONE]` — reported across Ollama-class deployments
- a popular runner described as unusable below 4 GB of RAM — openclaw PR #35484

Nothing above has been reproduced by this repository unless it appears in the table.
