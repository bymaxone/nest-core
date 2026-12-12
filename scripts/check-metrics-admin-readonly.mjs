#!/usr/bin/env node
/**
 * @fileoverview Read-only gate for the `./metrics-admin` subpath.
 * @layer scripts
 *
 * The subpath talks to a metrics store over HTTP and must never be able to change it. A comment
 * saying "every request here is a GET" is an assertion nobody re-checks after the third edit, so
 * this turns it into a build failure. The rules are read from the TypeScript syntax tree of every
 * non-spec source file, so quoting, layout and comments do not matter. Parentheses and the `as`,
 * `satisfies`, `!` and `<T>` wrappers around a callee are looked through.
 *
 *   1. Exactly one call whose callee is named `fetch` may exist in the subpath: in
 *      `store-client.ts`, through `(this.options.fetch ?? globalThis.fetch)`, with `url` as its
 *      first argument and an object-literal init holding only `method: 'GET'`, `redirect: 'error'`,
 *      `headers` and `signal`, with no spread and no `body`. Any other `fetch` call, in any file
 *      and under any callee spelling, fails: no file is exempt.
 *   2. A reference named `fetch` that is not that callee, a type position, a declaration name, or
 *      one of the three reads the options validator makes fails, since a copy can be called later
 *      where the gate cannot see it. Those reads are `typeof raw.fetch`, `raw.fetch !== undefined`
 *      and `fetch: raw.fetch`, and they count only in `metrics-admin.options.ts` and only on `raw`.
 *      An element access whose key is not a number literal fails, so no spelling of a key hides one.
 *   3. A `method` property anywhere in the subpath must be the literal `GET`.
 *   4. No value import or `require` of anything but a relative path or `@nestjs/common`: in
 *      particular no `http`, `https`, `net`, `tls`, `dgram`, `child_process`, `cluster`, `module`,
 *      `vm` or `worker_threads`, and no HTTP client. A name the gate cannot read fails.
 *   5. `eval`, `Function`, `createRequire`, `Proxy`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
 *      `Request`, `sendBeacon` and `Worker` fail, and so do `apply`, `bind`, `__proto__` and
 *      `Reflect.apply` / `Reflect.construct`, which call a member by reference.
 *
 *   6. `globalThis` appears only as `globalThis.fetch`, `process` only as `process.version`, and
 *      `getBuiltinModule`, `binding` and `dlopen` are never named: each is a way to reach `fetch`
 *      or an HTTP module by a spelling rule 1 and rule 4 cannot read. A `method` key, quoted or
 *      assigned after the fact, must be the literal `GET` wherever it appears.
 *   7. The only request paths are the two GET endpoints of the query API. Any string that starts
 *      with `/`, or names `/api/` or `/-/`, must be one of them, and `this.get` takes only one of
 *      them as a literal, so a write, delete or admin endpoint cannot be spelled out. No string
 *      is an absolute URL: the host comes from the options and nowhere else. A `fetch` takes only
 *      the identifier `url`; `url` is declared once, as `const url = new URL(`${storeUrl}${path}`)`
 *      with no text around the spans, and is used only as that argument and in
 *      `url.searchParams.set(…)`; `storeUrl` is a `const` binding of `this.options`, so it cannot be rebound.
 *
 * The gate reads syntax, not types: it is a tripwire for the routes it lists, not a proof. What
 * keeps a write out is that the one request site is a literal GET, and this makes that visible.
 *
 * Run as `pnpm check:metrics-admin-readonly`, optionally with a directory to read instead of
 * `src/metrics-admin` (the tests do); wired into `lint`, `prepublishOnly` and the CI verify job.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIR = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'src', 'metrics-admin')

/** The only file allowed to hold the request call, by its path under the subpath. */
const STORE_CLIENT = 'store-client.ts'

/** The only file allowed to read the `fetch` option without calling it, and the name it reads it from. */
const OPTIONS_FILE = 'metrics-admin.options.ts'
const OPTIONS_NAME = 'raw'

/** The only keys a fetch init may hold. */
const INIT_KEYS = new Set(['method', 'redirect', 'headers', 'signal'])

/** Module specifiers a value import may name, besides relative paths. */
const ALLOWED_MODULES = new Set(['@nestjs/common'])

