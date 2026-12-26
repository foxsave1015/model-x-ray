# Support

One-person experimental tool. No SLA. What is worth reporting, and what you can settle yourself in a
couple of minutes.

## Start with the mock, because it separates the two failure classes

```sh
node xray/mock-server.mjs --profile one-backend-many-names
node xray/core.mjs --base-url http://127.0.0.1:<port>/v1 --model mock-model
```

The mock ships several profiles, each a deliberate defect. If the x-ray catches the mock but disagrees with
what you saw from a real endpoint, the interesting question is about **the check**, not the provider — and
that is a bug worth opening. If it catches the mock and agrees with your endpoint, there is nothing to
report: the tool is doing its job and the endpoint is the finding.

## Exit codes are the contract

| code | meaning |
|---|---|
| 0 | every check passed |
| 1 | at least one check failed — the interesting case |
| 2 | unreachable: DNS, TLS, connection refused, non-JSON answer |

So `2` is not a verdict about the provider's honesty, it is a transport problem. Check base URL path
(`/v1` or not), the key env name, and whether the endpoint speaks SSE at all.

## When you report something

Include:

- the commit or npm version, your OS, and `node --version`;
- the exact command **with the key and any token-shaped path removed** — the base URL host is enough;
- the whole output block for the failing check, including the parenthetical: that text is the claim being
  made, and paraphrasing it loses the point;
- whether `scripts/mutation-test.mjs` passes on your checkout (it plants defects and requires the suite to
  catch them; if it does not, something in the environment changed the answer).

Two issue templates exist because the two complaints are different:
[bad-endpoint](.github/ISSUE_TEMPLATE/bad-endpoint.md) for "this provider is cheating", and
[false-positive](.github/ISSUE_TEMPLATE/false-positive.md) for "this check is wrong". Use the second one if
you think the tool got it wrong — those reports are what keep a diagnostic honest.

## What support does not include

- **Interpreting your provider relationship.** This tool reports wire facts. Whether they breach the
  provider's advertised terms is a contract question, and I am not the party to it.
- **Diagnosing your gateway, proxy or VPN.** If a run exits `2`, the failure is in the path between you and
  the endpoint. `curl -s <base>/v1/models` will usually tell you faster than an issue will.
- **Feature requests for checks that cannot work.** Some cheats are not observable from a single client —
  a provider that swaps backends per request, or that answers a probe differently than real traffic.
  `ROADMAP.md` lists what stays undetectable and why. Asking for "a check for that" is asking for something
  no client-side tool can do.
- **Help running this against an endpoint you are not entitled to test.** See `SECURITY.md`.

## Where the reasoning lives

`docs/findings.md` is the measured evidence behind individual checks. `DISCLAIMER.md` states the limits of
what any of this proves. If you disagree with a design decision, a discussion is a better venue than an
issue: most of the odd-looking behaviour here has a specific failure behind it, recorded in the commit that
introduced it.
