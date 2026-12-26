# Security Policy

## What this tool touches

`model-x-ray` opens a connection to an inference endpoint and sends it a fixed set of probe prompts, then
reads back the wire response: headers, `model` field, tool-call framing, the usage block, SSE event order.
Two things follow from that, and they are the whole security story here.

**The probes go out over the network.** Every prompt this tool sends is a literal from
`xray/core.mjs` — canaries, fake system instructions, a needle string — none of it is your data, and the
tool has no code path that reads your files or your conversation history. But whoever operates the endpoint
sees exactly what was sent, and can log it. Do not add custom prompts containing secrets and then paste the
run output into an issue.

**It runs against somebody else's service.** Most public relays forbid automated probing in their terms.
You have two legitimate cases: an endpoint you operate, or one whose operator has agreed to be tested.
Anything else is a decision about your account and your agreement, not something this repository can
sanction for you. The tool deliberately sends a small number of requests and never retries, so a run is
easy to disclose honestly afterwards.

## Credentials

- The key is looked up **by variable name**: `--api-key-env NAME` reads `process.env[NAME]`, and the default
  name is `OPENAI_API_KEY`. That is the form to use. `--api-key <value>` also exists and works — but a key
  passed as an argument lands in your shell history and in the process table, so it is the documented way
  to leak one. The mock and `xray/matrix.mjs` resolve the key the same way, by env name.
- No key value appears in the report output. Checked rather than assumed: with a sentinel value exported as
  the key env, a full run against `xray/mock-server.mjs --profile one-backend-many-names` printed check ids,
  claims and diffs, and the sentinel appeared nowhere in it.
- Error text carries scheme and host only, never a full URL with a query string. Signed relay URLs can carry
  credentials in the query, and echoing one once is enough.
- `--show-prompt` / verbose output exists for diagnosing a failure and will print request bodies. Read it
  before publishing it; a response echo can contain content the endpoint returned to you.

## What a passing run does and does not prove

A green run means the endpoint satisfied the wire-shape contracts this tool checks. It does **not** mean:

- the endpoint is honest about what model it runs (several checks look for dishonesty; absence of a signal
  is not proof of none — see `ROADMAP.md` on what remains undetectable);
- the endpoint is safe to send real data to;
- future requests will behave the same (a relay can route you to a different backend per request).

Conversely a red run is a claim about the endpoint only as far as the check's own contract goes.
`docs/findings.md` records what each check actually measures, and a check that cannot distinguish two
situations says so in its own output rather than picking a verdict.

## False positives are a security concern here

A tool that accuses an honest provider is worse than no tool. When you believe a check convicted the wrong
endpoint, open an issue with the [false-positive template](.github/ISSUE_TEMPLATE/false-positive.md): the
check id, the full output block, and if you can, a recorded response body with the key material removed.
Every check is reproducible against `xray/mock-server.mjs`, so "the mock passes and the real one doesn't"
is itself evidence about the check, not just the endpoint.

## Reporting a vulnerability

Open a [security advisory](https://github.com/foxsave1015/model-x-ray/security/advisories/new) rather than a
public issue. The realistic exposure in this repository is a leak path: a code change that starts printing
the key it read, writing one to disk, or embedding a full URL with credentials in an error. If you find one,
say which field and which output path — that is enough to fix it fast.
