/**
 * @fileoverview The one definition of a printable string.
 * @layer Utility
 */

/** Letters, marks, numbers, punctuation, symbols and the space: nothing a terminal interprets. */
export const PRINTABLE = /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]+$/u
