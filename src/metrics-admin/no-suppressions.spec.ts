/**
 * Tests that no source file of the metrics administration subpath carries a lint or type-check
 * suppression: a suppression is a refusal to fix the code, the type or the rule.
 * @layer test
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const SUPPRESSION = /eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|istanbul ignore/

/** The non-spec TypeScript files of the subpath. */
function sources(): string[] {
  return readdirSync(__dirname)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => join(__dirname, name))
}

describe('metrics-admin sources', () => {
  it('carry no lint or type-check suppression', () => {
    expect(sources().length).toBeGreaterThan(8)
    const offending = sources().filter((path) => SUPPRESSION.test(readFileSync(path, 'utf8')))
    expect(offending).toEqual([])
  })
})