/** Identifiers that run text as code, load modules, or open another channel to the network. */
const DENIED_IDENTIFIERS = new Set([
  'EventSource',
  'Function',
  'Proxy',
  'Request',
  'WebSocket',
  'Worker',
  'XMLHttpRequest',
  'createRequire',
  'eval',
  'sendBeacon'
])

/** Members that call a function by reference, so its arguments are out of sight. */
const DENIED_MEMBERS = new Set([
  '__proto__',
  'apply',
  'bind',
  'binding',
  'dlopen',
  'getBuiltinModule'
])

/** The only request paths the subpath may spell, both read-only GET endpoints. */
const ALLOWED_PATHS = new Set(['/api/v1/query_range', '/api/v1/status/buildinfo'])

/** The one member each ambient global may be read through. */
const AMBIENT_MEMBERS = new Map([
  ['globalThis', 'fetch'],
  ['process', 'version']
])

/** Strips the wrappers that do not change what a callee is. */
function unwrap(node) {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/** The name an identifier or member access ends in, or undefined. */
function nameOf(node) {
  const expression = unwrap(node)
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  if (
    ts.isElementAccessExpression(expression) &&
    ts.isStringLiteralLike(expression.argumentExpression)
  ) {
    return expression.argumentExpression.text
  }
  return undefined
}

/** The operands of `a ?? b` flattened, or the expression itself. */
function operandsOf(node) {
  const expression = unwrap(node)
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  ) {
    return [...operandsOf(expression.left), ...operandsOf(expression.right)]
  }
  return [expression]
}

/** Whether a call's callee is, or chooses between, a `fetch`. */
function isFetchCall(call) {
  return operandsOf(call.expression).some((operand) => nameOf(operand) === 'fetch')
}

/** The property named `name` of an object literal, or undefined. */
function propertyOf(literal, name) {
  return literal.properties.find(
    (property) =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) &&
      property.name.text === name
  )
}

/** Why a `fetch` call's init is not provably a GET, or null. */
function initViolation(call) {
  const init = call.arguments[1] === undefined ? undefined : unwrap(call.arguments[1])
  if (init === undefined || !ts.isObjectLiteralExpression(init)) {
    return 'calls fetch with an init the gate cannot read'
  }
  if (init.properties.some((property) => ts.isSpreadAssignment(property))) {
    return 'spreads into the fetch init, so its method is out of view'
  }
  const method = propertyOf(init, 'method')
  if (
    method === undefined ||
    !ts.isPropertyAssignment(method) ||
    !ts.isStringLiteralLike(unwrap(method.initializer)) ||
    unwrap(method.initializer).text !== 'GET'
  ) {
    return "calls fetch without the literal method: 'GET'"
  }
  if (propertyOf(init, 'body') !== undefined) return 'sends a body with fetch'
  const redirect = propertyOf(init, 'redirect')
  if (
    redirect === undefined ||
    !ts.isPropertyAssignment(redirect) ||
    !ts.isStringLiteralLike(unwrap(redirect.initializer)) ||
    unwrap(redirect.initializer).text !== 'error'
  ) {
    return "calls fetch without the literal redirect: 'error'"
  }
  const stray = init.properties.find((property) => !INIT_KEYS.has(property.name?.text ?? ''))
  return stray === undefined
    ? null
    : 'puts a key other than method, redirect, headers or signal in the fetch init'
}

/** Whether a template is exactly `${storeUrl}${path}` with no literal text around the spans. */
function isStoreTemplate(node) {
  const template = unwrap(node)
  const [host, route] = ts.isTemplateExpression(template) ? template.templateSpans : []
  return (
    ts.isTemplateExpression(template) &&
    template.templateSpans.length === 2 &&
    template.head.text === '' &&
    host.literal.text === '' &&
    route.literal.text === '' &&
    ts.isIdentifier(host.expression) &&
    host.expression.text === 'storeUrl' &&
    ts.isIdentifier(route.expression) &&
    route.expression.text === 'path'
  )
}

/** Whether `node` is the one declaration `const url = new URL(`${storeUrl}${path}`)`. */
function isUrlDeclaration(node) {
  const init = node.initializer === undefined ? undefined : unwrap(node.initializer)
  return (
    ts.isVariableDeclaration(node) &&
    (node.parent.flags & ts.NodeFlags.Const) !== 0 &&
    init !== undefined &&
    ts.isNewExpression(init) &&
    ts.isIdentifier(init.expression) &&
    init.expression.text === 'URL' &&
    init.arguments?.length === 1 &&
    isStoreTemplate(init.arguments[0])
  )
}

