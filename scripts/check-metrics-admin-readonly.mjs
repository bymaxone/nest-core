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
 *   1. Every token spelling `fetch`, as a name or as a string, must sit in an allowed position;
 *      anywhere else fails, whatever syntax carries it (a key, a binding, a parameter, a
 *      destructuring or assignment pattern, an element access). The allowed positions are the
 *      one call in `store-client.ts`, the three reads of `raw.fetch` in `resolveMetricsAdminOptions`
 *      (`typeof`, `=== undefined` / `!== undefined`, the value of the `fetch` key of the object it
 *      returns through `Object.freeze`), the words `'fetch'` in the options file's known-key list
 *      and in its `MetricsAdminConfigError`, and type positions, which erase at build time.
 *   2. `store-client.ts` at the root holds exactly one `fetch` call. Its second argument is an
 *      inline object literal whose keys are exactly the identifiers `method`, `redirect`,
 *      `headers` and `signal`, none repeated, with `method` the string literal `GET`. The callee
 *      may be a name, a member, or either operand of a `??`.
 *   A computed key or an element access whose argument is not a plain literal fails, because the
 *   member it names cannot be read from the syntax.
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

/** The one function of the options file that may read the `fetch` option. */
const OPTIONS_FUNCTION = 'resolveMetricsAdminOptions'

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

/** The top-level function declaration `node` sits directly in, or undefined. */
function enclosingFunction(node) {
  for (let up = node.parent; up !== undefined; up = up.parent) {
    if (ts.isFunctionLike(up)) {
      return ts.isFunctionDeclaration(up) && ts.isSourceFile(up.parent) ? up : undefined
    }
  }
  return undefined
}

/** Whether a node declares the name `raw`, as a variable, a parameter or a binding element. */
function declaresRaw(node) {
  return (
    (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
    ts.isIdentifier(node.name) &&
    node.name.text === OPTIONS_NAME
  )
}

/**
 * Whether the only write to the parameter `name` in `fn` assigns an empty object (the default for
 * absent options); any other assignment or destructuring write could swap in another object
 * before `raw` is taken from it.
 */
function onlyDefaultsGiven(fn, name) {
  let clean = true
  const visit = (node) => {
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const left = unwrap(node.left)
      const writes =
        ts.isObjectLiteralExpression(left) ||
        ts.isArrayLiteralExpression(left) ||
        (ts.isIdentifier(left) && left.text === name)
      const empty =
        ts.isObjectLiteralExpression(unwrap(node.right)) &&
        unwrap(node.right).properties.length === 0
      if (writes && !empty) clean = false
    }
    ts.forEachChild(node, visit)
  }
  visit(fn)
  return clean
}

/** Whether `kind` is `=` or a compound assignment operator. */
function isAssignmentOperator(kind) {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment
}

/**
 * Whether `raw` in `fn` is declared once, as `const raw = <the first parameter>` (a cast is looked
 * through), so it can only be the options the caller handed in and never a shadowing value.
 */
function isRawTheGivenOptions(fn) {
  const first = fn.parameters[0]
  const declared = []
  const collect = (node) => {
    if (declaresRaw(node)) declared.push(node)
    ts.forEachChild(node, collect)
  }
  collect(fn)
  const [only] = declared
  return (
    declared.length === 1 &&
    (only.parent.flags & ts.NodeFlags.Const) !== 0 &&
    first !== undefined &&
    ts.isIdentifier(first.name) &&
    onlyDefaultsGiven(fn, first.name.text) &&
    ts.isVariableDeclaration(only) &&
    only.initializer !== undefined &&
    ts.isIdentifier(unwrap(only.initializer)) &&
    unwrap(only.initializer).text === first.name.text
  )
}

/** Whether `object` is the literal in `return Object.freeze(<object>)`. */
function isFrozenReturn(object) {
  const call = object.parent
  return (
    ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.expression.text === 'Object' &&
    call.expression.name.text === 'freeze' &&
    ts.isReturnStatement(call.parent)
  )
}

/** Whether `own` is one of the three reads of the fetch option the options function makes. */
function isOptionRead(own, file) {
  if (file !== OPTIONS_FILE || !ts.isPropertyAccessExpression(own)) return false
  if (!ts.isIdentifier(own.expression) || own.expression.text !== OPTIONS_NAME) return false
  const fn = enclosingFunction(own)
  if (fn?.name?.text !== OPTIONS_FUNCTION || !isRawTheGivenOptions(fn)) return false
  const parent = own.parent
  if (ts.isTypeOfExpression(parent)) return true
  if (ts.isPropertyAssignment(parent)) {
    return (
      ts.isIdentifier(parent.name) && parent.name.text === 'fetch' && isFrozenReturn(parent.parent)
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

/** Whether a `fetch` token only names a type or a type member, which erases at build time. */
function isTypePosition(node) {
  const parent = node.parent
  if (ts.isLiteralTypeNode(parent) || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)) {
    return true
  }
  return ts.isPropertySignature(parent) || ts.isMethodSignature(parent)
}

/** Whether a string `fetch` is one of the two uses the options file makes of the word. */
function isOptionsWord(node, file) {
  if (file !== OPTIONS_FILE) return false
  const parent = node.parent
  if (ts.isArrayLiteralExpression(parent)) return true
  return (
    ts.isNewExpression(parent) &&
    ts.isIdentifier(parent.expression) &&
    parent.expression.text === 'MetricsAdminConfigError' &&
    parent.arguments?.[0] === node
  )
}

/** Why a token spelling `fetch` is not in a position this subpath allows, or null. */
function tokenViolation(node, file, source) {
  const isName = ts.isIdentifier(node) && node.text === 'fetch'
  const isWord = ts.isStringLiteralLike(node) && node.text === 'fetch'
  if ((!isName && !isWord) || isTypePosition(node)) return null
  if (isWord) return isOptionsWord(node, file) ? null : 'spells fetch as a string'
  const own =
    ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node
  if (isJudgedCallee(own, source)) return null
  if (isOptionRead(own, file)) return null
  if (ts.isPropertyAssignment(node.parent) && node.parent.name === node) {
    if (isOptionRead(node.parent.initializer, file)) return null
  }
  return 'references fetch other than in the one call or the three option reads'
}

/** Whether an element access or computed key names its member by a plain literal. */
function isPlainLiteral(expression) {
  return (
    ts.isStringLiteral(expression) ||
    ts.isNoSubstitutionTemplateLiteral(expression) ||
    ts.isNumericLiteral(expression)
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

/** Collects every violation in one source file. */
function check(source, file) {
  const found = []
  let calls = 0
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
        calls += 1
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
      !(ts.isStringLiteral(unwrap(node.initializer)) && unwrap(node.initializer).text === 'GET')
    ) {
      add(node, "sets a method other than the literal 'GET'")
    }
    const reason = tokenViolation(node, file, source)
    if (reason !== null) add(node, reason)
    if (
      (ts.isElementAccessExpression(node) && !isPlainLiteral(node.argumentExpression)) ||
      (ts.isComputedPropertyName(node) && !isPlainLiteral(node.expression))
    ) {
      add(node, 'names a member by an expression the gate cannot read')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (file === STORE_CLIENT && calls !== 1) {
    found.push(`${file}:1: holds ${calls} fetch calls, and must hold exactly one`)
  }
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
