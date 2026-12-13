/**
 * @fileoverview Reading one contributor's contribution once, as plain data, and refusing whatever
 * does not follow the contract. Nothing read from the result runs contributor code.
 * @layer Utility
 */
import { types } from 'node:util'

import { bootError } from '../boot-error'
import { containRejection } from '../contain-rejection'
import { asHostError, describeUnreadable } from '../host-error'
import { copiedFromProxy, ownCopy, proxyPathIn } from '../own-copy'
import { PRINTABLE } from '../printable'
import { BYMAX_CAPABILITY_CONTRACT_VERSION } from './capability.contract'
import type { CapabilityEntry, ICapabilityContributor } from './capability.contract'

/** The most entries one contribution may hold. */
export const MAX_CAPABILITY_ENTRIES = 50

/** The longest capability name. */
const MAX_NAME_LENGTH = 64

/** The longest package name npm accepts, and the bound of a version string. */
const MAX_PACKAGE_LENGTH = 214

/** Dotted camelCase segments. Linear: every repetition starts with a literal dot. */
const NAME_PATTERN = /^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)*$/

/** One validated contribution, frozen, with the class that made it. */
export interface CollectedContribution {
  /** The contributing class, named in any error this contribution causes. */
  readonly label: string
  /** The package it describes. */
  readonly package: string
  /** That package's version. */
  readonly version: string
  /** Its entries, each with `isPublic` decided. */
  readonly capabilities: readonly Required<CapabilityEntry>[]
}

/** The refusal of one contributor, naming it. */
function refused(message: string, label: string, fields: Record<string, unknown> = {}): Error {
  return bootError(`[BymaxCoreModule] ${message}`, { contributor: label, ...fields })
}

/** Whether `value` is a plain record that was not made from a proxy. */
function isPlainData(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || copiedFromProxy(value)) return false
  // A copy of a record has this prototype, or none when it is shared with a strictly copied member.
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Call the contributor and copy what it returned, inside one guard.
 *
 * @throws Error When reading or calling it throws.
 */
function copyContribution(instance: unknown, label: string): unknown {
  try {
    const contributor = instance as Partial<ICapabilityContributor>
    if (typeof contributor?.contributeCapabilities !== 'function') return undefined
    const given: unknown = contributor.contributeCapabilities()
    // A promise is refused below as not plain data; its rejection must not stay unhandled.
    containRejection(given, () => undefined)
    const copy = ownCopy(given)
    const proxied = proxyPathIn(copy)
    return { given: proxied === undefined ? copy : undefined }
  } catch (cause) {
    throw bootError(
      '[BymaxCoreModule] a capability contributor failed to contribute',
      { contributor: label },
      { cause: asHostError(cause) }
    )
  }
}

/** A printable string of 1 to `MAX_PACKAGE_LENGTH` characters, or a refusal naming the member. */
function text(value: unknown, member: string, label: string): string {
  if (typeof value !== 'string' || value.length > MAX_PACKAGE_LENGTH || !PRINTABLE.test(value)) {
    throw refused('a capability contribution is not plain data', label, { member })
  }
  return value
}

/** One entry, checked against the pattern and the tuple the decorator was given. */
function readEntry(
  entry: unknown,
  declared: ReadonlySet<unknown>,
  label: string
): Required<CapabilityEntry> {
  if (!isPlainData(entry) || typeof entry['name'] !== 'string') {
    throw refused('a capability contribution is not plain data', label, { member: 'capabilities' })
  }
  const name = entry['name']
  if (name.length > MAX_NAME_LENGTH || !NAME_PATTERN.test(name)) {
    throw refused('a capability name is not dotted camelCase of at most 64 characters', label, {
      capability: name
    })
  }
  if (!declared.has(name)) {
    throw refused('a capability is not in the list given to its decorator', label, {
      capability: name
    })
  }
  const { isEnabled, isPublic = false } = entry
  if (typeof isEnabled !== 'boolean' || typeof isPublic !== 'boolean') {
    throw refused('"isEnabled" and "isPublic" of a capability must be booleans', label, {
      capability: name
    })
  }
  return Object.freeze({ name, isEnabled, isPublic })
}

/**
 * Read one marked provider's contribution.
 *
 * @param instance - The resolved provider.
 * @param names - What the decorator was given.
 * @param label - The class, named in every refusal.
 * @returns The frozen contribution; members the contract does not name are dropped.
 * @throws Error When the provider does not implement the contract, throws, declares another
 *   contract version, is not plain data, or names a capability it may not.
 */
export function readContribution(
  instance: unknown,
  names: unknown,
  label: string
): CollectedContribution {
  if (!Array.isArray(names) || types.isProxy(names)) {
    throw refused('@BymaxCapabilityContributor() takes the list of capability names', label)
  }
  const read = copyContribution(instance, label) as { given: unknown } | undefined
  if (read === undefined) {
    throw refused('a capability contributor must expose "contributeCapabilities"', label)
  }
  const given = read.given
  if (!isPlainData(given)) throw refused('a capability contribution is not plain data', label)
  const version = given['contractVersion']
  if (version !== BYMAX_CAPABILITY_CONTRACT_VERSION) {
    const declared = describeUnreadable(version) ?? 'a value that cannot be read'
    throw refused(
      `a capability contribution is written against contract version ${declared}, and this ` +
        `package speaks version ${BYMAX_CAPABILITY_CONTRACT_VERSION}`,
      label
    )
  }
  return Object.freeze({
    label,
    package: text(given['package'], 'package', label),
    version: text(given['version'], 'version', label),
    capabilities: readEntries(given['capabilities'], new Set(names), label)
  })
}

/** The entries of a contribution, bounded and frozen. */
function readEntries(
  entries: unknown,
  declared: ReadonlySet<unknown>,
  label: string
): readonly Required<CapabilityEntry>[] {
  if (!Array.isArray(entries)) {
    throw refused('a capability contribution is not plain data', label, { member: 'capabilities' })
  }
  if (entries.length > MAX_CAPABILITY_ENTRIES) {
    throw refused(`a contribution holds more than ${MAX_CAPABILITY_ENTRIES} capabilities`, label)
  }
  return Object.freeze(entries.map((entry) => readEntry(entry, declared, label)))
}
