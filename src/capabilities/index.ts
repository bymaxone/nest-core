/**
 * @fileoverview Public barrel for the `./capabilities` subpath: the contribution contract, the
 * names this package contributes, and the service that serves the public document. A library that
 * only contributes imports from here and never needs the module.
 * @layer public-api
 */
export {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BYMAX_CAPABILITY_CONTRIBUTOR_METADATA,
  BYMAX_CORE_CAPABILITIES,
  BymaxCapabilityContributor
} from './capability.contract'
export type {
  CapabilityContribution,
  CapabilityEntry,
  ICapabilityContributor
} from './capability.contract'

export { CapabilitiesService } from './capabilities.service'
export type { PublicCapabilities, PublicCapabilitiesCacheHeaders } from './capabilities.service'
