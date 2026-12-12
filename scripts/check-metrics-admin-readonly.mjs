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
 *   1. Every call whose callee is named `fetch`, directly, as a member, or as either operand of a
 *      `??`, must pass an object literal as its second argument whose `method` property is the
 *      string literal `GET`, with no spread and no `body`. A second argument the gate cannot read
 *      fails: an unreadable method cannot be shown to be GET.
 *   2. A reference named `fetch` that is not such a callee, a type position or a declaration name
 *      fails, since a copy of it can be called later where the gate cannot see the method. The one
 *      exception is reading the option from `metrics-admin.options.ts`, which never calls it.
 *   3. A `method` property anywhere in the subpath must be the literal `GET`.
 *   4. No value import or `require` of anything but a relative path or `@nestjs/common`: in
 *      particular no `http`, `https`, `net`, `tls`, `dgram`, `child_process`, `cluster`, `module`,
 *      `vm` or `worker_threads`, and no HTTP client. A name the gate cannot read fails.
 *   5. `eval`, `Function`, `createRequire`, `Proxy`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
 *      `Request`, `sendBeacon` and `Worker` fail, and so do `apply`, `bind`, `__proto__` and
 *      `Reflect.apply` / `Reflect.construct`, which call a member by reference.
 *
 * What this enforces is narrow: every syntactic `fetch` call in the subpath carries a literal GET.
 * It is a development guard against an accidental write, not a security boundary. The gate reads
 * syntax, not types, and the code it reads is this library's own source, so it cannot stop an
 * author who sets out to evade it, and it does not claim to; same-process tampering is out of
 * scope. What keeps a write out is that the request site is a literal GET, and this makes that
 * visible.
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

/** The only file allowed to read the `fetch` option without calling it. */
const OPTIONS_FILE = 'metrics-admin.options.ts'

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
  return null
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
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'method' &&
      !(ts.isStringLiteralLike(unwrap(node.initializer)) && unwrap(node.initializer).text === 'GET')
    ) {
      add(node, "sets a method other than the literal 'GET'")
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
      const optionRead = file.endsWith(OPTIONS_FILE) && own !== node
      if (!calleeOfJudged && !optionRead)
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