/** Whether `node` is a `const` destructuring of `this.options` into `storeUrl`, with no renaming. */
function isStoreUrlBinding(node) {
  const declaration = node.parent?.parent
  const init = declaration?.initializer === undefined ? undefined : unwrap(declaration.initializer)
  return (
    ts.isBindingElement(node) &&
    node.propertyName === undefined &&
    node.dotDotDotToken === undefined &&
    node.initializer === undefined &&
    ts.isObjectBindingPattern(node.parent) &&
    ts.isVariableDeclaration(declaration) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
    init !== undefined &&
    ts.isPropertyAccessExpression(init) &&
    init.expression.kind === ts.SyntaxKind.ThisKeyword &&
    init.name.text === 'options'
  )
}

/** Whether a `url` reference is one of the two uses the client has: `fetch(url…)` or `url.searchParams.set(…)`. */
function isAllowedUrlUse(node) {
  const parent = node.parent
  if (ts.isCallExpression(parent) && parent.arguments[0] === node) return isFetchCall(parent)
  const member = ts.isPropertyAccessExpression(parent) && parent.expression === node ? parent : null
  const setter = member?.parent
  return (
    member?.name.text === 'searchParams' &&
    ts.isPropertyAccessExpression(setter) &&
    setter.expression === member &&
    setter.name.text === 'set' &&
    ts.isCallExpression(setter.parent) &&
    setter.parent.expression === setter
  )
}

/** Whether a callee is exactly `(this.options.fetch ?? globalThis.fetch)`. */
function isStoreFetchCallee(node) {
  const callee = unwrap(node)
  if (
    !ts.isBinaryExpression(callee) ||
    callee.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken
  ) {
    return false
  }
  const left = unwrap(callee.left)
  const right = unwrap(callee.right)
  const options = ts.isPropertyAccessExpression(left) ? unwrap(left.expression) : undefined
  return (
    ts.isPropertyAccessExpression(left) &&
    left.name.text === 'fetch' &&
    options !== undefined &&
    ts.isPropertyAccessExpression(options) &&
    options.name.text === 'options' &&
    options.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isPropertyAccessExpression(right) &&
    right.name.text === 'fetch' &&
    ts.isIdentifier(right.expression) &&
    right.expression.text === 'globalThis'
  )
}

/** Why a `fetch` call is not the one allowed request, or null. `seen` counts calls per file. */
function fetchCallViolation(call, file, seen) {
  seen.count += 1
  if (file !== STORE_CLIENT) return `calls fetch outside ${STORE_CLIENT}`
  if (seen.count > 1) return 'calls fetch more than once'
  if (!isStoreFetchCallee(call.expression)) {
    return 'calls fetch other than through (this.options.fetch ?? globalThis.fetch)'
  }
  const first = call.arguments[0] === undefined ? undefined : unwrap(call.arguments[0])
  return first !== undefined && ts.isIdentifier(first) && first.text === 'url'
    ? null
    : 'calls fetch with something other than the `url` built from storeUrl'
}

/** Why a `url` or `storeUrl` identifier is outside the one allowed shape, or null. */
function bindingViolation(node) {
  const parent = node.parent
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return null
  if (ts.isPropertyAssignment(parent) && parent.name === node) return null
  if (ts.isCallExpression(parent) && parent.expression === node) return null
  if ((ts.isVariableDeclaration(parent) || ts.isBindingElement(parent)) && parent.name === node) {
    const ok = node.text === 'url' ? isUrlDeclaration(parent) : isStoreUrlBinding(parent)
    return ok ? null : `declares ${node.text} other than the one built from storeUrl`
  }
  if (node.text === 'storeUrl') {
    return isAssignmentTarget(node) || ts.isParameter(parent)
      ? 'rebinds storeUrl, which must come from this.options'
      : null
  }
  return isAllowedUrlUse(node) ? null : 'uses url beyond fetch(url) and url.searchParams.set'
}

/** Why a node lets the request destination come from anywhere but `storeUrl`, or null. */
function destinationViolation(node, file, seen) {
  if (ts.isCallExpression(node) && isFetchCall(node)) return fetchCallViolation(node, file, seen)
  if (ts.isNewExpression(node) && unwrap(node.expression).getText() === 'URL') {
    const only = node.arguments?.length === 1 ? unwrap(node.arguments[0]) : undefined
    const plain = only !== undefined && ts.isIdentifier(only)
    return isUrlDeclaration(node.parent) || plain
      ? null
      : 'builds a URL other than `${storeUrl}${path}`'
  }
  const named = ts.isIdentifier(node) && (node.text === 'url' || node.text === 'storeUrl')
  return named ? bindingViolation(node) : null
}

