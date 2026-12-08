import { describe, it, expect } from 'vitest'
import { relativeTime, daysHeld } from '@/lib/dates'

describe('relativeTime', () => {
  it('reads as "Just now" inside the last few seconds', () => {
    expect(relativeTime(new Date())).toBe('Just now')
    expect(relativeTime(new Date(Date.now() - 3_000))).toBe('Just now')
  })

  it('falls back to a distance once it is worth stating', () => {
    expect(relativeTime(new Date(Date.now() - 90_000))).toBe('2 minutes ago')
  })

  it('reads a future date as a commitment rather than a memory', () => {
    expect(relativeTime(new Date(Date.now() + 2 * 86_400_000))).toBe('in 2 days')
    /*
     * 100 seconds, not 90.
     *
     * date-fns rounds, and 90,000ms is exactly the 1.5-minute boundary —
     * so every millisecond between building the date and formatting it
     * ate into the gap and rounded it down to "1 minute". It passed when
     * this file ran alone and failed inside the full suite, which is the
     * worst way for a test to fail. 100 seconds is 1.67 minutes and has
     * ten seconds of slack either side of the boundary.
     */
    expect(relativeTime(new Date(Date.now() + 100_000))).toBe('in 2 minutes')
  })

  it('returns the fallback for nothing rather than an invalid date', () => {
    expect(relativeTime(null)).toBe('—')
    expect(relativeTime(undefined, 'Never')).toBe('Never')
    expect(relativeTime('not a date', 'Never')).toBe('Never')
  })
})

describe('daysHeld', () => {
  it('never reports a negative number for a future purchase date', () => {
    expect(daysHeld(new Date(Date.now() + 86_400_000))).toBe(0)
  })
})
