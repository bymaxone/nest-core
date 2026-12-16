#!/usr/bin/env node
/**
 * Consumer load gate.
 *
 * Every other gate reads the source or the type declarations. This one packs the
 * tarball, lays it out the way npm would, and loads every subpath from it — with
 * `import` and with `require` — asserting the values each one is supposed to export are
 * really there.
 *
 * `attw` proves the declarations *resolve*; it never runs the JavaScript. A
 * broken `exports` map, a bundler misconfiguration, or an entry that ships an
 * empty module all pass a type check and fail here.
 *
 * It then boots a real Nest application against the packed artifact and drives
 * `applyBymaxOpenApi` through all three of its outcomes. That probe exists
 * because of a specific defect class the unit suite structurally cannot see:
 * under ts-jest every module is loaded once, so a DI token shared between two
 * entries is one object no matter how it was minted. In the published package it
 * is not — each subpath is a separate bundle with the shared modules inlined —
 * and in 1.3.0 that made `applyBymaxOpenApi` unable to resolve a token the
 * package root had provided, throwing on every consumer boot. Only a probe that
 * loads two entries of the built artifact into one process can catch it.
 *
 * It shells out to `npm pack` and `tar`, both of which have to be on PATH. That
 * is deliberate: packing through npm itself is what makes the gate inspect the
 * same tarball a publish would produce, rather than a directory that resembles
 * it. On Windows, run it from a shell that provides `tar` (Git Bash, WSL, or
 * Windows 10 1803+, which ships bsdtar).
 *
 * Usage: `node scripts/check-consumer-runtime.mjs` (run after `pnpm build`), or with
 * `PACKAGE_TARBALL=/path/to/package.tgz` to inspect a tarball that was packed already.
 */
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..')
// Read from the manifest rather than hard-coded: this gate exists to inspect
// the packed artifact, so a rename must not leave it silently checking a
// package that no longer exists.
const packageName = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')).name
// Inside the repository, and that is load-bearing rather than incidental: the
// packed package is laid out under `<consumerDir>/node_modules`, but its peers
// are not, so `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`,
// `@nestjs/swagger` and `reflect-metadata` resolve by walking up into the
// repository's own `node_modules`, where they sit as devDependencies. Moving
// this to `os.tmpdir()` — as the dogfood smoke test does, which makes it a
// plausible consistency refactor — cuts that path and every probe dies on
// MODULE_NOT_FOUND for a reason that has nothing to do with the package.
const consumerDir = join(rootDir, '.consumer-runtime-check')

/**
 * Subpath → the values a consumer must find on it.
 *
 * A subpath that exports mostly types still earns its entry here: loading it
 * proves the `exports` map resolves and the bundle was produced, which no type
 * check can tell you.
 */
const SUBPATHS = {
  '.': [
    'BymaxCoreModule',
    'BymaxExceptionFilter',
    'TimingInterceptor',
    'BymaxTimingMiddleware',
    'UNMATCHED_ROUTE',
    'buildErrorEnvelope',
    'codeForStatus',
    'BYMAX_CORE_OPTIONS',
    'BYMAX_HEALTH_INDICATORS',
    'BYMAX_METRICS_REGISTRY',
    'BYMAX_TIMING_SINK',
    'BYMAX_CORRELATION_PROVIDER',
    'BYMAX_VALIDATION_FAILED'
  ],
  // Types plus the discoverable-indicator marker: the only runtime value this
  // subpath ships, and the one a sibling library imports to mark its indicator.
  './health': ['BymaxHealthIndicator', 'BYMAX_HEALTH_INDICATOR_METADATA'],
  './pagination': [
    'buildPageResult',
    'normalizePageQuery',
    'buildCursorResult',
    'decodeCursor',
    'encodeCursor',
    'normalizeCursorQuery'
  ],
  './openapi': ['applyBymaxOpenApi'],
  './http': ['applyHttpFloors'],
  './metrics-admin': ['MetricsAdminModule', 'MetricsCatalogueService', 'MetricsSeriesService'],
  './capabilities': [
    'BymaxCapabilityContributor',
    'BYMAX_CAPABILITY_CONTRACT_VERSION',
    'BYMAX_CORE_CAPABILITIES',
    'CapabilitiesService'
  ],
  './admin': ['BymaxCoreAdminModule', 'RuntimeDescriptionService'],
  './idempotency': ['BYMAX_IDEMPOTENCY_STORE', 'InMemoryIdempotencyStore'],
  './metrics': ['BymaxMetricsContributor', 'BYMAX_METRICS_CONTRIBUTOR_METADATA'],
  './rate-limit': ['BymaxRateLimitModule', 'BYMAX_RATE_LIMIT_STORE', 'InMemoryRateLimitStore'],
  './testing': ['describeRateLimitStoreContract']
}

