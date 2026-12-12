/**
 * Tests that no source file of the metrics administration subpath carries a lint or type-check
 * suppression: a suppression is a refusal to fix the code, the type or the rule.
 * @layer test
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const SUPPRESSION = /eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|istanbul ignore/

/**
 * The directory holding the authored sources. A mutation run executes this spec from a sandbox copy
 * whose files start with the instrumenter's own type-check pragma, so the scan reads the checked-out
 * tree the sandbox was copied from.
 */
const SOURCE_DIR = __dirname.replace(/[\\/]\.stryker-tmp[\\/]sandbox-[^\\/]+/, '')

/** The non-spec TypeScript files of the subpath. */
function sources(): string[] {
  return readdirSync(SOURCE_DIR)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .map((name) => join(SOURCE_DIR, name))
}

describe('metrics-admin sources', () => {
  it('carry no lint or type-check suppression', () => {
    expect(sources().length).toBeGreaterThan(8)
    const offending = sources().filter((path) => SUPPRESSION.test(readFileSync(path, 'utf8')))
    expect(offending).toEqual([])
  })
})
