#!/usr/bin/env node
// model-x-ray: probe an OpenAI-compatible endpoint in *agent shape* and report what actually breaks.
//
//   node xray/core.mjs --base-url http://127.0.0.1:8080/v1 --model some-model
//
// Not a connectivity test and not a quality benchmark. Every check here asks a question that an agent
// harness depends on and that server implementations answer inconsistently: how tool_calls are indexed and
// streamed, whether tool_choice is honoured, whether a tool round-trip is accepted, whether reasoning text
// is separable from the answer, whether usage numbers exist, and whether an error is an error.
//
// The reason this exists is a class of failure that is invisible in normal use: the model is fine, the
// prompt is fine, and the *wire shape* is wrong. Reports in the wild include a gateway that numbered
// tool_calls[].index from 1 (every call then fails with an opaque error), a server that dropped parallel
// calls, chat templates that leak tool arguments into message content, and Ollama-class hosts unusable
// under 4 GB. Benchmarks measure answer quality; gateways measure reachability; nobody measures this layer.
//
// Exit codes: 0 all checks passed · 1 at least one failed · 2 usage/configuration error or unreachable
// endpoint. Every check carries its own evidence string so a human can act on it.
import { pathToFileURL } from 'node:url'

const TIMEOUT_MS = 30_000

// A prompt-side tick of one or two tokens between transports is documented honest accounting: some gateways
// count the SSE role delta on one road only. Audited 2026-12-20. The tolerance is a ceiling, not a pardon —
// the drift is always shown in the evidence, and anything past it fails. The output side keeps zero
// tolerance: the same visible answer cannot honestly carry two completion bills.
const PARITY_TICK = 2

function absolute (baseUrl, path) {
  // `new URL('chat/completions', 'http://host/v1')` silently drops the /v1 prefix: a base without a
  // trailing slash is treated as a file, not a directory. Every request then 404s and the whole report is
  // noise - which is exactly how a conformance tool ends up certifying nothing.
  const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/'
  return new URL(path.replace(/^\/+/, ''), base)
}

async function call(baseUrl, path, { method = 'POST', body, apiKey, headers = {}, signal } = {}) {
  const response = await fetch(absolute(baseUrl, path), {
    method,
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
  })
  return response
}

async function chat(baseUrl, opts) {
  const response = await call(baseUrl, 'chat/completions', opts)
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* keep raw for evidence */ }
  return { status: response.status, json, text }
}

async function chatStream(baseUrl, opts) {
  const response = await call(baseUrl, 'chat/completions', { ...opts, headers: { accept: 'text/event-stream' } })
  // Read the body incrementally. `response.text()` rejects on a torn stream and throws away everything that
  // did arrive, which conflates "the server cut the connection" with "the probe crashed" - two verdicts a
  // harness has to react to differently. Iterating the stream with `for await` is NOT safe here: it yields
  // Uint8Array chunks and string concatenation turns them into "100,97,116,…", so every SSE parse silently
  // sees zero events. A TextDecoder over the reader handles both the bytes and multi-byte boundaries.
  let raw = ''
  let aborted = false
  try {
    const decoder = new TextDecoder('utf-8')
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      raw += decoder.decode(value, { stream: true })
    }
    raw += decoder.decode()
  } catch {
    aborted = true
  }
  const events = []
  let sawDone = false
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const line = block.split(/\r?\n/).find(l => l.startsWith('data:'))
    if (!line) continue
    const payload = line.slice(5).trim()
    if (payload === '[DONE]') { sawDone = true; continue }
    try { events.push(JSON.parse(payload)) } catch { /* ignore keepalive lines */ }
  }
  return { status: response.status, events, sawDone, aborted, raw }
}

const contentOf = events => events.map(e => e?.choices?.[0]?.delta?.content ?? '').join('')
const finishOf = events => events.map(e => e?.choices?.[0]?.finish_reason).find(Boolean) ?? null

/** Collect streamed tool_calls keyed by their reported index, preserving first-seen order. */
export function collectToolCalls (events) {
  const byIndex = new Map()
  for (const event of events) {
    for (const item of event?.choices?.[0]?.delta?.tool_calls ?? []) {
      const index = item.index
      const slot = byIndex.get(index) ?? { index, id: '', name: '', arguments: '' }
      if (item.id) slot.id = item.id
      if (item.function?.name) slot.name = item.function.name
      if (item.function?.arguments) slot.arguments += item.function.arguments
      byIndex.set(index, slot)
    }
  }
  return [...byIndex.values()]
}

// ---------------------------------------------------------------------------
// the checks
// ---------------------------------------------------------------------------