/**
 * Optional peers that must not be loaded by merely importing the package.
 *
 * Each is reached through a lazy dynamic import inside one loader, so a consumer
 * who leaves the corresponding feature disabled never resolves the module. That
 * is easy to break by accident — a top-level `import`, or a decorator, which
 * runs when its class is defined — and the break is invisible: the peers are
 * installed here as devDependencies, so a leaked import still resolves and every
 * other gate stays green. This one fails.
 */
const LAZY_PEERS = ['@prometheus-io/client', '@nestjs/swagger', '@opentelemetry/api', 'helmet']

const probeBody = `
const failures = []
for (const [subpath, names] of Object.entries(SUBPATHS)) {
  const namespace = loaded[subpath]
  if (namespace === undefined) {
    failures.push(subpath + ' did not load')
    continue
  }
  const missing = names.filter((name) => namespace[name] === undefined)
  if (missing.length) failures.push(subpath + ' does not export: ' + missing.join(', '))
}
if (failures.length) {
  for (const failure of failures) console.error('  ✗ ' + failure)
  process.exit(1)
}
const total = Object.values(SUBPATHS).reduce((sum, names) => sum + names.length, 0)
console.log('  ✓ ' + FORMAT + ': ' + Object.keys(SUBPATHS).length + ' subpath(s), ' + total + ' export(s) present')
`

const specifier = (subpath) => (subpath === '.' ? packageName : packageName + subpath.slice(1))

// Preloaded with `--import`: records every module either loader resolves. `require.cache` would not
// do, since an `import` inside the ES module bundle never appears in it.
const recorder = `import { registerHooks } from 'node:module'
globalThis.resolved = []
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context)
    globalThis.resolved.push(result.url)
    return result
  }
})
`

// `@nestjs/common` is imported statically by the root bundle, so a record without it saw nothing.
const peerGuard = `
const saw = (name) => globalThis.resolved.some((url) => url.includes('node_modules/' + name + '/'))
const leaked = LAZY_PEERS.filter(saw)
if (!saw('@nestjs/common')) {
  console.error('  ✗ ' + FORMAT + ': the resolution recorder saw no peer, so it proves nothing')
  process.exit(1)
}
if (leaked.length) {
  console.error('  ✗ optional peer loaded with its feature disabled: ' + leaked.join(', '))
  process.exit(1)
}
console.log('  ✓ ' + FORMAT + ': ' + LAZY_PEERS.length + ' optional peer(s) stayed unloaded')
`

/** The probe that loads every subpath, one statement per subpath from `load`. */
const loadProbe = (format, load) => `${Object.keys(SUBPATHS)
  .map((s, i) => load(i, specifier(s)))
  .join('\n')}
const SUBPATHS = ${JSON.stringify(SUBPATHS)}
const LAZY_PEERS = ${JSON.stringify(LAZY_PEERS)}
const loaded = { ${Object.keys(SUBPATHS)
  .map((s, i) => `'${s}': m${i}`)
  .join(', ')} }
const FORMAT = '${format}'
${probeBody}
${peerGuard}`

// A dynamic `import` so the recorder is in place before the first subpath is resolved.
const esmProbe = loadProbe('import', (i, from) => `const m${i} = await import('${from}')`)
const cjsProbe = loadProbe('require', (i, from) => `const m${i} = require('${from}')`)

