/**
 * Turn an upstream AI/ASR failure into a status and a message that says what
 * actually went wrong.
 *
 * Both AI handlers used to collapse everything into a bare 502 "generation
 * failed". That is how a retired Groq model cost real debugging time: the
 * provider returned a 404 saying the model no longer existed, and the app
 * reported a generic gateway error with no hint that the fix was one config
 * line. The distinctions below exist so that never repeats.
 *
 * The messages are written to be read by front-desk staff, with the operator
 * detail going to the log instead — a receptionist cannot act on "404 model
 * decommissioned", but they can act on "unavailable, use the form".
 */

export type UpstreamFailure = {
  statusCode: number
  statusMessage: string
  /** What to write to the server log. Never sent to the browser. */
  logDetail: string
}

export class UpstreamTimeout extends Error {
  constructor(public readonly label: string, public readonly ms: number) {
    super(`${label} timed out after ${ms}ms`)
    this.name = 'UpstreamTimeout'
  }
}

/** HTTP status from an SDK error, whichever shape the SDK happens to use. */
function upstreamStatus(e: unknown): number | undefined {
  const anyErr = e as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } }
  for (const v of [anyErr?.status, anyErr?.statusCode, anyErr?.response?.status]) {
    if (typeof v === 'number') return v
  }
  return undefined
}

export function classifyUpstreamError(e: unknown, provider: string): UpstreamFailure {
  const message = e instanceof Error ? e.message : String(e)

  if (e instanceof UpstreamTimeout) {
    return {
      statusCode: 504,
      statusMessage: `${provider} took too long to respond — try again, or enter the details manually`,
      logDetail: message,
    }
  }

  // A schema/JSON failure is OUR problem, not the network's: the call
  // succeeded and the model returned something unusable.
  if (e instanceof SyntaxError || (e as { name?: string })?.name === 'ZodError') {
    return {
      statusCode: 502,
      statusMessage: `${provider} returned a response that could not be read — try again`,
      logDetail: `unparseable response: ${message}`,
    }
  }

  const status = upstreamStatus(e)

  if (status === 401 || status === 403) {
    // A deployment problem, not a user problem. 500 is honest: this server is
    // misconfigured.
    return {
      statusCode: 500,
      statusMessage: `${provider} is not configured correctly — contact an administrator`,
      logDetail: `${provider} rejected our credentials (${status}). Check the API key.`,
    }
  }

  if (status === 404) {
    // Almost always a retired model rather than a bad URL. Say so in the log.
    return {
      statusCode: 500,
      statusMessage: `${provider} is not configured correctly — contact an administrator`,
      logDetail: `${provider} returned 404 — the configured model has most likely been `
        + `retired. Check the provider's model list and update the model env var. (${message})`,
    }
  }

  if (status === 429) {
    return {
      statusCode: 503,
      statusMessage: `${provider} is busy right now — try again in a moment`,
      logDetail: `${provider} rate-limited us (429): ${message}`,
    }
  }

  if (typeof status === 'number' && status >= 500) {
    return {
      statusCode: 502,
      statusMessage: `${provider} is temporarily unavailable — try again shortly`,
      logDetail: `${provider} server error (${status}): ${message}`,
    }
  }

  return {
    statusCode: 502,
    statusMessage: `${provider} could not complete the request — try again, or enter the details manually`,
    logDetail: `${provider} failed${status ? ` (${status})` : ''}: ${message}`,
  }
}

/**
 * Reject with an UpstreamTimeout if `work` has not settled in time.
 *
 * Without this a hung provider holds the request — and on serverless, a
 * function instance — open until the platform's own timeout kills it, which is
 * both slower and less informative than failing deliberately.
 *
 * The underlying call is not cancelled (neither SDK exposes an abort here);
 * this bounds what the CALLER waits for, which is what the user experiences.
 */
export async function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new UpstreamTimeout(label, ms)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Transcription is the slow one: a few minutes of audio takes real time. */
export const TRANSCRIBE_TIMEOUT_MS = 45_000
/** A single JSON completion should be quick; if it is not, something is wrong. */
export const COMPLETION_TIMEOUT_MS = 20_000
