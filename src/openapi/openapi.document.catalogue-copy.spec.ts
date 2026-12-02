/**
 * Unit tests for the isolation of the served catalogue from the module constants.
 *
 * Layer: unit.
 * Goal: prove that the schemas and parameters this package publishes are copies,
 * so that a host which changes the served document cannot change what a later
 * document build in the same process serves, nor the exported constants.
 * Mocks: none; the optional peer is not involved.
 */
import { augmentDocument } from './openapi.document'
import { CORE_PARAMETERS, CORE_SCHEMAS } from './openapi.schemas'
import { generated, options } from './__tests__/document.fixtures'

/** One document build with the catalogue published. */
function build(): Record<string, Record<string, unknown>> {
  return augmentDocument(generated({}), options()).document.components as Record<
    string,
    Record<string, unknown>
  >
}

/** Every key of the first catalogue entry of a member, as a mutable record. */
function firstEntry(member: Record<string, unknown>, name: string): Record<string, unknown> {
  return member[name] as Record<string, unknown>
}

describe('augmentDocument — the catalogue is copied into each document', () => {
  /**
   * A served entry is not the module constant, at the entry and below it.
   */
  it('serves schemas and parameters that are not the constants', () => {
    const components = build()
    const schemaName = Object.keys(CORE_SCHEMAS)[0] as string
    const parameterName = Object.keys(CORE_PARAMETERS)[0] as string

    expect(firstEntry(components['schemas'] as Record<string, unknown>, schemaName)).not.toBe(
      CORE_SCHEMAS[schemaName]
    )
    expect(firstEntry(components['parameters'] as Record<string, unknown>, parameterName)).not.toBe(
      CORE_PARAMETERS[parameterName]
    )
    expect(components['schemas']).toMatchObject(CORE_SCHEMAS)
    expect(components['parameters']).toMatchObject(CORE_PARAMETERS)
  })

  /**
   * A write into one served document reaches neither the constants nor the next build.
   */
  it('keeps a mutation of one served document out of the constants and the next build', () => {
    const before = JSON.stringify([CORE_SCHEMAS, CORE_PARAMETERS])
    const first = build()
    const envelope = firstEntry(first['schemas'] as Record<string, unknown>, 'BymaxErrorEnvelope')
    const properties = envelope['properties'] as Record<string, unknown>
    properties['injected'] = { type: 'string' }
    envelope['description'] = 'changed by the host'
    const parameterName = Object.keys(CORE_PARAMETERS)[0] as string
    firstEntry(first['parameters'] as Record<string, unknown>, parameterName)['description'] = 'x'

    const second = build()

    expect(JSON.stringify([CORE_SCHEMAS, CORE_PARAMETERS])).toBe(before)
    expect(JSON.stringify(second['schemas'])).not.toContain('injected')
    expect(JSON.stringify(second['schemas'])).not.toContain('changed by the host')
    expect(JSON.stringify(second['parameters'])).toBe(JSON.stringify(CORE_PARAMETERS))
  })
})