/**
 * The package root alone, in a process that loads nothing else of the package. `.` must not reach
 * the `./admin` bundle: a consumer who never wires the administration module must not pay for it,
 * and its services must not become resolvable from the root. The probe above loads every subpath
 * into one process, so it cannot see this; it needs a process that imports the root and nothing
 * else.
 */
const rootOnlyProbe = `
import { readFileSync } from 'node:fs'
const FORMAT = 'import'
const namespace = await import(${JSON.stringify(packageName)})
const root = globalThis.resolved.find((url) => url.endsWith('/dist/index.mjs') && url.includes('/node_modules/' + ${JSON.stringify(packageName)} + '/'))
if (root === undefined) {
  console.error('  ✗ ' + FORMAT + ': the recorder did not see the package root load, so it proves nothing')
  process.exit(1)
}
// Each subpath is its own bundle with shared modules inlined, so an import of ./admin from the root
// would be inlined into the root file and resolve no module of its own. The file text is what shows it.
const reached = globalThis.resolved.filter((url) => url.includes('/dist/admin/'))
// The names come from the built ./admin entry itself, so an export added there is covered without a list to update.
const adminNames = Object.keys(await import(${JSON.stringify(packageName + '/admin')}))
if (adminNames.length === 0) {
  console.error('  ✗ ' + FORMAT + ': ./admin exported no names, so the probe proves nothing')
  process.exit(1)
}
const text = readFileSync(new URL(root), 'utf8')
const inlined = adminNames.filter((name) => text.includes(name) || name in namespace)
if (inlined.length || reached.length) {
  console.error('  ✗ the package root carries ./admin: ' + [...inlined, ...reached].join(', '))
  process.exit(1)
}
console.log('  ✓ ' + FORMAT + ': the package root carries none of ./admin')
`

/**
 * Cross-entry boot probe: the package root registers the module, the `./openapi`
 * subpath consumes what it registered.
 *
 * The two specifiers resolve to two separate bundles that each inline the shared
 * internals, so this is the only place any gate observes what a consumer
 * observes — a provider bound by one bundle being looked up by another. The
 * three cases are `applyBymaxOpenApi`'s entire contract, and the first of them
 * is the one that regressed: with the feature *off*, the helper still resolves
 * the options before it reads the flag, so a token that does not match takes
 * down the boot of an application that never asked for a document.
 *
 * The decorator is applied as a plain call rather than with `@` syntax so the
 * probe is valid JavaScript under `import` and `require` with no transpiler involved.
 */
/**
 * A name planted on `Object.prototype` after boot, with metrics on: the scrape is answered `503` and the
 * process lives. Without the guard at the scrape, `@prometheus-io/client` throws from a collector, outside any promise
 * a scrape can catch, and the process dies. Run in a child process against the packed artifact.
 */
const scrapeProbe = `
const { execFileSync } = require('node:child_process')
const PACKAGE = ${JSON.stringify(packageName)}
const CODE =
  'process.env.NODE_ENV = "development"; require("reflect-metadata");' +
  'const { NestFactory } = require("@nestjs/core"); const { Module } = require("@nestjs/common");' +
  'const { BymaxCoreModule } = require(' + JSON.stringify(PACKAGE) + ');' +
  'class Probe {} Module({ imports: [BymaxCoreModule.forRoot({ metrics: { enabled: true } })] })(Probe);' +
  'process.on("uncaughtException", (e) => { console.log("UNCAUGHT " + (e && e.message)); process.exit(3) });' +
  '(async () => {' +
  ' const app = await NestFactory.create(Probe, { logger: false });' +
  ' await app.listen(0);' +
  ' const port = app.getHttpServer().address().port;' +
  ' Object.defineProperty(Object.prototype, "planted", { value: "x", enumerable: true, configurable: true, writable: true });' +
  ' const answer = await fetch("http://127.0.0.1:" + port + "/metrics");' +
  ' await new Promise((resolve) => setTimeout(resolve, 300));' +
  ' console.log(answer.status + " ALIVE"); process.exit(0) })()'
let out
try {
  out = execFileSync(process.execPath, ['-e', CODE], { encoding: 'utf8', stdio: 'pipe' }).trim()
} catch (error) {
  console.error('  ✗ a scrape after a plant: the process died: ' + String((error.stdout || '') + (error.stderr || '')).slice(0, 200))
  process.exit(1)
}
if (out !== '503 ALIVE') {
  console.error('  ✗ a scrape after a plant: expected "503 ALIVE", got ' + out.slice(0, 160))
  process.exit(1)
}
console.log('  ✓ a scrape after a planted name answers 503 and the process lives')
`

