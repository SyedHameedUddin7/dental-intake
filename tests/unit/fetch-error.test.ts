/**
 * What staff are told when a request fails.
 *
 * The bug this grew out of was not wording: none of the list pages captured
 * `error` at all, so a failed fetch fell through to the empty state and the
 * recalls page announced "No patients are due for recall" while the server was
 * unreachable. Capturing the error is the fix; these tests cover what is said
 * once it is captured.
 */
import { describe, expect, it } from 'vitest'
import { fetchErrorMessage, isRetryable } from '#shared/fetchError'

const err = (statusCode?: number, statusMessage?: string, data?: unknown) =>
  ({ statusCode, statusMessage, data }) as Parameters<typeof fetchErrorMessage>[0]

describe('fetchErrorMessage', () => {
  it('tells an expired session what to do about it', () => {
    expect(fetchErrorMessage(err(401))).toMatch(/sign in/i)
  })

  it('does not blame the server for a permissions problem', () => {
    const msg = fetchErrorMessage(err(403))
    expect(msg).toMatch(/access/i)
    expect(msg).not.toMatch(/try again/i)
  })

  it.each([500, 502, 504])('asks the reader to retry a %i', (status) => {
    expect(fetchErrorMessage(err(status))).toMatch(/try again/i)
  })

  it('distinguishes "busy" from "broken"', () => {
    expect(fetchErrorMessage(err(503))).toMatch(/busy/i)
    expect(fetchErrorMessage(err(500))).not.toMatch(/busy/i)
  })

  it('prefers the handler’s own explanation for a 4xx', () => {
    // The handlers write these for staff — "Dr Alpha does not work on
    // Wednesdays" is far more useful than anything generic.
    const e = err(400, undefined, { statusMessage: 'Dr Alpha does not work on Wednesdays' })
    expect(fetchErrorMessage(e)).toBe('Dr Alpha does not work on Wednesdays')
  })

  it('falls back to statusMessage when there is no data envelope', () => {
    expect(fetchErrorMessage(err(400, 'Valid patient id is required')))
      .toBe('Valid patient id is required')
  })

  it('never surfaces the framework’s own placeholder', () => {
    // "Internal Server Error" is what h3 fills in when nothing better exists;
    // showing it to a receptionist is worse than the generic sentence.
    expect(fetchErrorMessage(err(500, 'Internal Server Error'))).not.toBe('Internal Server Error')
    expect(fetchErrorMessage(err(undefined, 'Internal Server Error')))
      .toMatch(/something went wrong/i)
  })

  it('says something useful for an error with no status at all', () => {
    // A dropped connection has no status code.
    expect(fetchErrorMessage(err())).toMatch(/something went wrong/i)
    expect(fetchErrorMessage(null)).toMatch(/something went wrong/i)
    expect(fetchErrorMessage(undefined)).toMatch(/something went wrong/i)
  })

  it('always returns a non-empty sentence', () => {
    for (const e of [null, undefined, err(), err(418), err(400, '')]) {
      expect(fetchErrorMessage(e).length).toBeGreaterThan(10)
    }
  })
})

describe('isRetryable', () => {
  it.each([401, 403, 404])('does not offer a retry for %i', (status) => {
    // A "Try again" button that cannot possibly work is a lie with a button
    // on it.
    expect(isRetryable(err(status))).toBe(false)
  })

  it.each([500, 502, 503, 429, undefined])('offers a retry for %s', (status) => {
    expect(isRetryable(err(status as number | undefined))).toBe(true)
  })
})
