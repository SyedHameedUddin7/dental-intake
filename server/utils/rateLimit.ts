/**
 * A per-user sliding-window limiter for the endpoints that cost money on every
 * call — Deepgram transcription and Groq completion.
 *
 * WHAT THIS IS NOT: a defence against a distributed attacker. The counters
 * live in the process, and the app deploys to Vercel's serverless functions,
 * where each instance has its own memory and instances come and go. A caller
 * spread across N warm instances effectively gets N times the quota.
 *
 * It is still worth having. The realistic failure here is not an attacker, it
 * is a logged-in staff member holding a button down, a retry loop in a flaky
 * network, or a demo left running — and a per-instance counter stops all
 * three. A deployment that needs a real guarantee wants a shared store
 * (Upstash/Redis) behind the same interface; `check()` is written so that
 * swap is a change of body, not of callers.
 */

type Window = { count: number; resetAt: number }

const buckets = new Map<string, Window>()

// Bounded so a long-lived instance cannot accumulate a key per user forever.
const MAX_TRACKED_KEYS = 10_000

export type RateLimitRule = {
  /** How many calls are allowed in the window. */
  limit: number
  /** Window length in milliseconds. */
  windowMs: number
}

/** Transcription + extraction: two paid API calls per request. */
export const VOICE_LIMIT: RateLimitRule = { limit: 10, windowMs: 60_000 }
/** Summarisation: one paid completion per request. */
export const SUMMARY_LIMIT: RateLimitRule = { limit: 20, windowMs: 60_000 }

export type RateLimitResult = {
  allowed: boolean
  /** Calls left in the current window. */
  remaining: number
  /** Seconds until the window resets — what a Retry-After header wants. */
  retryAfterSeconds: number
}

/**
 * Count one call against `key` and say whether it may proceed.
 *
 * A fixed window, not a rolling one: simple to reason about, and the burst it
 * permits at a window boundary (up to 2× the limit) does not matter at these
 * volumes.
 */
export function check(key: string, rule: RateLimitRule, now = Date.now()): RateLimitResult {
  const existing = buckets.get(key)

  if (!existing || now >= existing.resetAt) {
    if (buckets.size >= MAX_TRACKED_KEYS) evictExpired(now)
    buckets.set(key, { count: 1, resetAt: now + rule.windowMs })
    return { allowed: true, remaining: rule.limit - 1, retryAfterSeconds: 0 }
  }

  const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000))
  if (existing.count >= rule.limit) {
    return { allowed: false, remaining: 0, retryAfterSeconds }
  }

  existing.count += 1
  return { allowed: true, remaining: rule.limit - existing.count, retryAfterSeconds }
}

function evictExpired(now: number) {
  for (const [k, w] of buckets) if (now >= w.resetAt) buckets.delete(k)
  // Still full of live windows: drop the oldest rather than grow without
  // bound. Over-admitting a few callers beats leaking memory.
  if (buckets.size >= MAX_TRACKED_KEYS) {
    const oldest = [...buckets.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt)
    for (const [k] of oldest.slice(0, Math.ceil(MAX_TRACKED_KEYS / 10))) buckets.delete(k)
  }
}

/** Test seam. Never called by the app. */
export function _reset() {
  buckets.clear()
}
