/**
 * @fileoverview The one build of the OpenAPI document: the scan, the library contributions and this
 * package's own merge. Mounting the document and projecting the route catalogue both read it, so the
 * two cannot describe an application differently.
 * @layer Bootstrap
 */
import type { INestApplication, InjectionToken } from '@nestjs/common'
import { ApplicationConfig, DiscoveryService, ModulesContainer, Reflector } from '@nestjs/core'
import type * as Swagger from '@nestjs/swagger'

import type { ResolvedCoreOptions, ResolvedOpenApiOptions } from '../core.options'
import { BYMAX_CORE_OPTIONS } from '../core.tokens'
import { assertObjectPrototypeClean } from '../object-prototype'
import type { DiscardedComponent } from './openapi.components'
import { collectContributions, createHandlerIdMap } from './openapi.contribution'
import type { HandlerIdMap, ResolvedContribution } from './openapi.contribution'
import { augmentDocument } from './openapi.document'
import type { SwaggerModuleSurface } from './openapi.loader'
import { own } from './openapi.shape'

/**
 * Every instance bound to `token`, in whichever modules bind it. The containers are read directly
 * because `app.get` on an unbound token ends the process on a `NestFactory` application.
 */
export function boundInstances<T>(app: INestApplication, token: InjectionToken): readonly T[] {
  return [...app.get(ModulesContainer).values()].flatMap(({ providers }) => {
    const instance = providers.get(token)?.instance as T | undefined
    return instance === undefined ? [] : [instance]
  })
}

/**
 * Read the resolved options out of the running application.
 *
 * @param app - The initialized Nest application.
 * @param caller - The public function asking, named in the refusal.
 * @returns The resolved core options snapshot.
 * @throws Error When no module binds `BYMAX_CORE_OPTIONS`, with what to register.
 */
export function resolveCoreOptions(app: INestApplication, caller: string): ResolvedCoreOptions {
  const options = boundInstances<ResolvedCoreOptions>(app, BYMAX_CORE_OPTIONS).at(-1)
  if (options === undefined) {
    throw new Error(
      `[BymaxCoreModule] ${caller} could not resolve BYMAX_CORE_OPTIONS from the application. ` +
        'Register BymaxCoreModule (forRoot or forRootAsync) before calling it, and keep the module ' +
        'global or import it into the module you bootstrap.'
    )
  }
  return options
}

/**
 * Read the application's routing configuration, or `undefined` when it cannot
 * be reached.
 *
 * `ApplicationConfig` is framework-internal rather than a documented contract,
 * so a future Nest release could stop providing it under that token. Failing to
 * mount a document over that would be a poor trade: an application with no
 * global prefix — the majority — is unaffected, and the rest
 * merely stop having this package's own routes recognized.
 *
 * @param app - The initialized Nest application.
 * @returns The configuration, or `undefined` when it is unavailable.
 */
function readAppConfig(app: INestApplication): ApplicationConfig | undefined {
  try {
    return app.get(ApplicationConfig)
  } catch {
    return undefined
  }
}

/**
 * Every path prefix this package's own routes can appear under.
 *
 * `@nestjs/swagger` documents paths as the application serves them, so a route
 * this package registered as `health/live` is documented as `/api/health/live`
 * under a global prefix of `api`. The controllers this package registers are
 * `VERSION_NEUTRAL`, so no URI version segment is ever part of their path.
 * Recognizing its own routes means reproducing that composition; guessing it
 * from the document instead would mistake a consumer's shared controller prefix
 * for the application's own.
 *
 * @param app - The initialized Nest application.
 * @returns The prefixes to try, each without surrounding slashes.
 */
function readPathPrefixes(app: INestApplication): readonly string[] {
  const config = readAppConfig(app)
  return [config === undefined ? '' : config.getGlobalPrefix()]
}

/**
 * The operation-id factory this package installs, which records the mapping and
 * delegates the string.
 *
 * Choosing the id here would rename every operation in every document a
 * consumer already publishes — the peer's own format is
 * `<ControllerKey>_<methodKey>`, plus `_<version>` when versioned, and anything
 * generating a client from that document depends on it. So the factory records
 * what it is asked about and then produces exactly the id that would have been
 * produced anyway: the consumer's own factory when they configured one, the
 * peer's format otherwise. The contract a library keys against is the handler
 * identity, never the id string.
 *
 * @param handlers - The map to record into.
 * @param configured - The consumer's own factory, when they supplied one.
 * @returns A factory to hand to the peer's document scan.
 */
function recordingOperationIdFactory(
  handlers: HandlerIdMap,
  configured: Swagger.OperationIdFactory | undefined
): Swagger.OperationIdFactory {
  return (controllerKey: string, methodKey: string, version?: string): string => {
    const id =
      configured === undefined
        ? defaultOperationId(controllerKey, methodKey, version)
        : configured(controllerKey, methodKey, version)
    handlers.record(controllerKey, methodKey, version, id)
    return id
  }
}