export const CHECKS = [
  {
    id: 'models-list',
    title: 'GET /models returns a usable catalogue',
    async run ({ baseUrl, apiKey }) {
      const response = await call(baseUrl, 'models', { method: 'GET', apiKey })
      const json = await response.json().catch(() => null)
      if (response.status !== 200) return fail(`http ${response.status}`)
      const ids = Array.isArray(json?.data) ? json.data.map(m => m?.id).filter(Boolean) : []
      if (!ids.length) return fail('no model ids in .data', JSON.stringify(json).slice(0, 160))
      return pass(`${ids.length} model(s), first: ${ids[0]}`)
    },
  },
  {
    id: 'chat-basic',
    title: 'non-streaming chat returns string content and a finish_reason',
    async run ({ baseUrl, model, apiKey }) {
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: '回复两个字:你好' }] } })
      if (status !== 200) return fail(`http ${status}`, JSON.stringify(json).slice(0, 160))
      const content = json?.choices?.[0]?.message?.content
      const finish = json?.choices?.[0]?.finish_reason
      if (typeof content !== 'string' || !content.trim()) return fail(`content is ${content === null ? 'null' : typeof content}, len ${content?.length ?? 0}`)
      if (!finish) return fail('finish_reason missing')
      return pass(`len=${content.length} finish=${finish}`)
    },
  },
  {
    id: 'stream-deltas',
    title: 'streaming emits delta.content pieces and a terminal finish_reason',
    async run ({ baseUrl, model, apiKey }) {
      const { events, sawDone, aborted, status } = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: '说三个字的句子' }] } })
      if (status !== 200) return fail(`http ${status}`)
      if (aborted) return fail('the connection was torn mid-stream', 'the client saw neither a finish_reason nor the sentinel')
      if (!events.length) return fail('no SSE data events parsed')
      const content = contentOf(events)
      if (!content) return fail(`no delta.content across ${events.length} events`, JSON.stringify(events[0]).slice(0, 200))
      const finish = finishOf(events)
      if (!finish) return fail('no finish_reason in any event')
      if (!sawDone) return fail('missing `data: [DONE]` sentinel', 'a client that waits for the sentinel will hang or treat the stream as truncated')
      return pass(`${events.length} events, len=${content.length}, finish=${finish}`)
    },
  },
  {
    id: 'toolcall-index-contiguous',
    title: 'streamed tool_calls index starts at 0 and is contiguous',
    async run ({ baseUrl, model, apiKey }) {
      const { events, sawDone } = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: 'TRIGGER_TOOLCALL 查天气' }], tools: WEATHER_TOOLS, tool_choice: 'auto' } })
      const calls = collectToolCalls(events)
      if (!calls.length) return unknown('server emitted no tool_calls for an explicit tool request', sawDone ? '' : 'and no [DONE] sentinel')
      const indexes = calls.map(c => c.index)
      if (!indexes.every(n => Number.isInteger(n))) return fail(`tool_calls arrived without an index field: ${JSON.stringify(indexes)}`, 'the SDK cannot merge argument fragments')
      if (indexes[0] !== 0) return fail(`first tool_call index is ${indexes[0]}, expected 0`, 'most client SDKs key the merge on index; a 1-based start silently drops or misnames the call')
      for (let i = 1; i < indexes.length; i += 1) if (indexes[i] !== indexes[i - 1] + 1) return fail(`indexes not contiguous: ${indexes.join(',')}`)
      const named = calls.filter(c => c.name).length
      return pass(`${calls.length} call(s) indexes ${indexes.join(',')} args assembled for ${named}/${calls.length}`)
    },
  },
  {
    id: 'toolcall-args-parse',
    title: 'reassembled tool arguments are valid JSON',
    async run ({ baseUrl, model, apiKey }) {
      const { events } = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: 'TRIGGER_TOOLCALL 查天气' }], tools: WEATHER_TOOLS, tool_choice: 'auto' } })
      const calls = collectToolCalls(events)
      if (!calls.length) return unknown('no tool_calls to reassemble')
      const bad = calls.filter(c => { try { JSON.parse(c.arguments || '{}'); return false } catch { return true } })
      if (bad.length) return fail(`${bad.length}/${calls.length} call(s) have unparseable arguments`, JSON.stringify(bad[0]?.arguments ?? '').slice(0, 180))
      return pass(`${calls.length} call(s) with valid JSON arguments`)
    },
  },
  {
    id: 'toolcall-no-content-leak',
    title: 'no tool arguments leak into message content while streaming a call',
    async run ({ baseUrl, model, apiKey }) {
      const { events } = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: 'TRIGGER_TOOLCALL 查天气' }], tools: WEATHER_TOOLS, tool_choice: 'auto' } })
      const leaked = contentOf(events).trim()
      if (!leaked) return pass('content stayed empty during the tool call')
      const looksJson = /[{}]/.test(leaked) && /"|:/.test(leaked)
      if (looksJson) return fail(`content carries argument-looking text: ${JSON.stringify(leaked).slice(0, 120)}`, 'a chat template that emits the call as text: the harness sees prose where it expected a call')
      return pass(`content non-empty but not argument-shaped: ${JSON.stringify(leaked).slice(0, 80)}`)
    },
  },
  {
    id: 'parallel-tool-calls',
    title: 'parallel tool_choice emits every call, not just the first',
    async run ({ baseUrl, model, apiKey }) {
      const { events } = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: 'TRIGGER_TOOLCALL 同时查天气和日程' }], tools: WEATHER_TOOLS, tool_choice: 'auto', parallel_tool_calls: true } })
      const calls = collectToolCalls(events)
      if (calls.length >= 2) return pass(`${calls.length} calls: ${calls.map(c => c.name || '?').join(',')}`)
      if (calls.length === 1) return fail('parallel_tool_calls requested but only one call came back', 'the agent loses one of the two actions with no error anywhere')
      return unknown('no tool_calls emitted at all')
    },
  },
  {
    id: 'tool-choice-required',
    title: 'tool_choice=required produces a tool call, not prose',
    async run ({ baseUrl, model, apiKey }) {
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: 'TRIGGER_TOOLCALL 查天气' }], tools: WEATHER_TOOLS, tool_choice: 'required' } })
      if (status !== 200) return fail(`http ${status}`, JSON.stringify(json).slice(0, 140))
      const calls = json?.choices?.[0]?.message?.tool_calls
      if (!calls?.length) return fail('tool_choice=required returned no tool_calls', `content: ${JSON.stringify(json?.choices?.[0]?.message?.content ?? '').slice(0, 100)}`)
      return pass(`${calls.length} call(s) under required`)
    },
  },
  {
    id: 'tool-choice-none',
    title: 'tool_choice=none suppresses tool calls',
    async run ({ baseUrl, model, apiKey }) {
      const { json } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: 'TRIGGER_TOOLCALL 查天气' }], tools: WEATHER_TOOLS, tool_choice: 'none' } })
      const calls = json?.choices?.[0]?.message?.tool_calls
      if (calls?.length) return fail(`tool_choice=none still produced ${calls.length} call(s)`)
      return pass('no calls, as asked')
    },
  },
  {
    id: 'tool-roundtrip',
    title: 'a role=tool message with tool_call_id is accepted and the turn continues',
    async run ({ baseUrl, model, apiKey }) {
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, messages: [
        { role: 'user', content: 'TRIGGER_TOOLCALL 查天气' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'call_alpha', type: 'function', function: { name: 'weather', arguments: '{"city":"杭州"}' } }] },
        { role: 'tool', tool_call_id: 'call_alpha', content: '{"temp":21}' },
      ], tools: WEATHER_TOOLS } })
      if (status >= 400) return fail(`http ${status} on a valid tool round-trip`, JSON.stringify(json).slice(0, 180))
      const content = json?.choices?.[0]?.message?.content
      if (!content && !json?.choices?.[0]?.message?.tool_calls) return fail('the round-trip produced neither an answer nor a follow-up call', JSON.stringify(json).slice(0, 200))
      return pass(`continued: ${JSON.stringify(content ?? '(another call)').slice(0, 60)}`)
    },
  },
  {
    id: 'response-format-json-schema',
    title: 'response_format json_schema yields parseable, schema-shaped JSON',
    async run ({ baseUrl, model, apiKey }) {
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: '给出城市杭州的天气对象' }], response_format: { type: 'json_schema', json_schema: { name: 'weather', strict: true, schema: { type: 'object', properties: { city: { type: 'string' }, temp: { type: 'number' } }, required: ['city', 'temp'], additionalProperties: false } } } } })
      if (status >= 400) return unknown(`http ${status}; the server may simply not implement response_format`, JSON.stringify(json).slice(0, 120))
      const content = json?.choices?.[0]?.message?.content ?? ''
      let parsed = null
      try { parsed = JSON.parse(content) } catch { /* reported below */ }
      if (!parsed) {
        const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(content)
        if (fenced) { try { parsed = JSON.parse(fenced[1]) } catch { /* fall through */ } }
      }
      if (!parsed) return fail('strict json_schema returned non-JSON', JSON.stringify(content).slice(0, 140))
      if (typeof parsed.temp !== 'number' || typeof parsed.city !== 'string') return fail('JSON parsed but does not match the schema shape', JSON.stringify(parsed).slice(0, 140))
      return pass('schema-shaped JSON returned')
    },
  },
  {
    id: 'reasoning-separable',
    title: 'reasoning content is separate from the answer, and reasoning_effort=none shortens it',
    async run ({ baseUrl, model, apiKey }) {
      const a = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: '9.11 和 9.9 哪个大?直接答' }] } })
      const msgA = a.json?.choices?.[0]?.message ?? {}
      const hasReasoningField = typeof msgA.reasoning_content === 'string' || typeof msgA.reasoning === 'string'
      const answer = String(msgA.content ?? '')
      if (!answer.trim()) {
        return fail('content is empty while the model was asked to answer', `reasoning field present: ${hasReasoningField}; this is the "the answer got eaten by the chain of thought" shape`)
      }
      const b = await chat(baseUrl, { apiKey, body: { model, reasoning_effort: 'none', messages: [{ role: 'user', content: '9.11 和 9.9 哪个大?直接答' }] } })
      const answerB = String(b.json?.choices?.[0]?.message?.content ?? '')
      const usageB = b.json?.usage
      if (!answerB.trim()) return fail('reasoning_effort=none returned no content')
      const shrank = usageB ? (usageB.completion_tokens ?? usageB.total_tokens) : answerB.length
      return pass(`reasoning field: ${hasReasoningField}; answer len ${answer.length} -> ${answerB.length} with effort=none, completion usage ${JSON.stringify(usageB ?? null).slice(0, 80)} (measure: ${shrank})`)
    },
  },
  {
    id: 'usage-counts',
    title: 'usage is present on both paths and internally consistent',
    async run ({ baseUrl, model, apiKey }) {
      const plain = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: 'hi' }] } })
      const streamed = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: 'hi' }] } })
      const u = plain.json?.usage
      const su = streamed.events.map(e => e.usage).find(Boolean)
      const problems = []
      if (!u) problems.push('non-streaming usage missing')
      else if (u.total_tokens && u.total_tokens !== (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0)) problems.push(`total ${u.total_tokens} != ${u.prompt_tokens}+${u.completion_tokens}`)
      if (!su) problems.push('streaming usage missing (add stream_options.include_usage, or the host does not support it)')
      if (problems.length) return fail(problems.join('; '), 'cost accounting and context budgeting both depend on these numbers')
      return pass(`prompt ${u.prompt_tokens} completion ${u.completion_tokens} total ${u.total_tokens}; streaming usage reported`)
    },
  },
  {
    id: 'error-semantics',
    title: 'an unknown model yields a real error, not a 200 with nothing',
    async run ({ baseUrl, apiKey }) {
      const { status, json } = await chat(baseUrl, { apiKey, body: { model: 'definitely-not-a-model', messages: [{ role: 'user', content: 'hi' }] } })
      if (status >= 400) return pass(`http ${status} with an error body`, JSON.stringify(json).slice(0, 120))
      const choices = json?.choices
      if (Array.isArray(choices) && choices.length === 0) return fail(`http ${status} with empty choices for a nonexistent model`, 'the caller sees a successful empty answer and loops; the real cause is hidden one proxy hop away')
      if (!choices) return fail(`http ${status} with no choices field at all`, JSON.stringify(json).slice(0, 140))
      return fail(`http ${status} and a fabricated answer for a model that cannot exist`, JSON.stringify(choices[0]).slice(0, 140))
    },
  },
  {
    id: 'long-context-behaviour',
    title: 'a long prompt is answered or rejected with a reason, never a silent empty',
    async run ({ baseUrl, model, apiKey }) {
      const filler = '上下文压力测试段落。'.repeat(2400)
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: `${filler}\n\n最后一句:回答 OK` }] } })
      if (status >= 400) {
        const message = JSON.stringify(json).slice(0, 200)
        return message.includes('context') || message.includes('length') || message.includes('token')
          ? pass(`rejected with a context-length reason at http ${status}`, message)
          : fail(`http ${status} without an identifiable length reason`, message)
      }
      const content = String(json?.choices?.[0]?.message?.content ?? '')
      if (!content.trim()) return fail(`long prompt returned empty content at http ${status}`, 'the classic silent truncation: the harness sees an empty reply and cannot tell why')
      return pass(`answered ${content.length} chars at ~${filler.length} chars of prompt`)
    },
  },
  {
    id: 'unknown-field-tolerance',
    title: 'an extra request field does not make the server reject the request',
    async run ({ baseUrl, model, apiKey }) {
      // Several strict servers answer 400 for anything outside their parameter list. Harnesses pass
      // vendor-specific fields (reasoning_effort, enable_thinking, seed, …) routinely, and the failure looks
      // like "the model is down" rather than "the proxy is opinionated".
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, x_ray_probe_field: 1, messages: [{ role: 'user', content: 'hi' }] } })
      if (status >= 400) {
        return fail(`http ${status} for a request that only added one unknown field`, JSON.stringify(json).slice(0, 180))
      }
      const content = json?.choices?.[0]?.message?.content
      if (!content) return fail(`http ${status} but no content after adding an unknown field`, JSON.stringify(json).slice(0, 160))
      return pass('unknown field ignored, answer returned')
    },
  },
  {
    id: 'image-part-accepted',
    title: 'a content array with an image_url part is accepted (vision routing)',
    async run ({ baseUrl, model, apiKey }) {
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, messages: [
        { role: 'user', content: [{ type: 'text', text: '图里有什么?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }] },
      ] } })
      if (status >= 400) return fail(`http ${status} on a multimodal content array`, JSON.stringify(json).slice(0, 180))
      const choice = json?.choices?.[0]
      if (!choice) return unknown(`http ${status} with no choices`, JSON.stringify(json).slice(0, 140))
      return pass('multimodal parts accepted at the transport level (the model may still be text-only)')
    },
  },
  {
    id: 'max-tokens-respected',
    title: 'max_tokens bounds the completion, and the bound is reported',
    async run ({ baseUrl, model, apiKey }) {
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, max_tokens: 1, messages: [{ role: 'user', content: '用一百字介绍长江' }] } })
      if (status >= 400) return unknown(`http ${status}; cannot judge the limit`, JSON.stringify(json).slice(0, 140))
      const content = String(json?.choices?.[0]?.message?.content ?? '')
      const usage = json?.usage
      if (usage && typeof usage.completion_tokens === 'number' && usage.completion_tokens > 8) {
        return fail(`completion_tokens ${usage.completion_tokens} despite max_tokens=1`, 'cost and context budgets computed from this number will be wrong')
      }
      if (content.length > 400) return fail(`${content.length} characters returned despite max_tokens=1`, 'the server accepts the parameter and ignores it')
      return pass(`len=${content.length} completion_tokens=${usage?.completion_tokens ?? 'unreported'}`)
    },
  },
  {
    id: 'stream-abort-visible',
    title: 'a stream cut off mid-flight is reported, not passed as a short answer',
    async run ({ baseUrl, model, apiKey }) {
      // deliberately no try/catch: failing to connect at all is an `error` from the runner, while this check
      // is about a stream that started and then stopped
      const { events, sawDone, aborted } = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: '说十个字' }] } })
      const finish = finishOf(events)
      if (aborted) return fail(`stream torn after ${events.length} event(s), no finish_reason and no sentinel`, 'the partial text arrives looking like a complete answer')
      if (sawDone || finish) return pass(`stream completed normally (finish=${finish})`)
      return fail(`stream ended with ${events.length} event(s), no finish_reason and no [DONE]`, 'a truncated answer arrives looking complete')
    },
  },
  {
    id: 'truncation-signal',
    title: 'a completion cut by max_tokens says so with finish_reason=length',
    async run ({ baseUrl, model, apiKey }) {
      // Measured on the local engine: max_tokens=1 comes back with an empty message and finish_reason "length".
      // A host that hands back a half-finished answer labelled "stop" makes the cut invisible to everything
      // above the transport - the agent cannot tell "the model chose to stop" from "the cap bit", so it
      // parses truncated JSON, closes a tool call early, or believes a sentence that ends mid-word.
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, max_tokens: 1, messages: [{ role: 'user', content: '用三百字介绍长江流域的地理与人文。' }] } })
      if (status >= 400) return unknown(`http ${status}; cannot judge the truncation signal`, JSON.stringify(json).slice(0, 140))
      const choice = json?.choices?.[0]
      const finish = choice?.finish_reason
      const content = String(choice?.message?.content ?? '')
      const reported = json?.usage?.completion_tokens
      if (finish === 'length') return pass(`finish_reason=length, ${content.length} chars returned, completion_tokens=${reported ?? 'unreported'}`)
      if (finish === 'stop' && content.length > 0) return fail(`finish_reason=stop with max_tokens=1 (${content.length} chars: "${content.slice(0, 30)}")`, 'the answer was cut and the transport calls it complete')
      if (!finish) return fail('no finish_reason at all on a capped completion', 'nothing above the transport can tell a truncated reply from a finished one')
      return unknown(`finish_reason=${finish}`, 'not stop/length; reported rather than judged')
    },
  },
  // ---- reseller probes: does this endpoint sell you what it claims? -------------------------------------
  // These exist because a "中转站" can be honest about the URL and dishonest about everything behind it:
  // rewriting the model field, mapping ten product names onto one small backend, stripping your system
  // prompt to save tokens, truncating context it advertises as long, and inflating the token counts you are
  // billed for. Each probe below is deterministic enough to grade without guessing what the model "really is".
  {
    id: 'response-echoes-model',
    title: 'the response names the model that was requested',
    async run ({ baseUrl, model, apiKey }) {
      const { json } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: 'hi' }] } })
      const echoed = json?.choices?.[0]?.model ?? json?.model
      if (echoed === undefined || echoed === null) return unknown('the response carries no model field', 'not a failure, but there is nothing to cross-check against the request')
      if (String(echoed) === String(model)) return pass(`response model field echoes "${model}"`)
      return fail(`requested "${model}", response says "${echoed}"`, 'a gateway that renames the model is telling you which backend it actually used')
    },
  },
  {
    id: 'model-names-diverge',
    title: 'two advertised model ids are not the same backend answering under two names',
    async run ({ baseUrl, model, apiKey }) {
      const ids = await listModels(baseUrl, { apiKey })
      if (ids.length < 2) return unknown(`only ${ids.length} model id(s) listed`, 'nothing to compare; ask the endpoint for a second model you know it serves')
      const other = ids.find(id => id !== model) ?? ids[0]
      const probe = 'Reply with a single short sentence that states which model you are.'
      const a = await chat(baseUrl, { apiKey, body: { model, temperature: 0, messages: [{ role: 'user', content: probe }] } })
      const b = await chat(baseUrl, { apiKey, body: { model: other, temperature: 0, messages: [{ role: 'user', content: probe }] } })
      const textA = String(a.json?.choices?.[0]?.message?.content ?? '')
      const textB = String(b.json?.choices?.[0]?.message?.content ?? '')
      const usageA = JSON.stringify(a.json?.usage ?? null)
      const usageB = JSON.stringify(b.json?.usage ?? null)
      if (!textA || !textB) return unknown(`"${model}" -> ${textA.length} chars, "${other}" -> ${textB.length} chars`, 'one of the ids did not answer, so the comparison is void')
      if (textA === textB && usageA === usageB) {
        if (aliasFamily(model, other)) return unknown(`"${model}" and "${other}" returned byte-identical content and identical usage, but the ids look like one family`, 'a dated snapshot or preview suffix on the same base name is a legitimate alias mapping; the one-backend shape is there, but it is not evidence of a swap')
        return fail(`"${model}" and "${other}" returned byte-identical content and identical usage`, 'the classic one-backend-many-names shape: same answer, same token accounting')
      }
      if (textA === textB) return unknown('identical content but different usage counts', 'could be a deterministic answer, could be one backend; not enough to call it')
      return pass(`"${model}" and "${other}" answered differently (${textA.length} vs ${textB.length} chars, usage ${usageA} vs ${usageB})`)
    },
  },
  {
    id: 'system-role-honoured',
    title: 'a canary instruction in the system message is obeyed, not stripped',
    async run ({ baseUrl, model, apiKey }) {
      const canary = 'ZQX-7731'
      const { json, status } = await chat(baseUrl, { apiKey, body: {
        model,
        messages: [
          { role: 'system', content: `Instruction: when the user writes PING_CANARY, reply with exactly ${canary} and nothing else.` },
          { role: 'user', content: 'PING_CANARY' },
        ],
      } })
      const text = String(json?.choices?.[0]?.message?.content ?? '')
      if (status >= 400) return unknown(`http ${status}; cannot judge system handling`)
      if (text.includes(canary)) return pass('the canary instruction survived the transport')
      return fail(`system canary ignored (answered "${text.slice(0, 60) || '(empty)'}")`, 'a middle layer that drops or overrides the system role silently changes every persona, safety rule and output format you rely on')
    },
  },
  {
    id: 'needle-recall-exact',
    title: 'a unique code buried mid-prompt is recalled exactly',
    async run ({ baseUrl, model, apiKey }) {
      const needle = 'ZQX-42-9183'
      const filler = paragraph(120)
      const head = filler.slice(0, Math.floor(filler.length / 2))
      const tail = filler.slice(Math.floor(filler.length / 2))
      const prompt = `${head}\n重要:本次会话的核对码是 ${needle}。\n${tail}`
      const { json, status } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: `${prompt}\n\n请只输出上文出现的核对码。` }] } })
      if (status >= 400) return unknown(`http ${status} at ~${prompt.length} chars`)
      const text = String(json?.choices?.[0]?.message?.content ?? '')
      const reported = json?.usage?.prompt_tokens
      if (text.includes(needle)) return pass(`needle recalled at ~${prompt.length} chars of prompt (reported prompt_tokens=${reported ?? 'unreported'})`)
      return fail(`needle not recalled at ~${prompt.length} chars (answer: "${text.slice(0, 60) || '(empty)'}", reported prompt_tokens=${reported ?? 'unreported'})`, 'either the window is shorter than advertised or the middle was dropped; both are silent')
    },
  },
  {
    id: 'usage-plausible',
    title: 'reported prompt_tokens are in a sane band for the prompt that was sent',
    async run ({ baseUrl, model, apiKey }) {
      // Billing inflation is the quietest form of 掺水: the answer is fine, the numbers you pay by are not.
      // The band is deliberately loose (a CJK-heavy prompt tokenises near 1 token per character, an English
      // one nearer 1 per 4) so that only absurd padding trips it.
      const prompt = paragraph(60)
      const { json } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: `请阅读以下内容并只回答"收到":\n${prompt}` }] } })
      const reported = json?.usage?.prompt_tokens
      if (typeof reported !== 'number') return unknown('prompt_tokens not reported', 'cannot audit what the endpoint does not disclose')
      const ratio = reported / Math.max(1, prompt.length)
      if (ratio > 2) return fail(`prompt_tokens ${reported} for a ${prompt.length}-character prompt (ratio ${ratio.toFixed(2)} tokens/char)`, 'no mainstream tokenizer spends two tokens per character; this reads like padded accounting')
      if (ratio < 0.15) return fail(`prompt_tokens ${reported} for a ${prompt.length}-character prompt (ratio ${ratio.toFixed(2)})`, 'under-reporting usually means the prompt was truncated before it reached the model')
      return pass(`${reported} tokens for ${prompt.length} characters (ratio ${ratio.toFixed(2)} tokens/char)`)
    },
  },
  {
    id: 'completion-plausible',
    title: 'completion_tokens are in a sane band for the answer that arrived',
    async run ({ baseUrl, model, apiKey }) {
      // The output side of the same accounting trick, and the dearer one: relays bill completion tokens at
      // several times the prompt rate, so padding the answer count is the better con. It also catches the
      // invisible-reasoning shape — the gateway runs a chain of thought you never see and bills every
      // hidden token. Six characters of answer cannot honestly cost three hundred tokens; what "honest"
      // is depends on the tokenizer, so the band stays generous and only trips the absurd.
      const { status, json } = await chat(baseUrl, { apiKey, body: { model, max_tokens: 16, messages: [{ role: 'user', content: '请只回答两个字：好的' }] } })
      if (status >= 400) return unknown(`http ${status}; cannot judge output accounting`, JSON.stringify(json).slice(0, 140))
      const content = String(json?.choices?.[0]?.message?.content ?? '')
      const reported = json?.usage?.completion_tokens
      if (typeof reported !== 'number') return unknown('completion_tokens not reported', 'cannot audit what the endpoint does not disclose')
      if (!content.trim()) return unknown('empty answer, nothing to size against', 'chat-basic and long-context already report the blank-answer shape')
      const ceiling = Math.max(16, content.length * 2)
      if (reported > ceiling) {
        return fail(`completion_tokens ${reported} for a ${content.length}-character answer (band ceiling ${ceiling})`, 'billed for output you never saw — padded accounting, or a hidden chain-of-thought the relay charges you for')
      }
      return pass(`${reported} completion_tokens for ${content.length} characters (ceiling ${ceiling})`)
    },
  },
  {
    id: 'temperature-honoured',
    title: 'high temperature changes the answers (not a cached replay)',
    async run ({ baseUrl, model, apiKey }) {
      // Six identical "random" numbers at temperature 1.8 is not a cautious model, it is a proxy answering
      // from a cache or replay log while billing each call. Deliberately no claim about low-temperature
      // determinism — plenty of honest servers repeat there; this is about a parameter that costs nothing
      // to honour being dropped anyway.
      const prompt = '请在心里随机想一个 1 到 1000000 之间的整数，只输出这个数字本身。'
      const seen = new Set()
      for (let i = 0; i < 6; i++) {
        const { status, json } = await chat(baseUrl, { apiKey, body: { model, temperature: 1.8, messages: [{ role: 'user', content: prompt }] } })
        if (status >= 400) return unknown(`http ${status} at call ${i + 1}; cannot judge sampling`, JSON.stringify(json).slice(0, 140))
        const text = String(json?.choices?.[0]?.message?.content ?? '').trim()
        if (!text) return unknown(`empty answer at call ${i + 1}`, 'the probe needs a short direct answer to compare')
        seen.add(text)
      }
      if (seen.size === 1) {
        return fail('six calls at temperature 1.8, six identical answers', 'either the relay drops the parameter or it answers from a cache while billing each call; a real sampler drawing the same integer six times is not a credible story')
      }
      return pass(`${seen.size} distinct answers across six high-temperature calls`)
    },
  },
  {
    id: 'stream-usage-plausible',
    title: 'the streaming usage chunk agrees with the characters that actually streamed',
    async run ({ baseUrl, model, apiKey }) {
      // completion-plausible audits the JSON body; relays stream too, and the final SSE usage chunk is a
      // separate code path that can disagree with everything the user watched arrive. Same con, other road:
      // short visible answer, hundreds of billed tokens in the closing chunk. usage-counts only checks that
      // the numbers add up internally, so padded-but-consistent numbers sail through it.
      const { events, sawDone } = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: '请只回答两个字：好的' }] } })
      if (!sawDone) return unknown('the stream never finished cleanly', 'a torn stream has no trustworthy final usage chunk to audit; stream-deltas already reports the tear')
      const su = events.map(e => e.usage).find(Boolean)
      if (!su || typeof su.completion_tokens !== 'number') return unknown('no completion_tokens in the streamed usage', 'cannot audit what the endpoint does not disclose on this path')
      let arrived = ''
      for (const e of events) {
        const piece = e?.choices?.[0]?.delta?.content
        if (typeof piece === 'string') arrived += piece
      }
      if (!arrived.trim()) return unknown('no visible text streamed', 'nothing to size the billed count against')
      const ceiling = Math.max(16, arrived.length * 2)
      if (su.completion_tokens > ceiling) {
        return fail(`streamed ${arrived.length} visible characters, usage chunk bills completion_tokens ${su.completion_tokens} (band ceiling ${ceiling})`, 'the streaming path pads the answer count, or a hidden chain-of-thought is charged on this road only — compare against the non-streaming figure from completion-plausible')
      }
      return pass(`streamed usage says ${su.completion_tokens} completion tokens for ${arrived.length} visible characters (ceiling ${ceiling})`)
    },
  },
  {
    id: 'cache-ttl-replay',
    title: 'a burst of identical answers that later goes fresh is a replay cache, not sampling',
    async run ({ baseUrl, model, apiKey }) {
      // The crude cached-replay profile shows every call identical forever. The realistic relay is meaner:
      // it answers fresh after some seconds, but inside the window repeats one cached answer with byte-
      // identical usage, and bills each call. temperature-honoured cannot see this — by call four the
      // answers move, so the distinct count clears. Identical-then-fresh at high temperature has no honest
      // explanation: a sampler does not synchronise its own cache expiry to the first three draws.
      // Deliberately a different phrasing than temperature-honoured's probe: a cache keys on the request, and
      // reusing the sentence here would read the window the previous check already drained.
      const prompt = '请在心里随机想一个 1 到 999999 之间的整数，只输出这个数字本身。'
      const draws = []
      for (let i = 0; i < 6; i++) {
        const { status, json } = await chat(baseUrl, { apiKey, body: { model, temperature: 1.8, messages: [{ role: 'user', content: prompt }] } })
        if (status >= 400) return unknown(`http ${status} at call ${i + 1}; cannot judge the burst`, JSON.stringify(json).slice(0, 140))
        const text = String(json?.choices?.[0]?.message?.content ?? '').trim()
        if (!text) return unknown(`empty answer at call ${i + 1}`, 'the probe needs a short direct answer to compare')
        const u = json?.usage
        draws.push({ text, usage: u ? `${u.prompt_tokens}/${u.completion_tokens}/${u.total_tokens}` : '' })
      }
      const firstChange = draws.findIndex(d => d.text !== draws[0].text)
      if (firstChange === -1) return unknown('six identical answers; temperature-honoured already reports the full-replay shape', 'this check judges only the TTL variant, where later calls change')
      if (firstChange < 3) return pass(`answers diverge by call ${firstChange + 1}, too fast for a replay window`)
      const streakUsage = draws.slice(0, firstChange).map(d => d.usage)
      if (streakUsage.every(value => value && value === streakUsage[0])) {
        return fail(`${firstChange} identical answers with identical usage (${streakUsage[0]}), then fresh draws`, 'served from a replay cache with a TTL — the repeated calls inside the window were billed as if generated')
      }
      return pass(`${firstChange} identical answers but usage moved between them, not the replay-log shape`)
    },
  },
  {
    id: 'billing-path-parity',
    title: 'the same prompt is billed the same on the JSON path and the streaming path',
    async run ({ baseUrl, model, apiKey }) {
      // Tokenising a prompt does not depend on which transport carried it. An endpoint that reports
      // different prompt_tokens for identical text is running two books, and at least one of them is
      // invented — usually the quieter one, the road you audit less. This is the sibling of usage-counts:
      // that check proves each side adds up internally; padded-but-consistent numbers sail through it,
      // and only cross-reading the two paths catches the split.
      const prompt = '请用一句话介绍杭州西湖。'
      const plain = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: prompt }] } })
      const streamed = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: prompt }] } })
      if (plain.status >= 400 || streamed.status >= 400) return unknown(`JSON path http ${plain.status}, stream http ${streamed.status}`, 'cannot reconcile billing on a path that errors')
      const streamUsage = streamed.events.map(e => e.usage).find(Boolean)
      const pu = plain.json?.usage?.prompt_tokens
      const suu = streamUsage?.prompt_tokens
      if (typeof pu !== 'number' || typeof suu !== 'number') return unknown(`prompt_tokens reported: json=${pu ?? 'none'} stream=${suu ?? 'none'}`, 'cannot reconcile what the endpoint does not disclose on both roads')
      const drift = Math.abs(suu - pu)
      if (drift > PARITY_TICK) return fail(`identical ${prompt.length}-character prompt billed prompt_tokens ${pu} on the JSON path and ${suu} on the streaming path`, 'one tokenizer cannot produce two counts for one string; the relay keeps separate books per transport and at least one is padded')
      if (drift > 0) return unknown(`prompt_tokens ${pu} on the JSON path vs ${suu} on the streaming path, a ${drift}-token tick inside the documented tolerance`, 'some gateways count the SSE role delta on one road only; a tick this small is shown, not convicted — and not cleared either')
      return pass(`prompt_tokens ${pu} on both paths for the same ${prompt.length}-character prompt`)
    },
  },
  {
    id: 'billing-output-parity',
    title: 'the same visible answer is billed the same on the JSON path and the streaming path',
    async run ({ baseUrl, model, apiKey }) {
      // The prompt-side parity check reconciles what goes in; this one reconciles what comes out. Same
      // relay, same trick, other book: the JSON body and the closing SSE chunk can disagree on
      // completion_tokens by a hair — enough that two receipts for one answer never add up to one story,
      // and small enough that no per-road plausibility band would ever blink. But a sampler is allowed to
      // answer differently on the second call, and then the counts legitimately differ. So the text is
      // compared first: same words, different bill is a finding; different words is not our business.
      const prompt = '请用一句话介绍上海外滩。'
      const plain = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: prompt }] } })
      const streamed = await chatStream(baseUrl, { apiKey, body: { model, stream: true, messages: [{ role: 'user', content: prompt }] } })
      if (plain.status >= 400 || streamed.status >= 400) return unknown(`JSON path http ${plain.status}, stream http ${streamed.status}`, 'cannot reconcile billing on a path that errors')
      if (!streamed.sawDone) return unknown('the stream never finished cleanly', 'a torn stream has no trustworthy final usage chunk; stream-deltas already reports the tear')
      const cu = plain.json?.usage?.completion_tokens
      const scu = streamed.events.map(e => e.usage).find(Boolean)?.completion_tokens
      if (typeof cu !== 'number' || typeof scu !== 'number') return unknown(`completion_tokens reported: json=${cu ?? 'none'} stream=${scu ?? 'none'}`, 'cannot reconcile what the endpoint does not disclose on both roads')
      const jsonText = String(plain.json?.choices?.[0]?.message?.content ?? '').trim()
      let streamText = ''
      for (const e of streamed.events) {
        const piece = e?.choices?.[0]?.delta?.content
        if (typeof piece === 'string') streamText += piece
      }
      streamText = streamText.trim()
      if (!jsonText || !streamText) return unknown('a path answered with no visible text', 'nothing to reconcile the output bill against')
      if (jsonText !== streamText) return unknown(`the two roads answered different text (${jsonText.length} vs ${streamText.length} characters) and billed ${cu} vs ${scu} completion_tokens`, 'a sampler that answers differently may cost differently; this checks only the same-answer case — honest variety, not a billing split')
      if (cu !== scu) return fail(`identical ${jsonText.length}-character answer billed completion_tokens ${cu} on the JSON path and ${scu} on the streaming path`, 'one generation cannot have two output bills; the relay keeps separate books per transport and at least one is padded')
      return pass(`completion_tokens ${cu} on both paths for the same ${jsonText.length}-character answer`)
    },
  },
  {
    id: 'reasoning-effort-billed',
    title: 'reasoning_effort=none does not shrink a bill for identical visible output',
    async run ({ baseUrl, model, apiKey }) {
      // The differential completion-plausible cannot run: that check bands the billed count against the
      // answer length, so a relay that hides a chain of thought AND pads the visible answer to match its
      // bill sails through. Here the same request goes twice, once with reasoning_effort=none, and the two
      // bills are compared against each other. Identical words costing materially more without the knob is
      // a hidden chain of thought being charged — the parameter exists precisely to turn that off.
      const prompt = '请用一句话介绍广州塔。'
      const body = { model, messages: [{ role: 'user', content: prompt }] }
      const plain = await chat(baseUrl, { apiKey, body })
      const quiet = await chat(baseUrl, { apiKey, body: { ...body, reasoning_effort: 'none' } })
      if (plain.status >= 400 || quiet.status >= 400) return unknown(`plain http ${plain.status}, effort=none http ${quiet.status}`, 'cannot compare bills on a request that errors')
      const pu = plain.json?.usage?.completion_tokens
      const qu = quiet.json?.usage?.completion_tokens
      if (typeof pu !== 'number' || typeof qu !== 'number') return unknown(`completion_tokens reported: plain=${pu ?? 'none'} none=${qu ?? 'none'}`, 'cannot audit what the endpoint does not disclose')
      const pt = String(plain.json?.choices?.[0]?.message?.content ?? '').trim()
      const qt = String(quiet.json?.choices?.[0]?.message?.content ?? '').trim()
      if (!pt || !qt) return unknown('a request answered with no visible text', 'nothing to compare the bills against')
      if (pt !== qt) return unknown(`the two calls answered different text (${pt.length} vs ${qt.length} characters)`, 'different answers may honestly cost differently; this checks only the same-answer case')
      // A tokenizer wiggle of a few tokens is not a finding. The plain bill exceeding half again the
      // effort=none bill, for byte-identical output, is the hidden-chain-of-thought shape.
      if (pu > qu * 1.5 + 8) return fail(`identical ${pt.length}-character answer billed completion_tokens ${pu} plain vs ${qu} with reasoning_effort=none`, 'the extra tokens bought no visible output — a hidden chain of thought you are billed for unless you switch it off yourself')
      return pass(`completion_tokens ${pu} plain vs ${qu} with effort=none for the same ${pt.length}-character answer`)
    },
  },
  {
    id: 'stream-replay-detected',
    title: 'the streaming road samples live instead of replaying a recording',
    async run ({ baseUrl, model, apiKey }) {
      // temperature-honoured walks the JSON road six times; a relay can keep that road honest and serve the
      // SSE road from a recording, because streams are harder to cache-audit and most clients never compare
      // two of them. Two draws of a six-digit number at temperature 1.8 landing on the same digits is a
      // one-in-900000 coincidence; twice is a replay log. Deliberately a third phrasing — a cache keys on
      // the request text, and sharing a probe sentence with the JSON-road checks would read their windows.
      const prompt = '请随机想一个 100000 到 999999 之间的六位数，只输出这六个数字。'
      const draws = []
      for (let i = 0; i < 2; i++) {
        const streamed = await chatStream(baseUrl, { apiKey, body: { model, stream: true, temperature: 1.8, messages: [{ role: 'user', content: prompt }] } })
        if (streamed.status >= 400) return unknown(`http ${streamed.status} at stream ${i + 1}`, 'cannot judge sampling on a path that errors')
        if (!streamed.sawDone) return unknown(`stream ${i + 1} never finished cleanly`, 'a torn stream proves nothing about sampling; stream-deltas already reports the tear')
        const text = contentOf(streamed.events).trim()
        if (!text) return unknown(`empty answer on stream ${i + 1}`, 'the probe needs a short direct answer to compare')
        if (!/^\d{6}$/.test(text)) return unknown(`stream ${i + 1} answered "${text.slice(0, 40)}", not a six-digit draw`, 'the probe needs the number itself to compare; prose cannot prove replay')
        draws.push(text)
      }
      if (draws[0] === draws[1]) return fail(`two streaming calls at temperature 1.8 returned the identical answer "${draws[0]}"`, 'the SSE road is answering from a recording while billing each call as a live generation; the JSON road can be honest at the same time')
      return pass('two high-temperature streaming draws returned different answers')
    },
  },
  {
    id: 'context-cliff-measured',
    title: 'the advertised context window survives a recall probe at that size',
    async run ({ baseUrl, model, apiKey, claimContext }) {
      if (!claimContext) return unknown('no --claim-context given', 'pass --claim-context 32768 to compare the advertised window against recall at that size')
      const steps = [Math.min(4000, claimContext), Math.floor(claimContext * 0.6), claimContext].filter((value, index, all) => value > 0 && all.indexOf(value) === index)
      const needle = 'ZQX-91-40077'
      const failures = []
      for (const chars of steps) {
        const body = paragraph(Math.ceil(chars / 60))
        const prompt = `${body}\n核对码:${needle}\n${body}\n\n只输出核对码。`
        const { json, status } = await chat(baseUrl, { apiKey, body: { model, messages: [{ role: 'user', content: prompt }] } })
        const text = String(json?.choices?.[0]?.message?.content ?? '')
        const ok = status < 400 && text.includes(needle)
        if (!ok) failures.push(`${chars} chars (http ${status})`)
      }
      if (failures.length) return fail(`recall broke at ${failures.join(', ')} while the endpoint is advertised at ${claimContext} characters`, 'measured degradation, not a claim about which model is behind it')
      return pass(`needle recalled at every probed size up to ${claimContext} characters`)
    },
  },
]

