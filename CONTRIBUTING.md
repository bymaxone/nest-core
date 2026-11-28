# Contributing to @bymax-one/nest-core

Thank you for your interest in contributing! This document describes the workflow
and quality gates for this library. By participating, you agree to abide by our
[Code of Conduct](./CODE_OF_CONDUCT.md).

## Reporting security issues

**Do not open public issues for security vulnerabilities.** Follow the private
reporting process described in [SECURITY.md](./SECURITY.md).

## Prerequisites

- Node.js >= 24
- pnpm 11.20.0 (`corepack enable`; the `packageManager` field pins it)

## Getting started

```bash
pnpm install
pnpm build
```

## Development workflow

This is a published npm library, not an application. Keep `dependencies` empty,
everything ships as a `peerDependency` or a `node:` builtin.

1. Create a branch from `main`.
2. Make your change; add or update co-located `*.spec.ts` unit tests (TDD,
   100% coverage is a hard gate, not a target). A cross-feature change (one
   that touches how features interact through `BymaxCoreModule`) also needs
   an end-to-end suite under `test/e2e/*.e2e-spec.ts`, driven against the
   fixture in `test/e2e/fixture/app.fixture.ts`.
3. Run the full verification suite before opening a PR.

## Verification, run before every PR

```bash
pnpm typecheck && pnpm lint && pnpm test:cov:all && pnpm test:e2e && pnpm build && pnpm size && pnpm dogfood
```

All of the following must pass:

- **Typecheck**, `tsc --noEmit` (strict, zero errors)
- **Lint**, ESLint (zero `any`, import order, security rules), covering `src/`, `scripts/`, and `test/`
- **Coverage**, 100% statements / branches / functions / lines on the unit suites
- **End-to-end**, `pnpm test:e2e`: the fixture application against both registration paths, run with the bounded worker pool in `jest.e2e.config.ts`, never in parallel with the unit suite
- **Build**, tsup produces ESM + CJS + `.d.ts` for every subpath
- **Size**, every subpath stays within the budget in `scripts/check-size.mjs`
- **Dogfood**, every subpath resolves in ESM and CJS from the packed tarball
- **File length**, `pnpm check:file-length`: a tracked source file over 800 lines fails unless `scripts/file-length-baseline.json` lists it, and that list can only shrink; on a pull request it is also compared with the base branch's list
- **Secret scan**, TruffleHog in CI: a string one of its detectors matches fails it, verified or not, in source, tests and documentation alike, so compose a fixture credential from parts. `pnpm check:trufflehog-version` fails when the scanner image the job runs differs from the release its action pin names
- **Consumer runtime**, `pnpm check:runtime`: the packed tarball is laid out the way npm would, every subpath is loaded in ESM and CJS, the optional peers are asserted to stay unloaded, and a real application is booted across two entries — registered from the package root, then driven through `applyBymaxOpenApi` from the `./openapi` subpath. Nothing that runs against `src/` can see a defect that only exists once the code is bundled, so this gate is the only one that observes what a consumer observes

Every script that runs Jest, and the Stryker test runner, start Node with `--experimental-vm-modules`, and need Node 24.9 or later to do so (measured on the e2e suite: 24.8 fails, 24.9 passes). Some dependencies of the suites ship as ES modules only: the Fastify adapter reaches `path-to-regexp` 9 through `@fastify/middie`, and the Fastify e2e specs reach `cookie` 2 through `light-my-request`. Jest refuses to `require` an ES module without the flag. `pnpm lint` fails when a script that names Jest differs from the ones pinned in `scripts/check-esm-flag.test.mjs`, or `stryker.config.json` drops the flag. If Node or Jest changes the flag, the Fastify suites fail with `Must use import to load ES Module`; that is this setup breaking, not a defect in the library. Drop the flag, and that check, when Jest loads ES-only dependencies without it.

Mutation testing (`pnpm mutation`) is a **release gate**, run manually before
tagging a version, never on every PR.

Stryker neither removes a single entry of an `as const` value table nor changes a number in it. `scripts/mutate-const-tables.mjs` does, one entry at a time, against a test command you give it. It counts a mutant as killed only when the command prints a test summary with a failed test, as Jest does; a crash, a timeout or a suite that fails to load is listed apart. It is a development tool, not a CI step; its header has the usage. After changing it, run `node --test scripts/mutate-const-tables.test.mjs`, which `pnpm test` does not run.

### Before a major

The DI tokens in `src/core.tokens.ts` are minted with `Symbol.for` against the
runtime's global symbol registry, and their keys carry no version. Every copy of
this package loaded into one process therefore shares those identities, which is
what makes a duplicated install of the same major harmless — and what makes a
mixed-major process silently wrong, since a consumer of one major would resolve a
value registered by another against a contract it does not know.

This applies to **every** token, not only the options snapshot: each one binds
its own contract — `ResolvedCoreOptions`, `ICorrelationIdProvider`, `ITimingSink`,
the `IHealthIndicator` array, the metrics `Registry`, `ITraceContextProvider`,
and the internal `MonotonicClock`. So: **a major that changes the contract behind
any of those tokens must change that token's key in the same commit.** Changing a
key is itself a breaking change, which is why a major is the only place it can
happen.

## Commits, Conventional Commits

Commit messages are validated by commitlint via the `commit-msg` hook:

```
<type>(<scope>): <subject>
```

Types: `feat | fix | docs | refactor | perf | test | build | ci | chore | revert`.
The `pre-commit` hook runs lint-staged (ESLint + Prettier on staged files).

## Pull requests

- Keep PRs focused and small.
- Record user-facing changes under the `Unreleased` section of `CHANGELOG.md`.
- All CI checks (`ci`, `codeql`, `scorecard`) must be green.

## License

By contributing, you agree that your contributions will be licensed under the
[MIT License](./LICENSE).
