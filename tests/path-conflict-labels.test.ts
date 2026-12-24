import { describe, expect, it } from 'vitest'
import { differingCodePoints } from '../web/PathConflictNotice'

describe('human-readable Unicode quarantine evidence', () => {
  it('distinguishes the glyphs without exposing or repeating the whole normal path', () => {
    expect(differingCodePoints(['📁/K.md','📁/K.md'])).toEqual(['U+004B','U+212A'])
    expect(differingCodePoints(['K/目录/k.md','K/目录/K.md'])).toEqual(['U+004B U+006B','U+212A U+004B'])
  })
  it('preserves actual non-BMP and composed/decomposed filename characters', () => {
    expect(differingCodePoints(['A𐐀.md','A𐐨.md'])).toEqual(['U+10400','U+10428'])
    expect(differingCodePoints(['café.md','cafe\u0301.md'])).toEqual(['U+00E9','U+0065 U+0301'])
    expect(differingCodePoints(['a.md','a\u200b.md'])).toEqual(['','U+200B'])
  })
  it('works with three paths and empty records', () => {
    expect(differingCodePoints(['X/K.md','X/k.md','X/K.md'])).toEqual(['U+004B','U+006B','U+212A'])
    expect(differingCodePoints([])).toEqual([])
    expect(differingCodePoints(['only'])).toEqual([''])
  })
})