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
 *   1. The only `fetch` call is in `store-client.ts` at the root of the subpath. Its second argument
 *      is an inline object literal whose keys are exactly the identifiers `method`, `redirect`,
 *      `headers` and `signal`, none repeated, with `method` the string literal `GET`. Any other
 *      key, a computed or quoted key, a spread, a shorthand, or an init that is not an inline
 *      literal fails. The callee may be a name, a member, or either operand of a `??`.
 *   2. The only other reference to `fetch` is a read of `raw.fetch` in `metrics-admin.options.ts`,
 *      as the operand of `typeof`, as one side of `=== undefined` or `!== undefined`, or as the
 *      value of a property named `fetch`. Any other member access, `.call`, `.apply`, `.bind`, or
 *      a bare `fetch` fails; type positions and declaration names are not references.
 *   3. A `method` property anywhere in the subpath must be the literal `GET`.
 *   4. No value import or `require` of anything but a relative path or `@nestjs/common`: in
 *      particular no `http`, `https`, `net`, `tls`, `dgram`, `child_process`, `cluster`, `module`,
 *      `vm` or `worker_threads`, and no HTTP client. A name the gate cannot read fails.
 *   5. `eval`, `Function`, `createRequire`, `Proxy`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
 *      `Request`, `sendBeacon` and `Worker` fail, and so do `apply`, `bind`, `__proto__` and
 *      `Reflect.apply` / `Reflect.construct`, which call a member by reference.
 *
 * This is a development guard against an accidental write, not a security boundary. The gate reads
 * syntax, not types, and the code it reads is this library's own source, so it cannot stop an
 * author who sets out to evade it; same-process tampering is out of scope.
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

/** The only file allowed to read the `fetch` option without calling it, and the name it reads it from. */
const OPTIONS_FILE = 'metrics-admin.options.ts'
const OPTIONS_NAME = 'raw'

/** The only file, as a path relative to the directory read, that may call `fetch`. */
const STORE_CLIENT = 'store-client.ts'

/** The only keys of the init object literal that call passes: each an identifier, none repeated. */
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
const DENIED_MEMBERS = new Set(['__proto__', 'apply', 'bind'])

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

/** Why a `fetch` call is not the one request shape this subpath allows, or null. */
function initViolation(call, file) {
  if (file !== STORE_CLIENT) return `calls fetch outside ${STORE_CLIENT}`
  const init = call.arguments.length === 2 ? unwrap(call.arguments[1]) : undefined
  if (init === undefined || !ts.isObjectLiteralExpression(init)) {
    return 'calls fetch with an init the gate cannot read'
  }
  const seen = new Set()
  for (const property of init.properties) {
    const key =
      ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text
    if (!INIT_KEYS.has(key) || seen.has(key)) {
      return 'passes a fetch init key that is not a listed identifier key, or repeats one'
    }
    seen.add(key)
  }
  if (!seen.has('method')) return "calls fetch without the literal method: 'GET'"
  return null
}

/** Whether `own` is one of the three reads of the fetch option the options file may make. */
function isOptionRead(own, file) {
  if (file !== OPTIONS_FILE || !ts.isPropertyAccessExpression(own)) return false
  if (!ts.isIdentifier(own.expression) || own.expression.text !== OPTIONS_NAME) return false
  const parent = own.parent
  if (ts.isTypeOfExpression(parent)) return true
  if (ts.isPropertyAssignment(parent)) {
    return (
      parent.initializer === own && ts.isIdentifier(parent.name) && parent.name.text === 'fetch'
    )
  }
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
    ts.isIdentifier(parent.right) &&
    parent.right.text === 'undefined'
  )
}

/** Whether `own` is, or is an operand of, the callee of a call the gate judges. */
function isJudgedCallee(own, source) {
  for (let up = own.parent; up !== undefined && up !== source; up = up.parent) {
    if (ts.isCallExpression(up) && operandsOf(up.expression).includes(own)) return true
    if (!(
      ts.isParenthesizedExpression(up) ||
      ts.isBinaryExpression(up) ||
      ts.isAsExpression(up) ||
      ts.isNonNullExpression(up)
    ))
      return false
  }
  return false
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

/** Collects every violation in one source file. */
function check(source, file) {
  const found = []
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
        const reason = initViolation(node, file)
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
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'method' &&
      !(ts.isStringLiteralLike(unwrap(node.initializer)) && unwrap(node.initializer).text === 'GET')
    ) {
      add(node, "sets a method other than the literal 'GET'")
    }
    const isFetchName = ts.isIdentifier(node) && node.text === 'fetch' && !isNonValueFetch(node)
    const isFetchKey =
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'fetch'
    if (isFetchName || isFetchKey) {
      const own =
        isFetchName && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
          ? node.parent
          : node
      if (!isJudgedCallee(own, source) && !isOptionRead(own, file))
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
