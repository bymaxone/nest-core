/**
 * @fileoverview The route decorators of the rate limiter.
 * @layer public-api
 */
import { SetMetadata } from '@nestjs/common'
import type { CustomDecorator } from '@nestjs/common'

import { RATE_LIMIT_SKIP_METADATA } from './rate-limit.skip'

/** The metadata key of the bucket a handler or class counts in. */
export const RATE_LIMIT_BUCKET_METADATA = Symbol.for('@bymax-one/nest-core:rate-limit-bucket')

/**
 * Count the handler, or every handler of the class, in a configured bucket. A handler's bucket wins
 * over its class's. A name no bucket has fails the boot while the limiter is enabled.
 *
 * @param bucket - The bucket's name.
 */
export const RateLimit = (bucket: string): CustomDecorator<symbol> =>
  SetMetadata(RATE_LIMIT_BUCKET_METADATA, bucket)

/** Never count the handler, or any handler of the class. */
export const SkipRateLimit = (): CustomDecorator<symbol> =>
  SetMetadata(RATE_LIMIT_SKIP_METADATA, true)