/**
 * A name planted on `Object.prototype` that `node:vm` reads from its options (`timeout`, ...) makes the
 * guard's own realm fail to build. The guard must still answer with its count-only refusal and never with
 * the TypeError of `vm`, which quotes the planted value. Each case runs in a child process, because the
 * planted value reaches `vm` only through the process's own `Object.prototype`: before the package loads
 * (importing it must not throw; `forRoot` is where the guard speaks) and after (`./http` builds its realm at
 * its first call).
 */
const plantedProbe = `
const { execFileSync } = require('node:child_process')
const PACKAGE = ${JSON.stringify(packageName)}
const NAMES = ['microtaskMode', 'contextCodeGeneration', 'timeout', 'filename', 'displayErrors']
const REFUSAL = 'Object.prototype holds names or changes this package cannot run beside'
const failures = []

const plant = (name) =>
  'Object.defineProperty(Object.prototype, ' + JSON.stringify(name) +
  ', { value: "PLANTED-VALUE", configurable: true, writable: true });'
const report =
  'const done = (e) => { console.log(JSON.stringify({ message: e && e.message, count: e && e.count })); process.exit(0) };'

const CASES = {
  'before the package loads, at forRoot': (name) =>
    plant(name) + report + 'let m; try { m = require(' + JSON.stringify(PACKAGE) + ') } catch (e) { done({ message: "IMPORT THREW" }) }' +
    'try { m.BymaxCoreModule.forRoot(); done(null) } catch (e) { done(e) }',
  'after ./openapi loaded, at its first call': (name) =>
    'process.env.NODE_ENV = "development"; require("reflect-metadata");' +
    'const { NestFactory } = require("@nestjs/core"); const { Module } = require("@nestjs/common");' +
    'const { BymaxCoreModule } = require(' + JSON.stringify(PACKAGE) + ');' +
    'const { applyBymaxOpenApi } = require(' + JSON.stringify(PACKAGE + '/openapi') + ');' +
    'class Probe {} Module({ imports: [BymaxCoreModule.forRoot({ openapi: { enabled: true } })] })(Probe);' +
    report +
    'NestFactory.create(Probe, { logger: false, abortOnError: false }).then((app) => {' + plant(name) +
    ' return applyBymaxOpenApi(app).then(() => done(null), done) }, done)',
  'after ./http loaded, at its first call': (name) =>
    'const { applyHttpFloors } = require(' + JSON.stringify(PACKAGE + '/http') + ');' + plant(name) + report +
    'const app = { getHttpAdapter: () => ({ getType: () => "express" }), getHttpServer: () => ({ listening: false }),' +
    ' use() {}, enableCors() {}, useBodyParser() {} };' +
    'applyHttpFloors(app, {}).then(() => done(null), done)'
}

for (const [when, code] of Object.entries(CASES)) {
  for (const name of NAMES) {
    let out
    try {
      out = execFileSync(process.execPath, ['-e', code(name)], { encoding: 'utf8', stdio: 'pipe' })
    } catch (error) {
      failures.push(when + ' / ' + name + ': the process died: ' + String((error.stderr || '') + (error.stdout || '')).slice(0, 200))
      continue
    }
    const text = out.trim()
    let answer
    try { answer = JSON.parse(text) } catch { answer = {} }
    if (answer.message !== REFUSAL || answer.count !== 1 || text.includes('PLANTED-VALUE')) {
      failures.push(when + ' / ' + name + ': expected the count-only refusal, got ' + text.slice(0, 160))
    }
  }
}

if (failures.length > 0) {
  console.error(failures.map((line) => '  ✗ ' + line).join('\\n'))
  process.exit(1)
}
console.log('  ✓ a planted vm option gets the guard refusal, count only (' + NAMES.length * Object.keys(CASES).length + ' cases)')
`

