/**
 * Unit tests for the store key and the sender trackers.
 *
 * Layer: unit.
 * Goal: no field can move a boundary into another, and only a subject that can be written is read.
 * Mocks: none.
 */
import { createHash } from 'node:crypto'

import {
  addressTracker,
  rateLimitKey,
  readSubject,
  routeScope,
  subjectTracker
} from './rate-limit.key'

describe('readSubject', () => {
  it('copies the two fields, a paired surrogate and an empty tenant included', () => {
    expect(readSubject({ tenantId: '', subjectId: '\u{1F600}', role: 'x' })).toStrictEqual({
      tenantId: '',
      subjectId: '\u{1F600}'
    })
  })

  it.each([
    ['a string', 'ann'],
    ['null', null],
    ['a function', Object.assign(() => undefined, { tenantId: 't', subjectId: 'a' })],
    ['no tenant', { subjectId: 'a' }],
    ['a numeric subject', { tenantId: 't', subjectId: 1 }],
    ['an empty subject', { tenantId: 't', subjectId: '' }],
    ['a lone surrogate in the tenant', { tenantId: '\uD800', subjectId: 'a' }],
    ['a lone surrogate in the subject', { tenantId: 't', subjectId: '\uDC00' }]
  ])('reads nothing from %s', (_what, given) => {
    expect(readSubject(given)).toBeUndefined()
  })
})

describe('the trackers and the key', () => {
  it('keeps a delimiter inside its field', () => {
    expect(subjectTracker({ tenantId: 'a:b', subjectId: 'c' })).toBe('u:a%3Ab:c')
    expect(subjectTracker({ tenantId: 'a', subjectId: 'b:c' })).toBe('u:a:b%3Ac')
    expect(subjectTracker({ tenantId: '\0', subjectId: 'c' })).toBe('u:%00:c')
    expect(addressTracker('::/64')).toBe('ip:::/64')
  })

  it('hashes the three parts separated by NUL', () => {
    expect(rateLimitKey('main', '*', 'ip:1')).toBe(
      createHash('sha256').update('main\0*\0ip:1').digest('hex')
    )
    expect(rateLimitKey('main', 'A.b', 'ip:1')).not.toBe(rateLimitKey('main', '*', 'ip:1'))
  })

  it('names a route by its controller and handler', () => {
    expect(routeScope({ name: 'Users' }, { name: 'list' })).toBe('Users.list')
  })
})
