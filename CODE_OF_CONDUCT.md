# Contributor Covenant Code of Conduct

## Our pledge

This repository exists because somebody cheated a customer and the evidence was on the wire where nobody
looked. We would rather be precise about that than dramatic. Contributors and maintainers agree to argue
about measurements, not about motives.

## Standards

Behaviour we expect:

- **A verdict names its evidence.** Saying "this relay is lying" requires the check id and the output
  block. Saying "the model field did not echo the id I requested" is a finding; the first one is a story.
- **False positives cost more than false negatives.** A tool that accuses an honest provider damages the
  thing it exists to protect. Reports that a check is wrong are treated as high priority, not as complaints.
- **Do not turn diagnostics into attacks.** This tool sends a handful of requests and never retries. Using
  it as a load generator, or running it against an endpoint you have no agreement to test, is out of scope
  and out of conduct.
- **No doxxing of providers.** Relays are run by people. Report the behaviour, not the operator's identity,
  payment details or personal infrastructure.

Behaviour we do not accept: harassment, publishing someone's API key or signed URL — including in your own
issue body, which is why every example here is redacted — and using the issue tracker as a venue for
vendor disputes that belong in a contract.

## Enforcement

Report to the maintainer through a
[security advisory](https://github.com/foxsave1015/model-x-ray/security/advisories/new) or privately by
email if you need discretion. Single-maintainer project: the maintainer decides and will say so plainly
rather than hiding behind a committee. Consequences range from a request to reword a comment, to removing a
contribution, to a ban.

## Attribution

Adapted from the [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/),
with the pledge and standards rewritten for what this project actually argues about.
