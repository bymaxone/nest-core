/**
 * Tests for the PromQL builder helpers: every caller-supplied value is escaped or refused, and every
 * name is checked against its grammar.
 * @layer domain
 */
import { byClause, escapeLabelValue, labelName, metricName, selectorOf } from './promql'

describe('promql helpers', () => {
  it.each([
    ['a"b', 'a\\"b'],
    ['a\\b', 'a\\\\b'],
    ['a}b', 'a}b'],
    ['a|b', 'a|b'],
    ['a`b', 'a`b'],
    ['a\nb', 'a\\nb'],
    ['a\rb', 'a\\rb'],
    ['a\tb', 'a\\tb'],
    ['"} or vector(1) #', '\\"} or vector(1) #']
  ])('escapes %j so it cannot end the string literal', (raw, escaped) => {
    expect(escapeLabelValue('filters', raw)).toBe(escaped)
  })

  it.each([[''], ['a'.repeat(257)], [1], [null], ['a\u0000b'], ['a\u007fb']])(
    'refuses %j as a label value',
    (value) => {
      expect(() => escapeLabelValue('filters', value)).toThrow(
        expect.objectContaining({ code: 'core.invalid_query', parameter: 'filters' })
      )
    }
  )

  const withCode = (code: number): string => `a${String.fromCharCode(code)}b`
  const escapable = new Set([0x09, 0x0a, 0x0d])

  it('refuses every control character without an escape and none else around them', () => {
    for (let code = 0; code <= 0x9f; code += 1) {
      const attempt = (): string => escapeLabelValue('filters', withCode(code))
      if (code <= 0x1f && !escapable.has(code)) expect(attempt).toThrow()
      else if (code === 0x7f) expect(attempt).toThrow()
      else expect(attempt).not.toThrow()
    }
    for (const code of [0x2028, 0x2029]) {
      expect(() => escapeLabelValue('filters', withCode(code))).not.toThrow()
    }
  })

  it('checks metric and label names against their grammar', () => {
    expect(metricName('http_requests_total')).toBe('http_requests_total')
    expect(() => metricName('a}b')).toThrow(expect.objectContaining({ code: 'core.invalid_query' }))
    expect(labelName('groupBy', 'route')).toBe('route')
    expect(() => labelName('groupBy', 'a-b')).toThrow(
      expect.objectContaining({ code: 'core.invalid_query' })
    )
    expect(() => labelName('groupBy', '__name__')).toThrow(
      expect.objectContaining({ code: 'core.invalid_query' })
    )
  })

  it('writes selectors and by-clauses', () => {
    expect(selectorOf([])).toBe('')
    expect(
      selectorOf([
        ['a', 'x'],
        ['b', 'y"z']
      ])
    ).toBe('{a="x",b="y\\"z"}')
    expect(byClause([])).toBe('')
    expect(byClause(['a', 'b'])).toBe(' by (a, b)')
  })
})

describe('promql helpers: bounds and refusals', () => {
  it('accepts a value of exactly 256 characters and refuses one more', () => {
    expect(escapeLabelValue('p', 'x'.repeat(256))).toHaveLength(256)
    expect(() => escapeLabelValue('p', 'x'.repeat(257))).toThrow(
      'p must be a string of 1 to 256 characters'
    )
  })

  it('names the parameter and the rule of each refusal', () => {
    expect(() => escapeLabelValue('p', 'a\u0000b')).toThrow('p must not contain control characters')
    expect(() => metricName('1bad')).toThrow('metric is not a metric name')
    expect(() => labelName('groupBy', 'bad-label')).toThrow(
      'groupBy has a name that is not a label name'
    )
  })
})