/**
 * Whether a non-call `raw.fetch` is one of the three reads the options validator makes, written in
 * the options file with its own `raw`: `typeof raw.fetch`, `raw.fetch !== undefined` and the
 * initializer of a plain `fetch:` key. Every other spelling of a read fails closed.
 */
function isOptionRead(node, file) {
  const parent = node.parent
  if (file !== OPTIONS_FILE || !ts.isPropertyAccessExpression(node)) return false
  if (!ts.isIdentifier(node.expression) || node.expression.text !== OPTIONS_NAME) return false
  if (ts.isTypeOfExpression(parent)) return true
  if (
    ts.isPropertyAssignment(parent) &&
    parent.initializer === node &&
    parent.name.text === 'fetch'
  ) {
    return true
  }
  return (
    ts.isBinaryExpression(parent) &&
    [ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken].includes(
      parent.operatorToken.kind
    ) &&
    ts.isIdentifier(unwrap(parent.right === node ? parent.left : parent.right)) &&
    unwrap(parent.right === node ? parent.left : parent.right).text === 'undefined'
  )
}

/** Whether a node is the left side of an assignment operator. */
function isAssignmentTarget(node) {
  const parent = node.parent
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
}

/** Whether a node is a type position or the name of a declaration, where `fetch` is not a value. */
function isNonValueFetch(node) {
  const parent = node.parent
  if (parent === undefined) return false
  if (ts.isTypeQueryNode(parent)) return true
  if (
    (ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertyAssignment(parent)) &&
    parent.name === node
  ) {
    return true
  }
  return ts.isQualifiedName(parent)
}

/** The specifier of an import or export that carries a value, with whether it is value-bearing. */
function moduleViolation(specifier) {
  if (specifier.startsWith('.') || ALLOWED_MODULES.has(specifier)) return null
  return `brings in "${specifier}", which the read-only subpath may not use`
}

/** The text of a property key written as a name, a string or a computed string, or undefined. */
function keyText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(unwrap(name.expression)))
    return unwrap(name.expression).text
  return undefined
}

/** Whether a node is the literal string `GET`. */
function isGetLiteral(node) {
  const value = unwrap(node)
  return ts.isStringLiteralLike(value) && value.text === 'GET'
}

/** Why a node sets a `method` other than the literal GET, or null. */
function methodViolation(node) {
  if (
    ts.isPropertyAssignment(node) &&
    keyText(node.name) === 'method' &&
    !isGetLiteral(node.initializer)
  )
    return "sets a method other than the literal 'GET'"
  if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'method')
    return "sets a method other than the literal 'GET'"
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
    nameOf(node.left) === 'method' &&
    !isGetLiteral(node.right)
  )
    return "assigns a method other than the literal 'GET'"
  return null
}

/** Why an ambient global is used in a way the gate cannot read, or null. */
function ambientViolation(node) {
  if (!ts.isIdentifier(node) || !AMBIENT_MEMBERS.has(node.text)) return null
  const parent = node.parent
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return null
  if (ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent)) return null
  const allowed = AMBIENT_MEMBERS.get(node.text)
  const isMember =
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === node &&
    parent.name.text === allowed
  return isMember ? null : `uses ${node.text} other than as ${node.text}.${allowed}`
}

/** Why a string spells a path outside the two read-only endpoints, or null. */
function pathViolation(node) {
  const isText =
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  if (!isText || ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent))
    return null
  const text = node.text
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text))
    return `spells the absolute URL "${text}", so a request could leave the store`
  const looksLikePath = text.startsWith('/') || text.includes('/api/') || text.includes('/-/')
  return looksLikePath && !ALLOWED_PATHS.has(text)
    ? `spells the path "${text}", which is not a read-only endpoint`
    : null
}

/** Why a `this.get` call does not name one of the two read-only paths literally, or null. */
function getCallViolation(node) {
  const callee = unwrap(node.expression)
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== 'get' ||
    callee.expression.kind !== ts.SyntaxKind.ThisKeyword
  )
    return null
  const path = node.arguments[0]
  return path !== undefined && ts.isStringLiteralLike(path) && ALLOWED_PATHS.has(path.text)
    ? null
    : 'calls this.get with a path that is not one of the two read-only endpoints'
}

