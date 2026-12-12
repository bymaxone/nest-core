/**
 * Tests for folding series past topN into one remainder: sums are preserved and the fold is flagged.
 * @layer domain
 */
import { foldToTopN } from './series-result'
import type { SeriesEntry } from './series-result'

const entry = (label: string, points: [number, number][]): SeriesEntry => ({
  label,
  points,
  isRemainder: false
})

describe('foldToTopN', () => {
  const entries = [
    entry('a', [
      [1, 1],
      [2, 1]
    ]),
    entry('b', [
      [1, 10],
      [2, 10]
    ]),
    entry('c', [
      [1, 5],
      [3, 2]
    ]),
    entry('d', [[1, 4]])
  ]

  it('keeps everything and is complete when there are no more than topN', () => {
    expect(foldToTopN(entries, 4, 'sum')).toEqual({ series: entries, isComplete: true })
  })

  it('keeps the heaviest and sums the rest, preserving the total at each timestamp', () => {
    const { series, isComplete } = foldToTopN(entries, 2, 'sum')
    expect(isComplete).toBe(false)
    expect(series.map((s) => s.label)).toEqual(['b', 'c', 'other'])
    expect(series[2]).toEqual({
      label: 'other',
      isRemainder: true,
      points: [
        [1, 5],
        [2, 1]
      ]
    })
  })

  it('takes the maximum at each timestamp when asked', () => {
    const { series } = foldToTopN(entries, 1, 'max')
    expect(series[1]?.points).toEqual([
      [1, 5],
      [2, 1],
      [3, 2]
    ])
  })
})
