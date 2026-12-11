import { expect, test } from 'vitest'
import { normalizeCitations } from '@/lib/evidence'
const known = new Set(['S1', 'S2', 'S3', 'A1', 'D1'])
test.each([
  ['a [S1-S3].', 'a [S1, S2, S3].'], ['a [^S1]', 'a [S1]'], ['a [s1]', 'a [S1]'], ['a [A1:p2]', 'a [A1]'],
  ['a [S1; S2]', 'a [S1, S2]'], ['a [S1, S3]', 'a [S1, S3]'], ['a (S1)', 'a [S1]'], ['a [Source 2]', 'a [S2]'], ['a [S1-S9]', 'a [S1-S9]'],
  ['a [S4]', 'a [S4]'], ['see (Smith, 2020)', 'see (Smith, 2020)'], ['a [S1]', 'a [S1]']
])('%s', (input, out) => { expect(normalizeCitations(input, known)).toBe(out) })