/** Collects every violation in one source file. */
function check(source, file) {
  const found = []
  const seen = { count: 0 }
  const add = (node, reason) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart())
    found.push(`${file}:${line + 1}: ${reason}`)
  }
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      !node.importClause?.isTypeOnly &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const reason = moduleViolation(node.moduleSpecifier.text)
      if (reason !== null) add(node, reason)
    }
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      !node.isTypeOnly &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const reason = moduleViolation(node.moduleSpecifier.text)
      if (reason !== null) add(node, reason)
    }
    if (ts.isImportEqualsDeclaration(node))
      add(node, 'uses import = require, which the gate cannot read')
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)
      const isLoad =
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === 'require')
      if (isLoad) {
        const argument = node.arguments[0]
        if (argument === undefined || !ts.isStringLiteralLike(argument))
          add(node, 'loads a module by a name the gate cannot read')
        else {
          const reason = moduleViolation(argument.text)
          if (reason !== null) add(node, reason)
        }
      }
      if (isFetchCall(node)) {
        const reason = initViolation(node)
        if (reason !== null) add(node, reason)
      }
      const name = nameOf(callee)
      if (
        (name === 'apply' || name === 'construct') &&
        ts.isPropertyAccessExpression(callee) &&
        nameOf(callee.expression) === 'Reflect'
      ) {
        add(node, `uses Reflect.${name}, which calls by reference`)
      }
    }
    if (
      ts.isNewExpression(node) &&
      nameOf(node.expression) !== undefined &&
      DENIED_IDENTIFIERS.has(nameOf(node.expression))
    ) {
      add(node, `constructs ${nameOf(node.expression)}`)
    }
    if (
      ts.isIdentifier(node) &&
      DENIED_IDENTIFIERS.has(node.text) &&
      !isNonValueFetch(node) &&
      !ts.isTypeReferenceNode(node.parent) &&
      !(
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.name === node &&
        node.text !== 'sendBeacon'
      )
    ) {
      add(node, `uses ${node.text}, which runs or loads what the gate cannot read`)
    }
    if (ts.isPropertyAccessExpression(node) && DENIED_MEMBERS.has(node.name.text)) {
      add(node, `uses ${node.name.text}, which calls a member by reference`)
    }
    for (const reason of [
      methodViolation(node),
      ambientViolation(node),
      pathViolation(node),
      destinationViolation(node, file, seen),
      ts.isCallExpression(node) ? getCallViolation(node) : null
    ]) {
      if (reason !== null) add(node, reason)
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      DENIED_MEMBERS.has(node.argumentExpression.text)
    ) {
      add(node, `uses ${node.argumentExpression.text}, which calls a member by reference`)
    } else if (
      ts.isElementAccessExpression(node) &&
      !ts.isNumericLiteral(node.argumentExpression)
    ) {
      add(node, 'reads a member by a key other than a number literal')
    }
    if (ts.isIdentifier(node) && node.text === 'fetch' && !isNonValueFetch(node)) {
      const own =
        ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node
      let calleeOfJudged = false
      for (let up = own.parent; up !== undefined && up !== source; up = up.parent) {
        if (ts.isCallExpression(up) && operandsOf(up.expression).includes(own)) {
          calleeOfJudged = true
          break
        }
        if (!(
          ts.isParenthesizedExpression(up) ||
          ts.isBinaryExpression(up) ||
          ts.isAsExpression(up) ||
          ts.isNonNullExpression(up)
        ))
          break
      }
      if (!calleeOfJudged && !isOptionRead(own, file))
        add(node, 'references fetch other than by calling it with a literal GET')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** Every non-spec `.ts` file under `dir`. */
function sourcesIn(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourcesIn(path)
    return entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.d.ts')
      ? [path]
      : []
  })
}

const files = sourcesIn(DIR)
const violations = files.flatMap((path) =>
  check(
    ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true),
    relative(DIR, path)
  )
)
if (violations.length > 0) {
  process.stderr.write(
    `metrics-admin read-only gate failed:\n${violations.map((line) => `  ${line}`).join('\n')}\n`
  )
  process.exit(1)
}
process.stdout.write(`metrics-admin read-only gate passed (${files.length} files checked)\n`)