const bootBody = `
const failures = []

/** Build and initialize an application registering the module asynchronously. */
async function boot(openapi) {
  class ProbeModule {}
  Module({
    imports: [BymaxCoreModule.forRootAsync({ useFactory: () => ({ openapi }) })]
  })(ProbeModule)
  return NestFactory.create(ProbeModule, { logger: false, abortOnError: false })
}

/** Assert one outcome of the helper, booting a fresh application for it. */
async function check(label, nodeEnv, openapi, expected) {
  process.env.NODE_ENV = nodeEnv
  let app
  try {
    app = await boot(openapi)
    const outcome = await applyBymaxOpenApi(app)
    for (const key of ['mounted', 'reason', 'path']) {
      if (outcome[key] !== expected[key]) {
        failures.push(
          label + ': expected ' + key + '=' + String(expected[key]) +
            ', got ' + String(outcome[key])
        )
      }
    }
  } catch (error) {
    failures.push(label + ': threw "' + (error && error.message) + '"')
  } finally {
    if (app) await app.close()
  }
}

const originalNodeEnv = process.env.NODE_ENV
try {
  // Disabled: mounts nothing and must not throw. This is the case a consumer
  // that never enabled the feature hits on every single boot.
  await check('openapi disabled', 'development', undefined, {
    mounted: false,
    reason: 'disabled',
    path: undefined
  })
  // Enabled outside production: the document and its UI mount at the configured
  // route, which also proves the cross-entry options snapshot carried its values.
  await check('openapi enabled', 'development', { enabled: true, path: 'probe-docs' }, {
    mounted: true,
    reason: undefined,
    path: 'probe-docs'
  })
  // Enabled in production: refused, by the helper's own guard.
  await check('openapi enabled in production', 'production', { enabled: true }, {
    mounted: false,
    reason: 'production',
    path: undefined
  })
} finally {
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = originalNodeEnv
}

if (failures.length) {
  for (const failure of failures) console.error('  ✗ ' + failure)
  process.exit(1)
}
console.log('  ✓ ' + FORMAT + ': applyBymaxOpenApi resolved the module registered by the package root (3 outcomes)')
`

const esmBoot = `import 'reflect-metadata'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { BymaxCoreModule } from '${specifier('.')}'
import { applyBymaxOpenApi } from '${specifier('./openapi')}'
const FORMAT = 'import'
${bootBody}`

const cjsBoot = `require('reflect-metadata')
const { Module } = require('@nestjs/common')
const { NestFactory } = require('@nestjs/core')
const { BymaxCoreModule } = require('${specifier('.')}')
const { applyBymaxOpenApi } = require('${specifier('./openapi')}')
const FORMAT = 'require'
// Wrapped because a CommonJS file has no top-level await. The rejection handler
// is not decoration: without it a throw inside the IIFE would leave the exit
// code at 0 and the gate would report a pass.
void (async () => {
${bootBody}
})().catch((error) => {
  console.error(error)
  process.exit(1)
})`

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', ...options })
}

function cleanup() {
  rmSync(consumerDir, { recursive: true, force: true })
}

console.log('Consumer load gate')

// With `PACKAGE_TARBALL` the gate inspects that file, so a working tree without `dist/` is fine.
if (!process.env['PACKAGE_TARBALL'] && !existsSync(join(rootDir, 'dist'))) {
  console.error('✗ dist/ is missing — run `pnpm build` first')
  process.exit(1)
}

cleanup()
const packDir = mkdtempSync(join(tmpdir(), 'pack-'))
let failed = false

