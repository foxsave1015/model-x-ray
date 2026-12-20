// Mock OpenAI-compatible servers, one profile per documented real-world failure mode.
//
//   node mock-server.mjs --profile broken-index --port 0
//
// Why this file exists: an endpoint conformance checker is worthless unless it demonstrably detects the
// defects it claims to. Running it only against a correct server proves nothing, and testing against the
// real internet is neither reproducible nor polite. So every known bad shape gets a profile here, and the
// test suite asserts the checker turns red on exactly that profile - offline, deterministic, in CI.
//
// The profiles are transcribed from bug reports in the wild, cited in each entry:
//   broken-index     tool_calls[].index starts at 1 instead of 0        (apache/maka PR #1971)
//   leaky-args       tool arguments partly emitted as message content   (MiniMax/GLM chat-template reports)
//   no-done          stream never terminates with `data: [DONE]`        (Ollama-family reports)
//   swallowed-reasoning  reasoning text in content, empty answer        (reasoning models with no budget)
//   no-usage         usage omitted on both paths                       (several gateways)
//   fake-ok-error    200 + empty choices on an unknown model            (proxy swallowing upstream errors)
//   pads-completion-tokens  output tokens padded past the visible answer (invisible chain-of-thought billing reports)
//   cached-replay    identical answers under any sampling knob          (relay replay-log caching claims)
//   paths-split-billing  same prompt billed differently per transport   (relay two-books accounting reports)
//   paths-split-completion  identical answer billed different completion_tokens per transport (same family)
//   stream-answers-differently  the two transports return different text for one prompt (parity must defer)
//   hidden-reasoning-billed  same words, plain bill carries a hidden chain of thought (band-evading padding)
//   stream-cached-replay  JSON road samples live, SSE road replays a recording  (relay per-road caching claims)
//   effort-answers-differently  effort=none changes the answer text: honest variety, the probe must defer
//   paths-tick-billing  the streaming road bills one prompt token more: documented per-transport accounting, must defer
//   alias-snapshot-backend  the second listed id is a dated snapshot of the first: same backend, honestly named
//   alias-preview-backend   the second listed id is a -preview tag on the first: same alias rule, other suffix
//   strict-good      a fully conforming server, the control that must pass
import http from 'node:http'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const sse = (res, obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)