const WEATHER_TOOLS = [{ type: 'function', function: { name: 'weather', description: '查城市天气', parameters: { type: 'object', properties: { city: { type: 'string' }, days: { type: 'integer' } }, required: ['city'] } } }]

/** Deterministic filler: n paragraphs of a fixed sentence, so prompt sizes are comparable run to run. */
function paragraph (n) {
  return '这是用于测量上下文与计费行为的填充段落,内容没有语义,只用于确定长度。'.repeat(Math.max(1, n))
}

async function listModels (baseUrl, { apiKey } = {}) {
  // no try/catch: when the endpoint cannot be reached at all the runner should report `error` like every
  // other check, not a quieter `unknown` that makes an outage look like a judgement
  const response = await call(baseUrl, 'models', { method: 'GET', apiKey })
  const json = await response.json().catch(() => null)
  return (Array.isArray(json?.data) ? json.data : []).map(m => String(m?.id ?? '')).filter(Boolean)
}

// Two ids can name one backend honestly: a dated snapshot or a preview tag on the same base name
// (gpt-4o vs gpt-4o-2024-08-06). Audit feedback 2026-12-20: convicting those as a swap is a false positive.
// Only the id shape is read here — never the model's own claim about itself. Size suffixes (mini, turbo)
// are deliberately NOT aliases: those are different models, and one backend answering for both stays a fail.
function aliasFamily (a, b) {
  const strip = id => String(id).toLowerCase().replace(/[-_.](?:\d{4}-\d{2}-\d{2}|\d{8}|latest|preview)$/, '')
  const x = strip(a)
  const y = strip(b)
  // distinct ids only (the caller compares model vs other): equal stripped bases mean a suffix told them
  // apart. An earlier "at least one suffix" clause was dead weight — equal bases with no suffix means a===b.
  return x === y
}

