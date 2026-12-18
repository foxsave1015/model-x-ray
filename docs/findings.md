# Findings

Measurements this repository has actually made, and the reports it is built around. A matrix row means
nothing without its date, its endpoint and the number of checks in force at the time, because the layer under
test changes weekly.

## Measured runs

| date | host | model | clean | not clean |
|---|---|---|---|---|

Nothing yet under the current check set. The local inference engine that produced every row in the history
section went offline before it could be re-measured, and a nineteen-clean run under the old check count is
not a run under the new one — pretending otherwise would put the same dishonest arithmetic this file exists
to avoid right back into the table.

## History: rows measured under smaller check sets

Earlier runs used fifteen or twenty-five checks and are kept here rather than rescaled, because comparing
12/15 with 15/19 with 19/25 would be arithmetic nobody can stand behind:

- 2026-12-12, 127.0.0.1:8080, qwen3.8-flash-next-custom-iq3-s — 19/25 clean; `parallel-tool-calls`,
  `error-semantics` and `image-part-accepted` failed, `toolcall-index-contiguous`, `model-names-diverge` and
  `context-cliff-measured` stayed unknown. That run is against the local inference engine this author's own
  QQ bridge talks to, so the findings are not hypothetical:
  - **`error-semantics` failed, twice, on two separate days.** A request naming `definitely-not-a-model`
    returns HTTP 200 with a plausible answer. For any harness: a misspelled model id does not fail, it
    silently changes what answers. `qq-bridge-toolkit` now probes `/models` at start-up because of this.
  - **`image-part-accepted` failed.** A message whose content is an array with an `image_url` part is
    rejected. The bridge's vision routing therefore cannot point at this host; a text-only host is not a
    vision host, and the transport says so plainly.
  - **`parallel-tool-calls` failed.** With `parallel_tool_calls` set, exactly one call came back. An agent
    that expects both actions silently loses one, with no error anywhere in the chain.
  - **`toolcall-index-contiguous` stayed `unknown`.** The model did not emit a tool call for the probe
    prompt, so the indexing path was never exercised. Recording that as a pass would be the exact fake
    green this project exists to catch.
- 2026-12-13, 127.0.0.1:8080, qwen3.8-flash-next-custom-iq3-s — 12/15 clean; `error-semantics` failed; the
  two tool-call checks were `unknown`.

## Reports this tool is built around (not reproduced here)

Quoted as reports, because they are why the checks exist:

- a gateway emitting `tool_calls[].index` starting at 1, breaking every call downstream — apache/maka PR #1971
- tool arguments surfacing as message content from a chat template; the community note reads
  "这些失败不报错,模型只是生成 harness 解析不了的畸形输出" — MinimaxM2.7 fixed-template README
- a tool-call regression chased across releases for ten months — AstrBot #4585
- a failed plugin tool call leaving the message queue blocked forever — AstrBot #11040
- hosts that never send `data: [DONE]` — reported across Ollama-class deployments
- a popular runner described as unusable below 4 GB of RAM — openclaw PR #35484

The two AstrBot rows were checked against 4.29.4 source: the tool loop feeds a thrown tool back to the
model as `error: <message>` (the #11040 fix shape), and `provider/sources/openai_source.py` swallows
malformed tool arguments into `{}` with an inline citation of #1454 — a harness quietly absorbing transport
corruption, which is precisely what `toolcall-args-parse` flags at the endpoint instead.

Nothing above has been reproduced by this repository unless it appears in the table.
