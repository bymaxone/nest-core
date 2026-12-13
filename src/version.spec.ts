/**
 * Unit test for the version constant.
 *
 * Layer: unit.
 * Goal: hold the constant the build carries equal to the version of `package.json`.
 * Mocks: none. Reads `package.json`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { CORE_VERSION } from './version'

describe('CORE_VERSION', () => {
  it('is the version of package.json', () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, '..', 'package.json'), 'utf8')
    ) as Record<string, unknown>

    expect(CORE_VERSION).toBe(manifest['version'])
  })
})
