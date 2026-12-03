/**
 * The classifier exists because a retired Groq model once surfaced as a bare
 * 502 "generation failed", which told nobody that the fix was one config line.
 * These tests pin the distinctions that make that diagnosable.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  COMPLETION_TIMEOUT_MS, UpstreamTimeout, classifyUpstreamError, withTimeout,
} from '../../server/utils/aiError'

/** An SDK error carrying an HTTP status, in the shapes SDKs actually use. */
const sdkError = (status: number, msg = 'upstream said no') =>
  Object.assign(new Error(msg), { status })

describe('classifyUpstreamError', () => {
  it('reports a retired model as a configuration fault, and says so in the log', () => {
    const f = classifyUpstreamError(sdkError(404, 'model `llama-3.3-70b` does not exist'), 'The summary service')
    // 500, not 502: this server is misconfigured, the gateway is fine.
    expect(f.statusCode).toBe(500)
    expect(f.statusMessage).toMatch(/not configured correctly/i)
    // The actionable detail goes to the operator, not the receptionist.
    expect(f.logDetail).toMatch(/retired/i)
    expect(f.logDetail).toMatch(/model/i)
  })

  it.each([401, 403])('reports a rejected key (%i) as a configuration fault', (status) => {
    const f = classifyUpstreamError(sdkError(status), 'Transcription')
    expect(f.statusCode).toBe(500)
    expect(f.logDetail).toMatch(/API key/i)
  })

  it('reports an upstream 429 as "busy", not as our own rate limit', () => {
    const f = classifyUpstreamError(sdkError(429), 'The summary service')
    expect(f.statusCode).toBe(503)
    expect(f.statusMessage).toMatch(/busy/i)
  })

  it.each([500, 502, 503, 504])('passes an upstream %i through as a 502', (status) => {
    expect(classifyUpstreamError(sdkError(status), 'X').statusCode).toBe(502)
  })

  it('reports a timeout as 504 and suggests the manual path', () => {
    const f = classifyUpstreamError(new UpstreamTimeout('Transcription', 1000), 'Transcription')
    expect(f.statusCode).toBe(504)
    expect(f.statusMessage).toMatch(/manually|too long/i)
  })

  it('separates an unreadable response from a network failure', () => {
    // The call SUCCEEDED; the model returned something unusable. That is our
    // problem to retry, not the network's.
    const f = classifyUpstreamError(new SyntaxError('Unexpected token < in JSON'), 'The summary service')
    expect(f.statusCode).toBe(502)
    expect(f.statusMessage).toMatch(/could not be read/i)
    expect(f.logDetail).toMatch(/unparseable/i)
  })

  it('treats a Zod validation failure the same way', () => {
    const zodish = Object.assign(new Error('invalid shape'), { name: 'ZodError' })
    expect(classifyUpstreamError(zodish, 'X').logDetail).toMatch(/unparseable/i)
  })

  it('reads a status from whichever field the SDK used', () => {
    expect(classifyUpstreamError(Object.assign(new Error('x'), { statusCode: 429 }), 'X').statusCode).toBe(503)
    expect(classifyUpstreamError(Object.assign(new Error('x'), { response: { status: 429 } }), 'X').statusCode).toBe(503)
  })

  it('falls back to a 502 for an error with no status at all', () => {
    const f = classifyUpstreamError(new Error('socket hang up'), 'Transcription')
    expect(f.statusCode).toBe(502)
    expect(f.logDetail).toContain('socket hang up')
  })

  it('never leaks the provider’s raw message to the caller', () => {
    // Upstream messages can carry internal identifiers; the browser gets the
    // written-for-staff sentence, and the detail goes to the log.
    const f = classifyUpstreamError(sdkError(404, 'org_abc123 has no access to model xyz'), 'X')
    expect(f.statusMessage).not.toContain('org_abc123')
    expect(f.logDetail).toContain('org_abc123')
  })

  it('names the provider in the message so staff know which step broke', () => {
    expect(classifyUpstreamError(sdkError(500), 'Transcription').statusMessage).toContain('Transcription')
    expect(classifyUpstreamError(sdkError(500), 'Field extraction').statusMessage).toContain('Field extraction')
  })
})

describe('withTimeout', () => {
  it('passes a value straight through when the work finishes in time', async () => {
    await expect(withTimeout(Promise.resolve('done'), 1000, 'X')).resolves.toBe('done')
  })

  it('rejects with UpstreamTimeout when it does not', async () => {
    vi.useFakeTimers()
    try {
      const never = new Promise(() => {})
      const raced = withTimeout(never, 5_000, 'Transcription')
      const assertion = expect(raced).rejects.toBeInstanceOf(UpstreamTimeout)
      await vi.advanceTimersByTimeAsync(5_000)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })

  it('propagates the original error rather than masking it as a timeout', async () => {
    const boom = new Error('upstream exploded')
    await expect(withTimeout(Promise.reject(boom), 1000, 'X')).rejects.toBe(boom)
  })

  it('clears its timer so a finished call cannot keep the process alive', async () => {
    const spy = vi.spyOn(globalThis, 'clearTimeout')
    await withTimeout(Promise.resolve(1), 1000, 'X')
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('uses a completion budget short enough to fail before a user gives up', () => {
    expect(COMPLETION_TIMEOUT_MS).toBeLessThanOrEqual(30_000)
  })
})
