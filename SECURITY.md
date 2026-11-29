# Security Policy

`@bymax-one/nest-core` ships an error-envelope exception filter, a request-timing
middleware, pagination helpers, health endpoints, and an optional Prometheus
metrics endpoint that downstream applications rely on to avoid leaking
sensitive data through error responses, health checks, or metrics output. We
take vulnerability reports seriously and triage them ahead of feature work.

## Supported versions

Security patches are issued for the most recent minor on the active `1.x` line.

| Version | Status                             |
| ------- | ---------------------------------- |
| `1.6.x` | Supported, receives security fixes |
| `< 1.6` | Not supported, upgrade to `1.6.x`  |

Only the latest minor is supported. Earlier versions receive no security fixes
and no backports: upgrade to the latest `1.6.x` release.

## Reporting a vulnerability

**Do not report security issues through public GitHub Issues, Discussions, or
pull requests.** Public reports give attackers a window between disclosure and
patch deployment.

Use GitHub **Private Vulnerability Reporting**, which is enabled on this
repository:

[Open a private security advisory](https://github.com/bymaxone/nest-core/security/advisories/new)

If you cannot use the GitHub form (e.g., you do not have an account), email
**support@bymax.one** with `[security] @bymax-one/nest-core` in the subject
line.

### What to include

A useful report contains:

- A clear description of the vulnerability and its impact (CIA triad, confidentiality, integrity, availability)
- Step-by-step reproduction against the latest `1.6.x` release
- The affected subpath
- A suggested fix or mitigation, if you have one
- Whether you would like to be credited in the published advisory (and how, name, handle, affiliation)

### Response timeline

| Phase                                   | Target                                |
| --------------------------------------- | ------------------------------------- |
| Acknowledgement of receipt              | within **72 hours**                   |
| Initial assessment and severity rating  | within **7 days**                     |
| Coordinated fix for **Critical / High** | within **90 days** of acknowledgement |
| Coordinated fix for **Medium / Low**    | best effort, tracked in advisory      |

We follow [coordinated vulnerability disclosure](https://en.wikipedia.org/wiki/Coordinated_vulnerability_disclosure)
and publish the advisory only after a fixed version is on npm, unless active
exploitation forces an earlier publication.

Reporters are credited in the GitHub Security Advisory and CHANGELOG entry
unless they request anonymity.

## In-scope vulnerabilities

The following classes are explicitly in scope:

- **Error-detail leakage** - any path where the error envelope exposes an internal message, stack trace, or other sensitive detail outside of an explicit, documented `exposeInternals` opt-in
- **Health or metrics data exposure** - a health indicator or metrics label that leaks credentials, tenant identifiers, or other sensitive data through the health or metrics endpoints
- **Correlation-id spoofing** - injection of crafted correlation identifiers through user-controlled headers that bypasses the correlation provider's validation
- **Cursor tampering** - a pagination cursor that can be crafted to bypass ordering guarantees or read data outside the intended page
- **Bundle supply-chain integrity** - compromised dependency, malicious typosquat, tampered release artifact
- **CodeQL `security-extended` alerts** - anything the automated scan surfaces in the Security tab

## Threat model: same-process code

Code that runs in the host process is trusted, as it is in Node itself: it can already read the
environment, the file system and every object the process holds. The in-process guards of this package
(the `Object.prototype` guard, the watched built-ins, the checks around awaited promises) are best-effort
defences against accidents and pollution by a dependency, not a security boundary against code that
chooses to subvert the process. A report whose attacker must first run code in the host process, to
replace a built-in or plant a name on a prototype, is therefore not a vulnerability in this package.
Known limit: the guards watch the built-ins and prototypes listed in `src/object-prototype.ts`. Of `Object`, `Reflect`, `Array` and `JSON` they compare the bindings, not their static methods. Only the CORS, request deadline and metrics scrape decisions consult them; the `bodyDepth` guard, the key of `./idempotency`, the cursor decode of `./pagination` and every step that runs after your own code call live built-ins, so code that replaced one of them can change what those steps produce.

## Out of scope

These are not vulnerabilities in `@bymax-one/nest-core` itself:

- Issues only reproducible in a version older than `1.6.0`, which is not supported
- Misconfigurations in the **consuming application** (e.g., explicitly enabling `exposeInternals` in production) unless they reproduce with the documented default configuration
- Issues in optional peer dependencies (`prom-client`) when the upstream maintainer has already accepted them or when the dependency is not exercised by the library
- Self-XSS, social engineering, denial of service via legitimate authenticated load
- Theoretical attacks without a practical demonstration

## Security best practices for consumers

Pin the package to an exact version in production, verify the publish
provenance (`npm audit signatures`), keep `exposeInternals` disabled outside
local development, and subscribe to the repository's security advisories so
you receive notifications when a CVE is published.

## Acknowledgements

We are grateful to the security community and to every reporter who takes the
time to investigate and disclose responsibly.
