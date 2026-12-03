import { beforeEach, describe, expect, it } from 'vitest'
import { _reset, check, type RateLimitRule } from '../../server/utils/rateLimit'
import { ALLOWED_AUDIO_TYPES, MAX_AUDIO_BYTES, isAllowedAudioType } from '#shared/schemas/voice'

const RULE: RateLimitRule = { limit: 3, windowMs: 60_000 }

beforeEach(_reset)

describe('rate limiter', () => {
  // `now` is injected rather than mocked so the window behaviour is tested
  // directly, with no dependence on wall-clock timing.
  it('allows exactly `limit` calls in a window', () => {
    for (let i = 0; i < RULE.limit; i++) {
      expect(check('u1', RULE, 1_000).allowed).toBe(true)
    }
    expect(check('u1', RULE, 1_000).allowed).toBe(false)
  })

  it('counts down the remaining allowance', () => {
    expect(check('u1', RULE, 0).remaining).toBe(2)
    expect(check('u1', RULE, 0).remaining).toBe(1)
    expect(check('u1', RULE, 0).remaining).toBe(0)
  })

  it('keys are independent — one busy user does not block another', () => {
    for (let i = 0; i < RULE.limit; i++) check('busy', RULE, 0)
    expect(check('busy', RULE, 0).allowed).toBe(false)
    expect(check('quiet', RULE, 0).allowed).toBe(true)
  })

  it('reopens once the window has passed', () => {
    for (let i = 0; i < RULE.limit; i++) check('u1', RULE, 0)
    expect(check('u1', RULE, RULE.windowMs - 1).allowed).toBe(false)
    expect(check('u1', RULE, RULE.windowMs).allowed).toBe(true)
  })

  it('reports a Retry-After that never rounds down to zero', () => {
    for (let i = 0; i < RULE.limit; i++) check('u1', RULE, 0)
    const blocked = check('u1', RULE, RULE.windowMs - 1)
    expect(blocked.allowed).toBe(false)
    // A `Retry-After: 0` would invite an instant retry that also fails.
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1)
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(RULE.windowMs / 1000)
  })

  it('does not leak the allowance across separate windows', () => {
    check('u1', RULE, 0)
    // A fresh window starts a fresh count, not a carried-over one.
    expect(check('u1', RULE, RULE.windowMs).remaining).toBe(RULE.limit - 1)
  })
})

describe('audio upload limits', () => {
  it('accepts the formats MediaRecorder produces', () => {
    for (const t of ALLOWED_AUDIO_TYPES) expect(isAllowedAudioType(t)).toBe(true)
  })

  it('accepts a codecs suffix, which Chrome always appends', () => {
    expect(isAllowedAudioType('audio/webm;codecs=opus')).toBe(true)
    expect(isAllowedAudioType('audio/ogg; codecs=vorbis')).toBe(true)
  })

  it('is case-insensitive', () => {
    expect(isAllowedAudioType('AUDIO/WEBM')).toBe(true)
  })

  it('refuses anything that is not audio', () => {
    for (const t of ['video/mp4', 'application/octet-stream', 'text/html', 'image/png', '', undefined, null]) {
      expect(isAllowedAudioType(t)).toBe(false)
    }
  })

  it('caps uploads at a size a few minutes of speech fits inside', () => {
    expect(MAX_AUDIO_BYTES).toBeGreaterThan(1024 * 1024)
    expect(MAX_AUDIO_BYTES).toBeLessThanOrEqual(25 * 1024 * 1024)
  })
})
