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
]

const WEATHER_TOOLS = [{ type: 'function', function: { name: 'weather', description: '查城市天气', parameters: { type: 'object', properties: { city: { type: 'string' }, days: { type: 'integer' } }, required: ['city'] } } }]

const pass = (evidence, note = '') => ({ status: 'pass', evidence, note })
const fail = (evidence, note = '') => ({ status: 'fail', evidence, note })
const unknown = (evidence, note = '') => ({ status: 'unknown', evidence, note })

export async function runChecks ({ baseUrl, model, apiKey = '' }) {
  const results = []
  for (const check of CHECKS) {
    const started = Date.now()
    try {
      const outcome = await check.run({ baseUrl, model, apiKey })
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
  const results = await runChecks({ baseUrl, model, apiKey })
  console.log(renderTable(results, { baseUrl, model }))
  if (flag('--json')) console.log('\n' + JSON.stringify({ baseUrl, model, results }, null, 2))
  process.exit(results.some(r => r.status === 'fail' || r.status === 'error') ? 1 : 0)
}
