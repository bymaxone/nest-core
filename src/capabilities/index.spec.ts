/**
 * Tests pinning the published surface of the `./capabilities` barrel.
 * @layer unit
 */
import * as barrel from './index'

describe('the capabilities barrel', () => {
  it('exports exactly the documented runtime names', () => {
    expect(Object.keys(barrel).sort()).toEqual(
      [
        'BYMAX_CAPABILITY_CONTRACT_VERSION',
        'BYMAX_CAPABILITY_CONTRIBUTOR_METADATA',
        'BYMAX_CORE_CAPABILITIES',
        'BymaxCapabilityContributor',
        'CapabilitiesService'
      ].sort()
    )
  })

  it('resolves every export to a defined value', () => {
    for (const name of Object.keys(barrel)) expect(Reflect.get(barrel, name)).toBeDefined()
  })
})