try {
  // `PACKAGE_TARBALL` names the tarball a release gate has already packed, so the file inspected
  // here is the file that is published. Without it the gate packs one itself.
  let tarball = process.env['PACKAGE_TARBALL']
  if (tarball === undefined || tarball === '') {
    // `--ignore-scripts` keeps `prepublishOnly` from rebuilding underneath the
    // artifact this gate is meant to inspect.
    // The tarball is located by reading the directory it was packed into, not by
    // parsing `npm pack`'s stdout. Inside a publish, npm writes notices around the
    // filename, so taking the last line yields a path with trailing text and `tar`
    // fails on a name that does not exist. The directory is freshly created and
    // holds exactly one archive.
    // `npm_config_dry_run` is cleared for the child: a `npm publish --dry-run`
    // pre-flight exports it, the nested pack inherits it, and a dry pack writes no
    // file — so the gate would report a missing tarball for a reason that has
    // nothing to do with the package. Cleared, the gate means the same thing in
    // every context it can be invoked from.
    const packEnv = { ...process.env }
    delete packEnv['npm_config_dry_run']
    // `cwd: rootDir`: the package to pack is this repository's, whatever directory
    // the script was invoked from. Without it the gate would inspect whichever
    // package npm resolved from the caller's cwd.
    run('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', packDir], {
      cwd: rootDir,
      env: packEnv
    })
    const packed = readdirSync(packDir).filter((name) => name.endsWith('.tgz'))
    if (packed.length !== 1) {
      throw new Error(`expected one tarball in ${packDir}, found ${packed.length}`)
    }
    tarball = join(packDir, packed[0])
  }

  const packageDir = join(consumerDir, 'node_modules', packageName)
  mkdirSync(packageDir, { recursive: true })
  run('tar', ['-xzf', tarball, '-C', packageDir, '--strip-components=1'])

  writeFileSync(
    join(consumerDir, 'package.json'),
    `${JSON.stringify({ name: 'consumer-runtime-check', private: true, version: '0.0.0', type: 'module' }, null, 2)}\n`
  )
  writeFileSync(join(consumerDir, 'record.mjs'), recorder)
  writeFileSync(join(consumerDir, 'probe.mjs'), esmProbe)
  writeFileSync(join(consumerDir, 'probe.cjs'), cjsProbe)
  writeFileSync(join(consumerDir, 'root-only.mjs'), rootOnlyProbe)
  writeFileSync(join(consumerDir, 'boot.mjs'), esmBoot)
  writeFileSync(join(consumerDir, 'boot.cjs'), cjsBoot)
  writeFileSync(join(consumerDir, 'scrape.cjs'), scrapeProbe)
  writeFileSync(join(consumerDir, 'planted.cjs'), plantedProbe)

  // The boot probes run last: they are the only ones that need the framework
  // peers resolvable, and a failure to even load a subpath is a clearer message
  // than a failure to bootstrap one.
  for (const probe of [
    'probe.mjs',
    'probe.cjs',
    'root-only.mjs',
    'boot.mjs',
    'boot.cjs',
    'scrape.cjs',
    'planted.cjs'
  ]) {
    try {
      const args =
        probe.startsWith('probe.') || probe.startsWith('root-only.')
          ? ['--import', './record.mjs', probe]
          : [probe]
      process.stdout.write(run('node', args, { cwd: consumerDir, stdio: 'pipe' }))
    } catch (error) {
      process.stdout.write(error.stdout ?? '')
      process.stderr.write(error.stderr ?? '')
      failed = true
    }
  }
} catch (error) {
  console.error(`✗ gate setup failed: ${error.message}`)
  if (error.stderr) process.stderr.write(error.stderr)
  failed = true
} finally {
  cleanup()
  rmSync(packDir, { recursive: true, force: true })
}

if (failed) {
  console.error('\n✗ The published artifact does not load for a consumer.')
  process.exit(1)
}

console.log('✓ Every subpath loads with `import` and with `require`.')
