/**
 * Turns a failed request into a sentence a receptionist can act on.
 *
 * Lives in `shared/` rather than inside the component so it can be unit
 * tested, and so a toast and an inline alert say the same thing about the same
 * failure. The component is then only markup.
 */

/** The shape `useFetch`/`$fetch` errors arrive in, as far as this cares. */
export type FetchErrorLike = {
  statusCode?: number
  statusMessage?: string
  data?: { statusMessage?: string; message?: string } | null
} | null | undefined

/**
 * Status-specific where the status changes what the reader should DO, generic
 * otherwise. "Request failed with status code 500" tells front-desk staff
 * nothing they can use.
 */
export function fetchErrorMessage(err: FetchErrorLike): string {
  const status = err?.statusCode

  if (status === 401) return 'Your session has expired. Sign in again.'
  if (status === 403) return 'Your account does not have access to this.'
  if (status === 404) return 'That record could not be found. It may have been removed.'
  if (status === 429) return 'Too many requests just now. Wait a moment and try again.'
  if (status === 503) return 'The service is busy right now. Try again in a moment.'
  if (typeof status === 'number' && status >= 500) {
    return 'The server could not complete the request. Try again in a moment.'
  }

  // A 4xx the server bothered to explain: the handlers write these for staff
  // (e.g. "Dr Alpha does not work on Wednesdays"), so prefer it over anything
  // generic. `data.statusMessage` is where h3 puts it for a $fetch rejection.
  const explained = err?.data?.statusMessage || err?.statusMessage
  if (explained && explained !== 'Internal Server Error') return explained

  return 'Something went wrong loading this. Try again in a moment.'
}

/** Whether retrying could plausibly help — a 403 will not fix itself. */
export function isRetryable(err: FetchErrorLike): boolean {
  const status = err?.statusCode
  if (status === 401 || status === 403 || status === 404) return false
  return true
}
