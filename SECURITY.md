# Security Policy

## Reporting a vulnerability

Please do not open a public issue for security problems. Use the repository’s
**Security → Report a vulnerability** flow to open a private GitHub security
advisory.

Include:

- affected endpoint or component
- reproduction steps
- impact, especially any cross-user data exposure
- whether a Lichess token, session cookie, or database cache is involved

You should receive an acknowledgement within a reasonable time. Please allow
time for a fix and deployment before public disclosure.

## Scope

In scope includes authentication/session handling, CSRF, encrypted Lichess
tokens, cross-user isolation, shared cache poisoning, puzzle solution leakage,
SQL handling, Docker/CI secrets, and the Caddy/deployment configuration.

Out of scope includes Lichess’s own service, findings that require a compromised
browser or server, and scanner reports without a demonstrable impact.

## Operational expectations

- Lichess tokens are encrypted at rest and never sent to the browser.
- Session cookies are HttpOnly and SameSite=Lax.
- Mutating API calls require the CSRF header or a matching Origin.
- Shared explorer/eval caches contain no user identity.
- Account deletion cascades all user-owned rows and revokes the Lichess token.