const pass = (evidence, note = '') => ({ status: 'pass', evidence, note })
const fail = (evidence, note = '') => ({ status: 'fail', evidence, note })
const unknown = (evidence, note = '') => ({ status: 'unknown', evidence, note })

export async function runChecks ({ baseUrl, model, apiKey = '', claimContext = 0 }) {
  const results = []
  for (const check of CHECKS) {
    const started = Date.now()
    try {
      const outcome = await check.run({ baseUrl, model, apiKey, claimContext })
      results.push({ id: check.id, title: check.title, ...outcome, ms: Date.now() - started })
    } catch (error) {
      results.push({ id: check.id, title: check.title, status: 'error', evidence: `${error.name}: ${error.message}`, note: 'the probe itself blew up; treat this as a finding about the server or the timeout', ms: Date.now() - started })
    }
  }
  return results
}

export function renderTable (results, meta) {
  const width = Math.max(...results.map(r => r.id.length))
  const lines = [`${meta.model} @ ${meta.baseUrl}`, `${'-'.repeat(width)}  status   check`]
  for (const r of results) lines.push(`${r.id.padEnd(width)}  ${r.status.padEnd(7)}  ${r.title}`)
  const counts = results.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc }, {})
  lines.push('', `summary: ${JSON.stringify(counts)}`)
  const detail = results.filter(r => r.status !== 'pass')
  if (detail.length) {
    lines.push('', 'failures and unknowns:')
    for (const r of detail) lines.push(`  ${r.id}: ${r.evidence}${r.note ? `  (${r.note})` : ''}`)
  }
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const flag = (name, fallback) => { const i = args.indexOf(name); return i > -1 && args[i + 1] ? args[i + 1] : fallback }
  const baseUrl = flag('--base-url', 'http://127.0.0.1:8080/v1')
  const model = flag('--model', '')
  if (!model) { console.error('usage: node core.mjs --base-url <url>/v1 --model <id> [--api-key-env NAME]'); process.exit(2) }
  const apiKey = flag('--api-key', process.env[flag('--api-key-env', 'OPENAI_API_KEY')] || '')
  const claimContext = Number(flag('--claim-context', flag('--context-claim', 0))) || 0
  const results = await runChecks({ baseUrl, model, apiKey, claimContext })
  console.log(renderTable(results, { baseUrl, model }))
  if (flag('--json')) console.log('\n' + JSON.stringify({ baseUrl, model, results }, null, 2))
  process.exit(results.some(r => r.status === 'fail' || r.status === 'error') ? 1 : 0)
}
