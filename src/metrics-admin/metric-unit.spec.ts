/**
 * Tests for the unit table: every suffix resolves, and a name with none resolves to nothing.
 * @layer domain
 */
import { unitOf } from './metric-unit'

describe('unitOf', () => {
  it.each([
    ['x_seconds', 'seconds'],
    ['x_seconds_total', 'seconds'],
    ['x_bytes', 'bytes'],
    ['x_bytes_total', 'bytes'],
    ['x_ratio', 'ratio'],
    ['x_utilization', 'ratio'],
    ['x_utilization_summary', 'ratio'],
    ['x_utilization_histogram', 'ratio'],
    ['x_info', 'info'],
    ['x_total', 'count'],
    ['x_handles', 'count'],
    ['x_requests', 'count'],
    ['x_resources', 'count'],
    ['x_fds', 'count'],
    ['x_inflight', 'count'],
    ['x_in_flight', 'count']
  ])('%s is %s', (name, unit) => {
    expect(unitOf(name)).toBe(unit)
  })

  it('resolves nothing for a name that states no unit', () => {
    expect(unitOf('mystery')).toBeUndefined()
  })
})