/**
 * Reproduce the peer's own operation-id format.
 *
 * Installing a factory means the peer stops applying its default, so the
 * default has to be restated here. Read from `@nestjs/swagger`'s explorer rather
 * than guessed, and asserted by a test against a document built without a
 * factory, so a change in the peer surfaces as a failure rather than as renamed
 * operations in every consumer's document.
 *
 * @param controllerKey - The controller class name.
 * @param methodKey - The handler method name.
 * @param version - The route's version, when the application versions routes.
 * @returns The id the peer would have produced.
 */
function defaultOperationId(controllerKey: string, methodKey: string, version?: string): string {
  return version === undefined
    ? `${controllerKey}_${methodKey}`
    : `${controllerKey}_${methodKey}_${version}`
}

/**
 * Collect what the libraries in this application contribute to the document.
 *
 * Returns nothing when the provider scan is unavailable. Enabling the document,
 * or registering `BymaxCoreAdminModule`, imports `DiscoveryModule`, so an ordinary application always has a scanner;
 * this fallback covers the container that somehow does not — a consumer
 * assembling providers by hand, or a future in which the token moves. Failing
 * to mount over a library's optional description would be a poor trade for a
 * feature that is documentation.
 *
 * @param app - The initialized Nest application.
 * @param handlers - The handler-to-id map filled during the scan.
 * @returns One entry per contributor, or none when discovery is unavailable.
 * @throws Error When a contributor is marked but unusable, throws, or addresses
 *   a handler the application does not have.
 */
function readContributions(
  app: INestApplication,
  handlers: HandlerIdMap
): readonly ResolvedContribution[] {
  const [discovery] = boundInstances<DiscoveryService>(app, DiscoveryService)
  return discovery === undefined
    ? []
    : collectContributions(discovery, app.get(Reflector), handlers)
}

/**
 * Assemble the document's static metadata from the resolved options.
 *
 * @param builder - A fresh builder from the lazily loaded peer.
 * @param options - The resolved OpenAPI options.
 * @returns The document configuration `createDocument` merges its scan into.
 */
function buildConfig(
  builder: Swagger.DocumentBuilder,
  options: ResolvedOpenApiOptions
): Omit<Swagger.OpenAPIObject, 'paths'> {
  builder.setTitle(options.title).setDescription(options.description).setVersion(options.version)
  for (const server of options.servers) {
    const description = own(server, 'description')
    builder.addServer(server.url, description as string | undefined)
  }
  return builder.build()
}

/**
 * The options handed to `@nestjs/swagger` with no prototype, so a name it reads that this call did not
 * set (`ui`, `raw`, `yamlDocumentUrl`, `customJs`, ...) is not one that something planted on
 * `Object.prototype` can answer.
 */
export function withoutPrototype<T extends object>(given: T): T {
  return Object.assign(Object.create(null) as T, given)
}

/**
 * Scan the application into the document, with the options handed over having no prototype. The map is
 * filled by the scan, which calls the factory once per operation.
 */
function scanApplication(
  swagger: SwaggerModuleSurface,
  app: INestApplication,
  config: Omit<Swagger.OpenAPIObject, 'paths'>,
  handlers: HandlerIdMap,
  options: ResolvedOpenApiOptions
): Swagger.OpenAPIObject {
  return swagger.SwaggerModule.createDocument(
    app,
    config,
    withoutPrototype({
      operationIdFactory: recordingOperationIdFactory(
        handlers,
        // Left out when the host gave none, so a name planted on `Object.prototype` is not its answer.
        Object.hasOwn(options, 'operationIdFactory') ? options.operationIdFactory : undefined
      )
    })
  )
}

/** The merged document, with what the merge dropped and the path prefixes it was read under. */
export interface BuiltOpenApiDocument {
  readonly document: Swagger.OpenAPIObject
  readonly discarded: readonly DiscardedComponent[]
  readonly prefixes: readonly string[]
}

/**
 * Build the document in memory. Nothing is mounted and nothing is logged.
 *
 * @param swagger - The loaded peer.
 * @param app - The created Nest application.
 * @param resolved - Resolved core options.
 * @returns The merged document.
 * @throws Error When a contributor fails, `openapi.operationSecurity` addresses an operation the
 *   document does not contain, or a configured requirement names an undeclared scheme.
 */
export function buildOpenApiDocument(
  swagger: SwaggerModuleSurface,
  app: INestApplication,
  resolved: ResolvedCoreOptions
): BuiltOpenApiDocument {
  const options = resolved.openapi
  const config = buildConfig(new swagger.DocumentBuilder(), options)
  // The map is filled by the scan below, which calls the factory once per
  // operation, so it is complete before any contributor is asked for fragments.
  const handlers = createHandlerIdMap()
  const generated = scanApplication(swagger, app, config, handlers, options)
  assertObjectPrototypeClean() // the operation id factory ran inside the scan and may have planted a name
  // Read once and shared: recognizing this package's own routes needs the same
  // prefixes the merge does.
  const prefixes = readPathPrefixes(app)
  const { document, discarded } = augmentDocument(
    generated,
    resolved,
    prefixes,
    readContributions(app, handlers)
  )
  return { document, discarded, prefixes }
}
