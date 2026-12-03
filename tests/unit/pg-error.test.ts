/**
 * The bug this guards against was invisible in review and obvious under test:
 * a handler read `e.code` on a Drizzle error, got `undefined`, and returned a
 * 500 where it meant to return a 409.
 */
import { describe, expect, it } from 'vitest'
import { EXCLUSION_VIOLATION, TRANSIENT_CODES, pgErrorCode } from '../../server/utils/pgError'

/** Shaped like a real DrizzleQueryError wrapping a real PostgresError. */
function drizzleError(code: string) {
  const pg = Object.assign(new Error('conflicting key value'), { code, severity: 'ERROR' })
  return Object.assign(new Error('Failed query'), { cause: pg })
}

describe('pgErrorCode', () => {
  it('finds the SQLSTATE on a bare driver error', () => {
    expect(pgErrorCode(Object.assign(new Error('x'), { code: '23P01' }))).toBe('23P01')
  })

  it('finds it through Drizzle’s wrapper — the case that actually bit', () => {
    expect(pgErrorCode(drizzleError('23P01'))).toBe(EXCLUSION_VIOLATION)
    expect(pgErrorCode(drizzleError('40P01'))).toBe('40P01')
  })

  it('finds it through more than one layer of wrapping', () => {
    const nested = Object.assign(new Error('outer'), { cause: drizzleError('40001') })
    expect(pgErrorCode(nested)).toBe('40001')
  })

  it('ignores Node error codes, which are not SQLSTATEs', () => {
    expect(pgErrorCode(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBeUndefined()
    expect(pgErrorCode(Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' }))).toBeUndefined()
  })

  it('prefers the first SQLSTATE it meets, outermost first', () => {
    const outer = Object.assign(new Error('o'), { code: '23505', cause: drizzleError('23P01') })
    expect(pgErrorCode(outer)).toBe('23505')
  })

  it('returns undefined rather than throwing on junk', () => {
    for (const junk of [null, undefined, 'a string', 42, {}, new Error('plain')]) {
      expect(pgErrorCode(junk)).toBeUndefined()
    }
  })

  it('does not loop forever on a self-referencing cause', () => {
    const e: { cause?: unknown } = {}
    e.cause = e
    expect(pgErrorCode(e)).toBeUndefined()
  })

  it('treats deadlock and serialization failure as transient, conflicts as not', () => {
    expect(TRANSIENT_CODES.has('40P01')).toBe(true)
    expect(TRANSIENT_CODES.has('40001')).toBe(true)
    expect(TRANSIENT_CODES.has(EXCLUSION_VIOLATION)).toBe(false)
  })
})