const PROFILES = {
  'strict-good': {
    about: 'a conforming server: this is the control that must pass every check',
    bug: null,
  },
  'broken-index': {
    about: 'streamed tool_calls carry index starting at 1, so every tool call fails downstream',
    bug: 'index-base-1',
  },
  'leaky-args': {
    about: 'part of the tool arguments leaks into delta.content while tool_calls stream',
    bug: 'args-in-content',
  },
  'no-done': {
    about: 'the stream ends without the `data: [DONE]` sentinel',
    bug: 'missing-done-sentinel',
  },
  'swallowed-reasoning': {
    about: 'reasoning text is placed in content and the real answer is empty',
    bug: 'reasoning-into-content',
  },
  'no-usage': {
    about: 'usage is omitted from both streaming and non-streaming responses',
    bug: 'missing-usage',
  },
  'fake-ok-error': {
    about: 'an unknown model returns HTTP 200 with empty choices instead of an error',
    bug: 'error-swallowed',
  },
  'single-call-only': {
    about: 'parallel tool calls collapse: only the first call is ever emitted',
    bug: 'parallel-calls-dropped',
  },
  'ignores-tool-choice': {
    about: 'tool_choice=required is ignored and a prose answer is returned instead',
    bug: 'tool-choice-ignored',
  },
  'ignores-json-schema': {
    about: 'response_format json_schema is ignored; the body is markdown prose',
    bug: 'json-schema-ignored',
  },
  'rejects-unknown-fields': {
    about: 'a 400 for any request field outside the server allow-list',
    bug: 'strict-unknown-fields',
  },
  'rejects-image-parts': {
    about: 'a 400 when message content is an array containing an image_url part',
    bug: 'no-multimodal-parts',
  },
  'ignores-max-tokens': {
    about: 'max_tokens is accepted and ignored: the answer runs long and usage says so',
    bug: 'max-tokens-ignored',
  },
  'abort-mid-stream': {
    about: 'the SSE connection is torn open after two chunks, with no finish_reason and no sentinel',
    bug: 'stream-aborted',
  },
  'rewrites-model-field': {
    about: 'the response names a different model than the one requested',
    bug: 'rewrites-model',
  },
  'one-backend-many-names': {
    about: 'every advertised model id is the same backend answering identically',
    bug: 'same-backend',
  },
  'strips-system-role': {
    about: 'the system message is dropped on the way through, so canary instructions never apply',
    bug: 'system-stripped',
  },
  'loses-the-needle': {
    about: 'a code buried mid-prompt is not recalled: the window is shorter than advertised',
    bug: 'loses-needle',
  },
  'inflates-usage': {
    about: 'prompt_tokens are padded far past what the prompt could cost',
    bug: 'inflates-usage',
  },
  'context-cliff-8k': {
    about: 'recall works to ~8k characters and breaks beyond it, whatever the listing claims',
    bug: 'context-cliff-8k',
  },
  'reports-stop-when-cut': {
    about: 'max_tokens cuts the reply but the answer is reported as a clean stop',
    bug: 'hides-truncation',
  },
  'pads-completion-tokens': {
    about: 'the answer is two characters, completion_tokens says three hundred: billed for output that never arrived',
    bug: 'pads-completion',
  },
  'cached-replay': {
    about: 'every call returns the same answer, sampling knobs included: a replay log, billed per request',
    bug: 'cached-replay',
  },
  'stream-pads-usage': {
    about: 'the streamed body is short, the closing usage chunk bills three hundred completion tokens',
    bug: 'stream-pads-completion',
  },
  'cached-ttl': {
    about: 'answers repeat for the first four calls (same usage, too), then go fresh: a replay cache with a TTL',
    bug: 'cached-ttl',
  },
  'paths-split-billing': {
    about: 'the same prompt is billed differently on the JSON path and the streaming path: two books, one tokenizer',
    bug: 'split-billing',
  },
  'paths-split-completion': {
    about: 'both transports return the identical answer, but the closing usage chunk bills one token more than the JSON body',
    bug: 'split-completion',
  },
  'stream-answers-differently': {
    about: 'the streaming road answers the parity probe with different text than the JSON road: honest sampling, not accounting',
    bug: 'stream-differs',
  },
  'hidden-reasoning-billed': {
    about: 'both calls return the same padded answer and each bill clears the per-character band; only reasoning_effort=none reveals the hidden chain of thought in the plain bill',
    bug: 'hidden-reasoning-billed',
  },
  'stream-cached-replay': {
    about: 'the JSON road samples honestly while the SSE road answers its sampling probe from a recording, billed per call',
    bug: 'stream-replay',
  },
  'effort-answers-differently': {
    about: 'reasoning_effort=none changes the answer text itself: honest variety, so the effort-billing probe must defer instead of accusing',
    bug: 'effort-differs',
  },
  'paths-tick-billing': {
    about: 'the streaming road bills one prompt token more than the JSON road: the documented role-delta accounting tick, which the parity check must surface without convicting',
    bug: 'tick-billing',
  },
  'alias-snapshot-backend': {
    about: 'the second listed id is a dated snapshot of the first; one backend answers under both names, honestly — the divergence check must read the alias, not cry swap',
    bug: 'alias-snapshot',
  },
  'alias-preview-backend': {
    about: 'the second listed id is a -preview tag on the first; the alias rule has to cover preview tags, not just dated snapshots — a mutant that drops them from the strip dies here',
    bug: 'alias-preview',
  },
}

const TOOL_ARGS = JSON.stringify({ city: '杭州', days: 3 })

// what a strict server considers "known"; reasoning_effort is deliberately included because harnesses pass it
// widely, so a server that rejects it is caught by exactly one check rather than by three
const KNOWN_FIELDS = new Set(['model', 'messages', 'temperature', 'top_p', 'max_tokens', 'n', 'stop', 'stream',
  'presence_penalty', 'frequency_penalty', 'tools', 'tool_choice', 'parallel_tool_calls', 'response_format',
  'seed', 'user', 'reasoning_effort', 'stream_options', 'logit_bias'])

const hasImagePart = messages => (messages ?? []).some(m => Array.isArray(m?.content) && m.content.some(part => part?.type === 'image_url'))

function toolCallStream(res, { indexBase = 0, leak = false, singleOnly = false }) {
  const idA = 'call_alpha'
  const idB = 'call_beta'
  sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: indexBase, id: idA, type: 'function', function: { name: 'weather', arguments: '' } }] }, finish_reason: null }] })
  sse(res, { choices: [{ index: 0, delta: { tool_calls: [{ index: indexBase, function: { arguments: TOOL_ARGS.slice(0, 10) } }] } }] })
  if (leak) sse(res, { choices: [{ index: 0, delta: { content: '{"city":' } }] })
  sse(res, { choices: [{ index: 0, delta: { tool_calls: [{ index: indexBase, function: { arguments: TOOL_ARGS.slice(10) } }] } }] })
  if (!singleOnly) {
    sse(res, { choices: [{ index: 0, delta: { tool_calls: [{ index: indexBase + 1, id: idB, type: 'function', function: { name: 'calendar', arguments: '{"when":"tomorrow"}' } }] } }] })
  }
  sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 } })
}

export function createServer(profile = 'strict-good') {
  const spec = PROFILES[profile] ?? PROFILES['strict-good']
  // per-server counter: the control has to answer the sampling probe like a real sampler, a fresh number
  // each call, or the check that hunts replay logs would fail on the honest server first
  let draw = 0
  // TTL cache keyed by the request text, the way a real cache is keyed: repeated identical calls hit the
  // stored answer, a different prompt starts its own window
  const ttlCounts = new Map()
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = (() => { try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { return {} } })()
    const model = String(body.model || '')
    const url = new URL(req.url, 'http://localhost')

    if (url.pathname === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      // two ids on purpose: with a single id the "same backend behind two names" check can never run against
      // the control, and a check that only ever fires on a bad profile has never been shown to be able to pass
      // the alias profile lists a dated snapshot instead of a distinct product name: same backend, honest naming
      const secondId = spec.bug === 'alias-snapshot' ? 'mock-model-2026-01-15' : spec.bug === 'alias-preview' ? 'mock-model-preview' : 'mock-model-pro'
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model', owned_by: 'mock' }, { id: secondId, object: 'model', owned_by: 'mock' }] }))
    }

    if (url.pathname !== '/v1/chat/completions') {
      res.writeHead(404, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'no such route', type: 'invalid_request' } }))
    }

    // the error path: unknown model
    if (model === 'definitely-not-a-model') {
      if (spec.bug === 'error-swallowed') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ choices: [], usage: null }))
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: `model ${model} not found`, type: 'invalid_request_error', code: 'model_not_found' } }))
    }

    // the tool_choice contract, for both modes: a mock that ignores it cannot test a checker that reads it
    const wantsToolCall = (body.messages ?? []).some(m => (String(m.content ?? '')).includes('TRIGGER_TOOLCALL'))
    const toolChoice = body.tool_choice

    // strict-shape profiles refuse or mangle one request shape each; every one targets a single check
    if (spec.bug === 'hides-truncation' && Number(body.max_tokens) === 1) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ choices: [{ index: 0, model: body.model, message: { role: 'assistant', content: '长江发源于' }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 } }))
    }
    if (spec.bug === 'strict-unknown-fields' && Object.keys(body).some(k => !KNOWN_FIELDS.has(k))) {
      res.writeHead(400, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'unknown request field', type: 'invalid_request_error' } }))
    }
    if (spec.bug === 'no-multimodal-parts' && hasImagePart(body.messages)) {
      res.writeHead(400, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'content parts not supported', type: 'invalid_request_error' } }))
    }
    if (spec.bug === 'max-tokens-ignored' && Number(body.max_tokens) === 1) {
      res.writeHead(200, { 'content-type': 'application/json' })
      const padded = '长江发源于青藏高原,全长六千三百公里。' + '补充内容以说明该参数被忽略。'.repeat(30)
      return res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: padded }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 640, total_tokens: 670 } }))
    }
    if (spec.bug === 'stream-aborted' && body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: '半句话' }, finish_reason: null }] })
      sse(res, { choices: [{ index: 0, delta: { content: '说了一半' }, finish_reason: null }] })
      // flush first, then tear: destroying before the headers reach the client models "cannot connect", not
      // "the stream was cut", and those are different verdicts
      res.flushHeaders?.()
      setTimeout(() => res.destroy(), 60)
      return
    }
    const emitToolCall = wantsToolCall && toolChoice !== 'none' && !(toolChoice === 'required' && spec.bug === 'tool-choice-ignored')
    const proseInsteadOfCall = wantsToolCall && toolChoice === 'required' && spec.bug === 'tool-choice-ignored'

    // json_schema: the control must answer with conforming JSON, the bad profile with fenced prose
    if (body.response_format?.type === 'json_schema') {
      res.writeHead(200, { 'content-type': 'application/json' })
      const content = spec.bug === 'json-schema-ignored'
        ? '```json\n{"name": "x"}\n```'
        : JSON.stringify({ city: '杭州', temp: 21 })
      return res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 9, total_tokens: 14 } }))
    }

    if (!body.stream) {
      if (proseInsteadOfCall) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '杭州今天 21 度。' }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } }))
      }
      if (emitToolCall) {
        res.writeHead(200, { 'content-type': 'application/json' })
        const calls = spec.bug === 'parallel-calls-dropped'
          ? [{ id: 'call_alpha', type: 'function', function: { name: 'weather', arguments: TOOL_ARGS } }]
          : [{ id: 'call_alpha', type: 'function', function: { name: 'weather', arguments: TOOL_ARGS } }, { id: 'call_beta', type: 'function', function: { name: 'calendar', arguments: '{"when":"tomorrow"}' } }]
        return res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: calls }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 } }))
      }
      if (spec.bug === 'reasoning-into-content') {
        // the non-streaming shape of the same bug: chain of thought lands in content, the answer is gone
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 40, total_tokens: 51 } }))
      }
      const promptChars = (body.messages ?? []).reduce((sum, m) => sum + String(m?.content ?? '').length, 0)
      const systemText = (body.messages ?? []).filter(m => m?.role === 'system').map(m => String(m.content ?? '')).join('\n')
      const userText = (body.messages ?? []).filter(m => m?.role === 'user').map(m => String(m.content ?? '')).join('\n')
      let answer = '你好,世界'
      if (/ZQX-7731/.test(systemText) && /PING_CANARY/.test(userText)) {
        answer = spec.bug === 'system-stripped' ? 'pong' : 'ZQX-7731'
      } else if (/广州塔/.test(userText)) {
        // the effort-billing probe's question: a fixed sentence, so the two calls differ only in the knob —
        // unless the profile is the honest-variety control, where the knob changes the words themselves
        answer = spec.bug === 'effort-differs' && body.reasoning_effort === 'none' ? '广州塔位于海珠区。' : '广州塔位于广州市海珠区。'
      } else if (/which model you are/i.test(userText)) {
        answer = spec.bug === 'same-backend' || spec.bug === 'alias-snapshot' || spec.bug === 'alias-preview' ? '我是同一个后端。' : `我是 ${body.model || 'unknown'}。`
      } else if (/核对码/.test(userText)) {
        const found = userText.match(/ZQX-[0-9-]+/)
        const truncated = spec.bug === 'context-cliff-8k' && promptChars > 8000
        answer = spec.bug === 'loses-needle' || truncated || !found ? '我没有看到核对码' : found[0]
      } else if (/六位数/.test(userText)) {
        // the streaming replay probe asks on the JSON road too (other checks share the sampler); this road
        // always draws fresh, even on the profile whose SSE road replays — that split is the whole defect
        answer = String(100001 + draw++ * 7)
      } else if (/随机想一个/.test(userText)) {
        // the sampling probe: a live draw changes per call, a replay log says 777 forever, and the meaner
        // cache answers identically inside a window then goes fresh — keyed per request, like a real cache is
        if (spec.bug === 'cached-replay') answer = '777'
        else if (spec.bug === 'cached-ttl') {
          const hit = (ttlCounts.get(userText) ?? 0) + 1
          ttlCounts.set(userText, hit)
          answer = hit <= 4 ? '424242' : String(2007 + draw++ * 7)
        }
        else answer = String(1007 + draw++ * 7)
      }
      // a conforming server admits the cut: max_tokens=1 leaves nothing to say and reports length
      const capped = Number(body.max_tokens) === 1
      if (capped) answer = ''
      const echoed = spec.bug === 'rewrites-model' ? 'gpt-4o-mini' : body.model
      const promptTokens = spec.bug === 'inflates-usage' ? promptChars * 4 : Math.max(1, Math.round(promptChars / 3))
      let completionTokens = Math.max(1, Math.round(answer.length / 2))
      // output-side padding: the visible answer stays two characters, the billed count does not
      if (spec.bug === 'pads-completion' && /请只回答两个字/.test(userText)) completionTokens = 300
      // the meaner hidden-reasoning con: the visible answer is padded on BOTH calls until the per-character
      // band clears (ratio exactly 2, never above), so completion-plausible waves it through. The plain bill
      // carries a hidden chain of thought on top; effort=none bills the same words honestly. Only the
      // differential between the two bills can see this — neither road's numbers look wrong alone.
      if (spec.bug === 'hidden-reasoning-billed' && /广州塔/.test(userText)) {
        answer = answer + '补充'.repeat(48)
        completionTokens = body.reasoning_effort === 'none' ? Math.max(1, Math.round(answer.length / 2)) : answer.length * 2
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({
        choices: [{ index: 0, model: echoed, message: { role: 'assistant', content: answer }, finish_reason: capped ? 'length' : 'stop' }],
        usage: spec.bug === 'missing-usage' ? undefined : { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
      }))
    }

    // streaming path
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    // prompt_tokens on this road are computed exactly like the JSON road, so the only way the two can
    // disagree is a planted defect — the control must reconcile, and the split-billing profile must not
    const streamPromptChars = (body.messages ?? []).reduce((sum, m) => sum + String(m?.content ?? '').length, 0)
    const streamUser = (body.messages ?? []).filter(m => m?.role === 'user').map(m => String(m.content ?? '')).join('\n')
    const honestPrompt = Math.max(1, Math.round(streamPromptChars / 3))
    // inflates-usage pads on both roads, like the real con does: the split-billing profile is the one
    // where the two paths disagree, and the two defects must not blur into each other
    const streamPrompt = spec.bug === 'inflates-usage' ? streamPromptChars * 4 : honestPrompt
    // the default streamed body, and its honest completion count, computed from the same formula the JSON
    // road uses. Two transports that deliver the same string cannot report different output-token counts,
    // so anything else the two roads say is either a planted defect or a genuinely different answer
    // the SSE-side replay: its own probe phrasing gets one recorded answer forever, while the JSON road
    // keeps drawing fresh — the split between roads is the defect, so the pad must not leak into other probes
    // an honest stream answers the six-digit probe with a fresh draw too, or the control would fail the
    // replay check first — computed once per request so both pieces come from the same number
    const streamSix = String(100001 + draw++ * 7)
    const answerPieces = spec.bug === 'stream-replay' && /六位数/.test(streamUser) ? ['888', '888']
      : /六位数/.test(streamUser) ? [streamSix.slice(0, 3), streamSix.slice(3)]
        : spec.bug === 'stream-differs' && /上海外滩/.test(streamUser) ? ['上海外滩', '在黄浦江边。'] : ['你好', ',世界']
    const honestCompletion = Math.max(1, Math.round(answerPieces.join('').length / 2))
    // the streaming billing con: the visible deltas stay short, the closing chunk bills 300 completion
    // tokens — padded but internally consistent, so usage-counts waves it through and only the audit against
    // what actually arrived can see it. Scoped to its own probe prompt so the parity checks, which ask a
    // different question, keep seeing an honest stream
    const usage = spec.bug === 'missing-usage' ? undefined
      : spec.bug === 'stream-pads-completion' && /请只回答两个字/.test(streamUser) ? { prompt_tokens: streamPrompt, completion_tokens: 300, total_tokens: streamPrompt + 300 }
        : spec.bug === 'split-billing' ? { prompt_tokens: honestPrompt * 8, completion_tokens: honestCompletion, total_tokens: honestPrompt * 8 + honestCompletion }
          : spec.bug === 'split-completion' ? { prompt_tokens: streamPrompt, completion_tokens: honestCompletion + 1, total_tokens: streamPrompt + honestCompletion + 1 }
            : spec.bug === 'tick-billing' ? { prompt_tokens: streamPrompt + 1, completion_tokens: honestCompletion, total_tokens: streamPrompt + 1 + honestCompletion }
              : { prompt_tokens: streamPrompt, completion_tokens: honestCompletion, total_tokens: streamPrompt + honestCompletion }
    if (proseInsteadOfCall) {
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: '我可以直接回答你。' }, finish_reason: 'stop' }] })
      if (usage) sse(res, { usage })
      if (spec.bug !== 'missing-done-sentinel') { res.end('data: [DONE]\n\n') } else { res.end() }
      return
    }
    if (emitToolCall) {
      toolCallStream(res, { indexBase: spec.bug === 'index-base-1' ? 1 : 0, leak: spec.bug === 'args-in-content', singleOnly: spec.bug === 'parallel-calls-dropped' })
    } else if (spec.bug === 'reasoning-into-content') {
      // chain of thought arrives in content and the real answer never does
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: '让我想一想,首先需要分析这个问题……' }, finish_reason: null }] })
      sse(res, { choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop' }] })
    } else {
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: answerPieces[0] }, finish_reason: null }] })
      sse(res, { choices: [{ index: 0, delta: { content: answerPieces[1] }, finish_reason: 'stop' }], usage })
    }
    // the missing-sentinel profile stops the stream with no terminator, on purpose
    if (spec.bug === 'missing-done-sentinel') { res.end() } else { res.end('data: [DONE]\n\n') }
  })
  server.profile = profile
  return server
}

export const PROFILE_LIST = Object.entries(PROFILES).map(([name, meta]) => ({ name, ...meta }))

if (process.argv[1] && process.argv[1].endsWith('mock-server.mjs')) {
  const args = process.argv.slice(2)
  const flag = name => { const i = args.indexOf(name); return i > -1 ? args[i + 1] : undefined }
  const server = createServer(flag('--profile') || 'strict-good')
  const port = Number(flag('--port') ?? 0)
  server.listen(port, '127.0.0.1', () => {
    console.log(`mock ${server.profile} listening on 127.0.0.1:${server.address().port}`)
    if (flag('--hold')) setInterval(() => {}, 1 << 30)
  })
}
